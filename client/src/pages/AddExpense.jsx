import { phToday } from "../phDate";
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  FiFileText,
  FiInfo,
  FiSave,
  FiTrash2,
  FiUpload,
  FiX,
} from "react-icons/fi";
import PageLayout from "../components/PageLayout";
import "./AddExpense.css";
import { createExpenseRecord, uploadReceipt, receiptFileError } from "../api/expenseRecord";
import {
  useFeedStock,
  feedQuantityToKg,
  sackWeightHint,
} from "../hooks/useFeedStock";
import { useLanguage } from "../i18n/LanguageContext";
import { listSuppliers, createSupplier } from "../api/supplier";
import "../components/ArchiveConfirmModal.css";

// ── Supplier dropdown (Feed Purchase) ─────────────────────────────────────
// Lists the registered suppliers (the same Supplier records Flock Profile
// uses, GET /api/v1/supplier) and offers "+ Add New Supplier", which opens
// a small dialog, saves the supplier (POST /api/v1/supplier -- the server
// never creates a duplicate, whatever the letter case or spacing) and
// selects it. The expense keeps the supplier's name, as before. Shared by
// Add Expense and Edit Expense.
const NEW_SUPPLIER = "__new_supplier__";
const cleanSupplierName = (v) => String(v ?? "").trim().replace(/\s+/g, " ");
const sameSupplier = (a, b) => cleanSupplierName(a).toLowerCase() === cleanSupplierName(b).toLowerCase();

export function SupplierSelect({ value, onChange, required = false }) {
  const { t: tr } = useLanguage();
  const [suppliers, setSuppliers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [addError, setAddError] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    listSuppliers()
      .then((d) => {
        if (!active) return;
        setSuppliers((d?.suppliers || []).map((x) => x.name).filter(Boolean));
        setLoadError("");
      })
      .catch(() => { if (active) setLoadError(tr("Couldn't load suppliers.")); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [reloadKey, tr]);

  // A saved record whose supplier isn't (or is no longer) in the list keeps
  // its value selectable.
  const listed = value && !suppliers.some((n) => n === value) ? [value, ...suppliers] : suppliers;
  const sorted = [...listed].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }));

  const openAdd = () => { setNewName(""); setAddError(""); setNotice(""); setAdding(true); };
  const closeAdd = () => { if (!saving) setAdding(false); };

  const saveNew = async () => {
    const name = cleanSupplierName(newName);
    if (!name) { setAddError(tr("Supplier name is required.")); return; }
    if (name.length > 100) { setAddError(tr("Supplier name cannot exceed 100 characters.")); return; }
    const already = suppliers.find((n) => sameSupplier(n, name));
    if (already) {
      onChange(already);
      setNotice(tr("This supplier already exists, so it was selected instead of being added again."));
      setAdding(false);
      return;
    }
    setSaving(true);
    setAddError("");
    try {
      const res = await createSupplier(name);
      const saved = res?.supplier?.name || name;
      setSuppliers((prev) => (prev.some((n) => sameSupplier(n, saved)) ? prev : [...prev, saved]));
      onChange(saved);
      setNotice(res?.existing
        ? tr("This supplier already exists, so it was selected instead of being added again.")
        : tr("Supplier added and selected."));
      setAdding(false);
    } catch (err) {
      setAddError(err?.message || tr("Couldn't save the supplier. Please try again."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <select
        name="supplier"
        value={value || ""}
        onChange={(e) => {
          setNotice("");
          if (e.target.value === NEW_SUPPLIER) openAdd();
          else onChange(e.target.value);
        }}
        disabled={loading}
        required={required}
        aria-busy={loading}
      >
        <option value="">{loading ? tr("Loading suppliers…") : tr("Select supplier")}</option>
        {sorted.length > 0 && (
          <optgroup label={tr("Registered suppliers")}>
            {sorted.map((n) => <option key={n} value={n}>{n}</option>)}
          </optgroup>
        )}
        <optgroup label={tr("Actions")}>
          <option value={NEW_SUPPLIER}>{tr("+ Add New Supplier")}</option>
        </optgroup>
      </select>
      {loadError && (
        <small className="ae-supplier-error" role="alert">
          {loadError}{" "}
          <button type="button" className="ae-supplier-retry" onClick={() => { setLoading(true); setReloadKey((k) => k + 1); }}>{tr("Try again")}</button>
        </small>
      )}
      {!loading && !loadError && sorted.length === 0 && (
        <small>{tr("No suppliers yet. Choose + Add New Supplier to add one.")}</small>
      )}
      {notice && <small className="ae-supplier-notice" role="status">{notice}</small>}

      {adding && (
        <div className="pb-confirm-overlay" onClick={closeAdd}>
          <div className="pb-confirm-modal ae-supplier-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="ae-supplier-title">
            <h3 className="pb-confirm-title" id="ae-supplier-title">{tr("Add New Supplier")}</h3>
            <p className="pb-confirm-message">{tr("It will be saved and listed in every Supplier dropdown.")}</p>
            <input
              type="text"
              className="ae-supplier-input"
              value={newName}
              maxLength={100}
              autoFocus
              placeholder={tr("Enter supplier name")}
              onChange={(e) => { setNewName(e.target.value); setAddError(""); }}
              onKeyDown={(e) => {
                if (e.key === "Enter") { e.preventDefault(); saveNew(); }
                if (e.key === "Escape") closeAdd();
              }}
              aria-invalid={Boolean(addError)}
            />
            {addError && <p className="ae-supplier-modal-error" role="alert">{addError}</p>}
            <div className="pb-confirm-actions">
              <button type="button" className="pb-confirm-cancel" onClick={closeAdd} disabled={saving}>{tr("Cancel")}</button>
              <button type="button" className="pb-confirm-archive" onClick={saveNew} disabled={saving}>{saving ? tr("Saving…") : tr("Save Supplier")}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

const CATEGORIES = [
  "Feed Purchase",
  "Medicine",
  "Utilities",
  "Labor",
  "Equipment",
  "Transportation",
  "Miscellaneous",
];

// Blocks "-", "+", "e"/"E" from being typed into number inputs so users
// can't enter negative amounts/quantities via the keyboard.
const blockInvalidNumberKeys = (e) => {
  if (["-", "+", "e", "E"].includes(e.key)) {
    e.preventDefault();
  }
};

// Blocks pasting anything that isn't a plain non-negative number.
const blockInvalidNumberPaste = (e) => {
  const text = e.clipboardData.getData("text");
  if (!/^\d*\.?\d*$/.test(text)) {
    e.preventDefault();
  }
};

// Today's date as YYYY-MM-DD, used as the max for date inputs so users
// can't pick a future date.
const getTodayDateString = () => {
  return phToday();
};

const createFeedSet = () => ({
  feedType: "",
  unit: "Sacks",
  quantity: "",
  unitPrice: "",
  receipt: null,
});

// Subtotal for one feed set row: quantity × unit price.
const feedSetSubtotal = (feedSet) =>
  Number(feedSet.quantity || 0) * Number(feedSet.unitPrice || 0);

export default function AddExpense() {
  const { t: tr } = useLanguage();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { sackWeightFor } = useFeedStock();

  const presetCategory = searchParams.get("category");

  const [form, setForm] = useState({
    date: getTodayDateString(),
    category:
      presetCategory === "Feed Purchase"
        ? "Feed Purchase"
        : presetCategory === "Equipment"
        ? "Equipment"
        : "",
    amount: "",
    receipt: null,
    // Feed Purchase only, optional (saved like the Receipt).
    proofOfDelivery: null,
    supplier: "",
    remarks: "",
    // Equipment-category fields
    equipmentName: "",
    unit: "",
    quantity: "",
    serialNo: "",
    description: "",
  });

  const [feedSets, setFeedSets] = useState([
    createFeedSet(),
  ]);

  const [preview, setPreview] = useState("");
  const [podPreview, setPodPreview] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const isFeedPurchase =
    form.category === "Feed Purchase";

  const isEquipment =
    form.category === "Equipment";

  useEffect(() => {
    if (presetCategory === "Feed Purchase") {
      setForm((current) => ({
        ...current,
        category: "Feed Purchase",
      }));
    }

    if (presetCategory === "Equipment") {
      setForm((current) => ({
        ...current,
        category: "Equipment",
      }));
    }
  }, [presetCategory]);

  const totalQuantityKg = feedSets.reduce(
    (total, feedSet) =>
      total +
      feedQuantityToKg(
        feedSet.quantity,
        feedSet.unit,
        sackWeightFor(feedSet.feedType)
      ),
    0
  );

  const totalAmount = feedSets.reduce(
    (total, feedSet) =>
      total + feedSetSubtotal(feedSet),
    0
  );

  const handleChange = (e) => {
    const { name } = e.target;
    let value = e.target.value;
    // iOS date pickers ignore the `max` attribute, so enforce it here too.
    if (e.target.type === "date") {
      if (e.target.max && value > e.target.max) {
        value = e.target.max;
        setError(tr("Date cannot be a future date."));
      } else {
        setError("");
      }
    }

    setForm((current) => ({
      ...current,
      [name]: value,
    }));
  };

  const handleFeedSetChange = (
    index,
    field,
    value
  ) => {
    setFeedSets((current) =>
      current.map((feedSet, feedSetIndex) =>
        feedSetIndex === index
          ? {
              ...feedSet,
              [field]: value,
            }
          : feedSet
      )
    );
  };

  const addFeedSet = () => {
    setFeedSets((current) => [
      ...current,
      createFeedSet(),
    ]);
  };

  const removeFeedSet = (index) => {
    setFeedSets((current) =>
      current.filter(
        (_, feedSetIndex) =>
          feedSetIndex !== index
      )
    );
  };

  // A chosen file that can't be uploaded (wrong type or over 5MB) is not
  // kept, and the reason shows right away instead of failing on Save.
  const rejectFile = (e, file) => {
    const problem = receiptFileError(file);
    if (!problem) return false;
    e.target.value = "";
    setError(tr(problem));
    return true;
  };

  const handleFile = (e) => {
    const file = e.target.files?.[0];

    if (!file) return;
    if (rejectFile(e, file)) return;
    setError("");

    setForm((current) => ({
      ...current,
      receipt: file,
    }));

    if (file.type.startsWith("image/")) {
      setPreview(URL.createObjectURL(file));
    } else {
      setPreview("");
    }
  };

  // Proof of Delivery (Feed Purchase only, optional). Same file types and
  // size limit as the Receipt; uploaded on Save through the same upload.
  const handlePodFile = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (rejectFile(e, file)) return;
    e.target.value = "";
    setError("");
    setForm((current) => ({ ...current, proofOfDelivery: file }));
    setPodPreview(file.type.startsWith("image/") ? URL.createObjectURL(file) : "");
  };

  const removePodFile = () => {
    setForm((current) => ({ ...current, proofOfDelivery: null }));
    setPodPreview("");
  };

  const handleFeedReceipt = (index, e) => {
    const file = e.target.files?.[0];

    if (!file) return;
    if (rejectFile(e, file)) return;
    setError("");

    handleFeedSetChange(
      index,
      "receipt",
      file
    );
  };

  const removeFile = () => {
    setForm((current) => ({
      ...current,
      receipt: null,
    }));

    setPreview("");
  };

  const removeFeedReceipt = (index) => {
    handleFeedSetChange(
      index,
      "receipt",
      null
    );
  };

  // The Serial ID message is also shown right under its field.
  const serialError = error === tr("Serial ID is required.");

  const handleSubmit = async (e) => {
    e.preventDefault();

    if (saving || window.__pbSaving) {
      return;
    }

    setError("");
    setSuccess("");

    window.__pbSaving = true;
    setSaving(true);

    try {
      if (!form.date) {
        throw new Error(
          "Please select the expense date."
        );
      }

      if (form.date > getTodayDateString()) {
        throw new Error(
          "The date cannot be in the future."
        );
      }

      if (!form.category) {
        throw new Error(
          "Please select an expense category."
        );
      }

      if (isFeedPurchase) {
        const hasInvalidFeedSet =
          feedSets.some(
            (feedSet) =>
              !feedSet.feedType ||
              !feedSet.quantity ||
              Number.isNaN(Number(feedSet.quantity)) ||
              Number(feedSet.quantity) <= 0 ||
              !feedSet.unitPrice ||
              Number.isNaN(Number(feedSet.unitPrice)) ||
              Number(feedSet.unitPrice) < 0
          );

        if (hasInvalidFeedSet) {
          throw new Error(
            "Please complete all required feed purchase fields."
          );
        }

        if (!form.supplier.trim()) {
          throw new Error(
            "Please select a supplier."
          );
        }
      }

      if (isEquipment) {
        if (!form.equipmentName.trim()) {
          throw new Error(
            "Please enter the equipment/tool name."
          );
        }

        if (!form.serialNo.trim()) {
          throw new Error("Serial ID is required.");
        }

        if (!form.description.trim()) {
          throw new Error(
            "Please enter the description/specification."
          );
        }

        if (!form.unit.trim()) {
          throw new Error(
            "Please select a unit."
          );
        }

        if (
          !form.quantity ||
          Number.isNaN(Number(form.quantity)) ||
          Number(form.quantity) <= 0
        ) {
          throw new Error(
            "Please enter a valid quantity."
          );
        }

        if (
          form.amount === "" ||
          Number.isNaN(Number(form.amount)) ||
          Number(form.amount) < 0
        ) {
          throw new Error(
            "Please enter a valid amount."
          );
        }
      }

      if (!isFeedPurchase && !isEquipment) {
        if (
          form.amount === "" ||
          Number.isNaN(Number(form.amount)) ||
          Number(form.amount) < 0
        ) {
          throw new Error(
            "Please enter a valid amount."
          );
        }
      }

      let uploadedReceiptPath = null;

      if (form.receipt) {
        const uploadResult = await uploadReceipt(
          form.receipt
        );
        uploadedReceiptPath = uploadResult.receipt;
      }

      // Feed Purchase: the optional Proof of Delivery, and each additional
      // feed set's own receipt, are uploaded the same way, so the record
      // keeps the saved file's path (not just its file name).
      let uploadedProofOfDelivery = "";
      const feedSetReceiptPaths = [];
      if (isFeedPurchase) {
        if (form.proofOfDelivery) {
          uploadedProofOfDelivery = (await uploadReceipt(form.proofOfDelivery)).receipt;
        }
        for (const feedSet of feedSets) {
          feedSetReceiptPaths.push(
            feedSet.receipt ? (await uploadReceipt(feedSet.receipt)).receipt : null
          );
        }
      }

      const payload = isFeedPurchase
        ? {
            date: form.date,
            category: "Feed Purchase",
            supplier: form.supplier.trim(),
            remarks: form.remarks.trim(),
            receipt: uploadedReceiptPath,
            proofOfDelivery: uploadedProofOfDelivery,

            feedSets: feedSets.map(
              (feedSet, feedSetIndex) => {
                const quantity = Number(
                  feedSet.quantity
                );

                const equivalentKg =
                  feedQuantityToKg(
                    quantity,
                    feedSet.unit,
                    sackWeightFor(feedSet.feedType)
                  );

                return {
                  feedType:
                    feedSet.feedType,
                  unit: feedSet.unit,
                  quantity,
                  unitPrice: Number(
                    feedSet.unitPrice
                  ),
                  amount:
                    quantity *
                    Number(feedSet.unitPrice),
                  equivalentKg,
                  receipt:
                    feedSetReceiptPaths[feedSetIndex] || null,
                };
              }
            ),

            totalQuantityKg,
            totalAmount,

            amount: totalAmount,
          }
        : isEquipment
        ? {
            date: form.date,
            category: "Equipment",
            amount: Number(form.amount),
            unit: form.unit,
            quantity: Number(form.quantity),
            serialNo: form.serialNo.trim(),
            description: form.description.trim(),
            equipmentName: form.equipmentName.trim(),
            remarks: form.remarks.trim(),
            receipt: uploadedReceiptPath,
          }
        : {
            date: form.date,
            category: form.category,
            amount: Number(form.amount),
            remarks: form.remarks.trim(),
            receipt: uploadedReceiptPath,
          };

      await createExpenseRecord(payload);

      setSuccess(
        tr("Expense record saved successfully!")
      );

      setForm({
        date: getTodayDateString(),
        category:
          presetCategory === "Feed Purchase"
            ? "Feed Purchase"
            : presetCategory === "Equipment"
            ? "Equipment"
            : "",
        amount: "",
        receipt: null,
        proofOfDelivery: null,
        supplier: "",
        remarks: "",
        equipmentName: "",
        unit: "",
        quantity: "",
        serialNo: "",
        description: "",
      });

      setFeedSets([createFeedSet()]);
      setPreview("");
      setPodPreview("");

      try {
        window.dispatchEvent(
          new Event("pb_data_changed")
        );
      } catch {}

      setTimeout(() => {
        navigate(
          isEquipment
            ? "/inventory/equipment"
            : isFeedPurchase
            ? "/inventory/feed-inventory"
            : "/sales-transactions/expenses"
        );
      }, 1000);
    } catch (err) {
      setError(
        tr(err?.message ||
          "Cannot connect to server. Please try again.")
      );
      if (err?.message === "Serial ID is required.") document.querySelector('[name="serialNo"]')?.focus();
    } finally {
      setSaving(false);
      window.__pbSaving = false;
    }
  };

  return (
    <PageLayout
      background="#f4f4f2"
      breadcrumbItems={[
        {
          label: "SALES AND TRANSACTIONS",
          path: "/sales-transactions",
        },
        {
          label: "EXPENSES RECORD",
          path: "/sales-transactions/expenses",
        },
        {
          label: "ADD EXPENSE",
        },
      ]}
    >
      {success && (
        <div className="ae-success-banner">
          {success}
        </div>
      )}

      {error && (
        <div className="ae-error-banner">
          {error}
        </div>
      )}

      <form
        className="ae-form-card"
        onSubmit={handleSubmit}
      >
        <div className="ae-section-header">
          <FiInfo />
          <h3>{tr("Expense Details")}</h3>
          <div className="ae-line" />
        </div>

        <div className="ae-form-grid">
          <div className="ae-form-group">
            <label>
              {isFeedPurchase
                ? "Date Purchased"
                : "Expense Date"}{" "}
              <span className="req">*</span>
            </label>

            <input
              type="date"
              name="date"
              value={form.date}
              onChange={handleChange}
              max={getTodayDateString()}
              required
            />
          </div>

          <div className="ae-form-group">
            <label>{tr("Category")}{" "}
              <span className="req">*</span>
            </label>

            <select
              name="category"
              value={form.category}
              onChange={handleChange}
              required
            >
              <option value="">{tr("Select category")}</option>

              {CATEGORIES.map((category) => (
                <option
                  key={category}
                  value={category}
                >
                  {category}
                </option>
              ))}
            </select>
          </div>

          {isEquipment ? (
            <>
              <div className="ae-form-group">
                <label>{tr("Equipment/Tool Name")}{" "}
                  <span className="req">*</span>
                </label>

                <input
                  type="text"
                  name="equipmentName"
                  value={form.equipmentName}
                  onChange={handleChange}
                  placeholder={tr("Enter equipment/tool name")}
                  required
                />
              </div>

              <div className="ae-form-group">
                <label>{tr("Serial/ID No.")}{" "}
                  <span className="req">*</span>
                </label>

                <input
                  type="text"
                  name="serialNo"
                  value={form.serialNo}
                  onChange={handleChange}
                  placeholder={tr("Enter serial or ID number")}
                  aria-required="true"
                  aria-invalid={serialError || undefined}
                />
                {serialError && <span className="pb-field-error">{error}</span>}
              </div>

              <div className="ae-form-group ae-full-width">
                <label>{tr("Description/Specification")}{" "}
                  <span className="req">*</span>
                </label>

                <textarea
                  name="description"
                  value={form.description}
                  onChange={handleChange}
                  rows="3"
                  placeholder={tr("Enter description or specification")}
                  required
                />
              </div>

              <div className="ae-form-group">
                <label>{tr("Quantity")}{" "}
                  <span className="req">*</span>
                </label>

                <input
                  type="number"
                  name="quantity"
                  min="0"
                  step="1"
                  value={form.quantity}
                  onChange={handleChange}
                  onKeyDown={blockInvalidNumberKeys}
                  onPaste={blockInvalidNumberPaste}
                  placeholder={tr("Enter quantity")}
                  required
                />
              </div>

              <div className="ae-form-group">
                <label>{tr("Unit")}{" "}
                  <span className="req">*</span>
                </label>

                <select
                  name="unit"
                  value={form.unit}
                  onChange={handleChange}
                  required
                >
                  <option value="">{tr("Select unit")}</option>
                  <option value="pcs">{tr("pcs")}</option>
                  <option value="units">{tr("units")}</option>
                  <option value="sets">{tr("sets")}</option>
                  <option value="pairs">{tr("pairs")}</option>
                  <option value="kg">{tr("kg")}</option>
                  <option value="liters">{tr("liters")}</option>
                </select>
              </div>

              <div className="ae-form-group">
                <label>{tr("Amount")}{" "}
                  <span className="req">*</span>
                </label>

                <div className="ae-input-with-prefix">
                  <span className="ae-prefix">₱</span>

                  <input
                    type="number"
                    name="amount"
                    min="0"
                    step="0.01"
                    value={form.amount}
                    onChange={handleChange}
                    onKeyDown={blockInvalidNumberKeys}
                    onPaste={blockInvalidNumberPaste}
                    placeholder="0.00"
                    required
                  />
                </div>
              </div>

              <div className="ae-form-group">
                <label>{tr("Receipt")}{" "}
                  <span className="ae-optional">{tr("(optional)")}</span>
                </label>

                <div className="ae-file-wrap">
                  <label className="ae-file-btn">
                    <FiUpload />{tr("Choose file")}<input
                      type="file"
                      accept=".jpg,.jpeg,.png,.pdf"
                      onChange={handleFile}
                      hidden
                    />
                  </label>

                  <span className="ae-file-name">
                    {form.receipt
                      ? form.receipt.name
                      : "No file chosen"}
                  </span>
                </div>

                {preview && (
                  <div className="ae-file-preview">
                    <img
                      src={preview}
                      alt="Receipt preview"
                    />

                    <button
                      type="button"
                      className="ae-file-remove"
                      onClick={removeFile}
                    >{tr("Remove")}</button>
                  </div>
                )}

                <small>{tr("Upload a receipt image or PDF (max 5MB). JPG, PNG, or PDF.")}</small>
              </div>
            </>
          ) : isFeedPurchase ? (
            <>
              <div className="ae-form-group">
                <label>{tr("Feed Type")}{" "}
                  <span className="req">*</span>
                </label>

                <select
                  value={
                    feedSets[0].feedType
                  }
                  onChange={(e) =>
                    handleFeedSetChange(
                      0,
                      "feedType",
                      e.target.value
                    )
                  }
                  required
                >
                  <option value="">{tr("Select feed type")}</option>

                  <option value="Layer Feed">{tr("Layer Feed")}</option>

                  <option value="Grower Feed">{tr("Grower Feed")}</option>
                </select>
              </div>

              <div className="ae-form-group">
                <label>{tr("Supplier")}{" "}
                  <span className="req">*</span>
                </label>

                <SupplierSelect
                  value={form.supplier}
                  onChange={(supplier) => setForm((prev) => ({ ...prev, supplier }))}
                  required
                />
              </div>

              <div className="ae-form-group">
                <label>{tr("Quantity")}{" "}
                  <span className="req">*</span>
                </label>

                <div className="ae-quantity-unit">
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={
                      feedSets[0].quantity
                    }
                    onChange={(e) =>
                      handleFeedSetChange(
                        0,
                        "quantity",
                        e.target.value
                      )
                    }
                    onKeyDown={blockInvalidNumberKeys}
                    onPaste={blockInvalidNumberPaste}
                    placeholder={tr("Enter quantity")}
                    required
                  />

                  <select
                    value={
                      feedSets[0].unit
                    }
                    onChange={(e) =>
                      handleFeedSetChange(
                        0,
                        "unit",
                        e.target.value
                      )
                    }
                    required
                  >
                    <option value="Sacks">{tr("sacks")}</option>

                    <option value="Kilogram">{tr("kg")}</option>
                  </select>
                </div>

                <small className="ae-unit-equivalent">
                  {sackWeightHint(
                    feedSets[0].unit,
                    sackWeightFor(feedSets[0].feedType)
                  )}
                </small>
              </div>

              <div className="ae-form-group">
                <label>{tr("Price per")}{" "}
                  {feedSets[0].unit === "Sacks"
                    ? "Sack"
                    : "Kg"}{" "}
                  <span className="req">*</span>
                </label>

                <div className="ae-input-with-prefix">
                  <span className="ae-prefix">
                    ₱
                  </span>

                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={
                      feedSets[0].unitPrice
                    }
                    onChange={(e) =>
                      handleFeedSetChange(
                        0,
                        "unitPrice",
                        e.target.value
                      )
                    }
                    onKeyDown={blockInvalidNumberKeys}
                    onPaste={blockInvalidNumberPaste}
                    placeholder={tr("Enter price per unit")}
                    required
                  />
                </div>
              </div>

              <div className="ae-form-group">
                <label>{tr("Subtotal")}</label>

                <div className="ae-input-with-prefix">
                  <span className="ae-prefix">
                    ₱
                  </span>

                  <input
                    type="text"
                    value={feedSetSubtotal(
                      feedSets[0]
                    ).toLocaleString(undefined, {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}
                    placeholder={tr("Subtotal")}
                    disabled
                    readOnly
                  />
                </div>
              </div>

              {/* Receipt and Proof of Delivery side by side (one column on
                  smaller screens). */}
              <div className="ae-full-width ae-file-pair">
              <div className="ae-form-group">
                <label>{tr("Receipt")}{" "}
                  <span className="ae-optional">{tr("(optional)")}</span>
                </label>

                <div className="ae-file-wrap">
                  <label className="ae-file-btn">
                    <FiUpload />{tr("Choose file")}<input
                      type="file"
                      accept=".jpg,.jpeg,.png,.pdf"
                      onChange={handleFile}
                      hidden
                    />
                  </label>

                  <span className="ae-file-name">
                    {form.receipt
                      ? form.receipt.name
                      : "No file chosen"}
                  </span>
                </div>

                {preview && (
                  <div className="ae-file-preview">
                    <img
                      src={preview}
                      alt="Receipt preview"
                    />

                    <button
                      type="button"
                      className="ae-file-remove"
                      onClick={removeFile}
                    >{tr("Remove")}</button>
                  </div>
                )}

                <small>{tr("Upload a receipt image or PDF (max 5MB). JPG, PNG, or PDF.")}</small>
              </div>

              {/* Beside the Receipt -- Feed Purchase only, never required. */}
              <div className="ae-form-group">
                <label>{tr("Proof of Delivery")}{" "}
                  <span className="ae-optional">{tr("(optional)")}</span>
                </label>

                <div className="ae-file-wrap">
                  <label className="ae-file-btn">
                    <FiUpload />{tr("Choose file")}<input
                      type="file"
                      name="proofOfDelivery"
                      accept=".jpg,.jpeg,.png,.pdf"
                      onChange={handlePodFile}
                      hidden
                    />
                  </label>

                  <span className="ae-file-name">
                    {form.proofOfDelivery
                      ? form.proofOfDelivery.name
                      : "No file chosen"}
                  </span>
                </div>

                {form.proofOfDelivery && (
                  <div className="ae-file-preview">
                    {podPreview && (
                      <img
                        src={podPreview}
                        alt="Proof of Delivery preview"
                      />
                    )}

                    <button
                      type="button"
                      className="ae-file-remove"
                      onClick={removePodFile}
                    >{tr("Remove")}</button>
                  </div>
                )}

                <small>{tr("Photo of the delivered feed or the delivery receipt (max 5MB). JPG, PNG, or PDF.")}</small>
              </div>
              </div>

              <div className="ae-feed-sets">
                {feedSets
                  .slice(1)
                  .map(
                    (
                      feedSet,
                      index
                    ) => {
                      const actualIndex =
                        index + 1;

                      return (
                        <div
                          className="ae-feed-set"
                          key={actualIndex}
                        >
                          <div className="ae-feed-set-header">
                            <span>{tr("Feed Set")}{" "}
                              {actualIndex + 1}
                            </span>

                            <button
                              type="button"
                              className="ae-remove-feed-set"
                              onClick={() =>
                                removeFeedSet(
                                  actualIndex
                                )
                              }
                            >
                              <FiTrash2 />{tr("Remove")}</button>
                          </div>

                          <div className="ae-feed-set-grid">
                            <div className="ae-form-group">
                              <label>{tr("Feed Type")}{" "}
                                <span className="req">
                                  *
                                </span>
                              </label>

                              <select
                                value={
                                  feedSet.feedType
                                }
                                onChange={(e) =>
                                  handleFeedSetChange(
                                    actualIndex,
                                    "feedType",
                                    e.target.value
                                  )
                                }
                                required
                              >
                                <option value="">{tr("Select feed type")}</option>

                                <option value="Layer Feed">{tr("Layer Feed")}</option>

                                <option value="Grower Feed">{tr("Grower Feed")}</option>
                              </select>
                            </div>

                            <div className="ae-form-group">
                              <label>{tr("Quantity")}{" "}
                                <span className="req">
                                  *
                                </span>
                              </label>

                              <div className="ae-quantity-unit">
                                <input
                                  type="number"
                                  min="0"
                                  step="1"
                                  value={
                                    feedSet.quantity
                                  }
                                  onChange={(e) =>
                                    handleFeedSetChange(
                                      actualIndex,
                                      "quantity",
                                      e.target.value
                                    )
                                  }
                                  onKeyDown={blockInvalidNumberKeys}
                                  onPaste={blockInvalidNumberPaste}
                                  placeholder={tr("Enter quantity")}
                                  required
                                />

                                <select
                                  value={
                                    feedSet.unit
                                  }
                                  onChange={(e) =>
                                    handleFeedSetChange(
                                      actualIndex,
                                      "unit",
                                      e.target.value
                                    )
                                  }
                                  required
                                >
                                  <option value="Sacks">{tr("sacks")}</option>

                                  <option value="Kilogram">{tr("kg")}</option>
                                </select>
                              </div>

                              <small className="ae-unit-equivalent">
                                {sackWeightHint(
                                  feedSet.unit,
                                  sackWeightFor(feedSet.feedType)
                                )}
                              </small>
                            </div>

                            <div className="ae-form-group">
                              <label>{tr("Price per")}{" "}
                                {feedSet.unit ===
                                "Sacks"
                                  ? "Sack"
                                  : "Kg"}{" "}
                                <span className="req">
                                  *
                                </span>
                              </label>

                              <div className="ae-input-with-prefix">
                                <span className="ae-prefix">
                                  ₱
                                </span>

                                <input
                                  type="number"
                                  min="0"
                                  step="0.01"
                                  value={
                                    feedSet.unitPrice
                                  }
                                  onChange={(e) =>
                                    handleFeedSetChange(
                                      actualIndex,
                                      "unitPrice",
                                      e.target.value
                                    )
                                  }
                                  onKeyDown={blockInvalidNumberKeys}
                                  onPaste={blockInvalidNumberPaste}
                                  placeholder={tr("Enter price per unit")}
                                  required
                                />
                              </div>
                            </div>

                            <div className="ae-form-group">
                              <label>{tr("Subtotal")}</label>

                              <div className="ae-input-with-prefix">
                                <span className="ae-prefix">
                                  ₱
                                </span>

                                <input
                                  type="text"
                                  value={feedSetSubtotal(
                                    feedSet
                                  ).toLocaleString(
                                    undefined,
                                    {
                                      minimumFractionDigits: 2,
                                      maximumFractionDigits: 2,
                                    }
                                  )}
                                  placeholder={tr("Subtotal")}
                                  disabled
                                  readOnly
                                />
                              </div>
                            </div>

                            <div className="ae-form-group ae-feed-receipt">
                              <label>{tr("Receipt")}{" "}
                                <span className="ae-optional">{tr("(optional)")}</span>
                              </label>

                              <div className="ae-file-wrap">
                                <label className="ae-file-btn">
                                  <FiUpload />{tr("Choose file")}<input
                                    type="file"
                                    accept=".jpg,.jpeg,.png,.pdf"
                                    onChange={(e) =>
                                      handleFeedReceipt(
                                        actualIndex,
                                        e
                                      )
                                    }
                                    hidden
                                  />
                                </label>

                                <span className="ae-file-name">
                                  {feedSet.receipt
                                    ? feedSet
                                        .receipt
                                        .name
                                    : "No file chosen"}
                                </span>
                              </div>

                              {feedSet.receipt && (
                                <button
                                  type="button"
                                  className="ae-file-remove"
                                  onClick={() =>
                                    removeFeedReceipt(
                                      actualIndex
                                    )
                                  }
                                >{tr("Remove")}</button>
                              )}

                              <small>{tr("Upload a receipt image or PDF. JPG, PNG, or PDF.")}</small>
                            </div>
                          </div>
                        </div>
                      );
                    }
                  )}
              </div>

              <button
                type="button"
                className="ae-add-feed-set"
                onClick={addFeedSet}
              >{tr("+ Add Another Feed Set")}</button>

              <div className="ae-feed-summary">
                <div className="ae-summary-card">
                  <span>{tr("Total Quantity")}</span>

                  <strong>
                    {totalQuantityKg.toLocaleString()}{" "}{tr("kg")}</strong>
                </div>

                <div className="ae-summary-card">
                  <span>{tr("Grand Total")}</span>

                  <strong>
                    ₱
                    {totalAmount.toLocaleString(
                      undefined,
                      {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      }
                    )}
                  </strong>
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="ae-form-group">
                <label>{tr("Amount")}{" "}
                  <span className="req">*</span>
                </label>

                <div className="ae-input-with-prefix">
                  <span className="ae-prefix">
                    ₱
                  </span>

                  <input
                    type="number"
                    name="amount"
                    min="0"
                    step="0.01"
                    value={form.amount}
                    onChange={handleChange}
                    onKeyDown={blockInvalidNumberKeys}
                    onPaste={blockInvalidNumberPaste}
                    placeholder={tr("Enter amount")}
                    required
                  />
                </div>
              </div>

              <div className="ae-form-group">
                <label>{tr("Receipt")}{" "}
                  <span className="ae-optional">{tr("(optional)")}</span>
                </label>

                <div className="ae-file-wrap">
                  <label className="ae-file-btn">
                    <FiUpload />{tr("Choose file")}<input
                      type="file"
                      accept=".jpg,.jpeg,.png,.pdf"
                      onChange={handleFile}
                      hidden
                    />
                  </label>

                  <span className="ae-file-name">
                    {form.receipt
                      ? form.receipt.name
                      : "No file chosen"}
                  </span>
                </div>

                {preview && (
                  <div className="ae-file-preview">
                    <img
                      src={preview}
                      alt="Receipt preview"
                    />

                    <button
                      type="button"
                      className="ae-file-remove"
                      onClick={removeFile}
                    >{tr("Remove")}</button>
                  </div>
                )}

                <small>{tr("Upload a receipt image or PDF (max 5MB). JPG, PNG, or PDF.")}</small>
              </div>
            </>
          )}
        </div>

        <div className="ae-section-header">
          <FiFileText />
          <h3>{tr("Additional Details")}</h3>
          <div className="ae-line" />
        </div>

        <div className="ae-form-group ae-full-width">
          <label>{tr("Remarks")}{" "}
            <span className="ae-optional">{tr("(optional)")}</span>
          </label>

          <textarea
            name="remarks"
            value={form.remarks}
            onChange={handleChange}
            placeholder={tr("Enter remarks or notes about this expense...")}
            maxLength={255}
          />

          <small className="ae-char-count">
            {form.remarks.length} / 255
          </small>
        </div>

        <div className="ae-form-actions">
          <p className="ae-required-note">{tr("Fields with * are required.")}</p>

          <div className="ae-action-btns">
            <button
              type="button"
              className="ae-cancel-btn"
              onClick={() =>
                navigate(
                  "/sales-transactions/expenses"
                )
              }
              disabled={saving}
            >
              <FiX />{tr("Cancel")}</button>

            <button
              type="submit"
              disabled={saving}
              className="ae-save-btn"
            >
              <FiSave />
              {saving
                ? "Saving..."
                : "Save Record"}
            </button>
          </div>
        </div>
      </form>
    </PageLayout>
  );
}