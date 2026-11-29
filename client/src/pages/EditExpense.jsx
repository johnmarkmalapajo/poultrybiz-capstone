import { useState, useEffect } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { FiSave, FiX, FiFileText, FiUpload, FiInfo, FiTrash2 } from "react-icons/fi";
import PageLayout from "../components/PageLayout";
import "./EditExpense.css";
import { getExpenseRecord, updateExpenseRecord, uploadReceipt, receiptFileError } from "../api/expenseRecord";
import { API_BASE } from "../api/client";
import {
  useFeedStock,
  feedQuantityToKg,
  sackWeightHint,
} from "../hooks/useFeedStock";
import { useLanguage } from "../i18n/LanguageContext";
import { SupplierSelect } from "./AddExpense";

const CATEGORIES = [
  "Feed Purchase", "Medicine", "Utilities", "Labor",
  "Equipment", "Transportation", "Miscellaneous",
];

const blockInvalidNumberKeys = (e) => {
  if (["-", "+", "e", "E"].includes(e.key)) {
    e.preventDefault();
  }
};

const blockInvalidNumberPaste = (e) => {
  const text = e.clipboardData.getData("text");
  if (!/^\d*\.?\d*$/.test(text)) {
    e.preventDefault();
  }
};

const createFeedSet = () => ({
  feedType: "",
  unit: "Sacks",
  quantity: "",
  unitPrice: "",
});

const feedSetSubtotal = (feedSet) =>
  Number(feedSet.quantity || 0) * Number(feedSet.unitPrice || 0);

export default function EditExpense() {
  const { t: tr } = useLanguage();
  const navigate = useNavigate();
  const { id } = useParams();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const [form, setForm] = useState({
    date: "", category: "", amount: "", receipt: null, remarks: "",
    equipmentName: "", unit: "", quantity: "", serialNo: "", description: "",
    supplier: "",
  });

  const [feedSets, setFeedSets] = useState([createFeedSet()]);
  const [savedFeedSets, setSavedFeedSets] = useState([]);
  const { sackWeightFor } = useFeedStock();

  const feedSetSackWeight = (feedSet) => {
    const saved = savedFeedSets.find((item) => item._id && item._id === feedSet._id);

    return saved &&
      saved.feedType.trim().toLowerCase() === String(feedSet.feedType || "").trim().toLowerCase()
      ? saved.sackWeightKg
      : sackWeightFor(feedSet.feedType);
  };

  const isEquipment = form.category === "Equipment";
  const isFeedPurchase = form.category === "Feed Purchase";
  const [preview, setPreview] = useState("");
  const [existingReceipt, setExistingReceipt] = useState("");
  // Proof of Delivery (Feed Purchase only, optional): the saved file is
  // kept unless a new one is chosen to replace it.
  const [existingPod, setExistingPod] = useState("");
  const [podFile, setPodFile] = useState(null);
  const [podPreview, setPodPreview] = useState("");

  useEffect(() => {
    let cancelled = false;

    const fetchRecord = async () => {
      setLoading(true);
      setError("");
      try {
        const json = await getExpenseRecord(id);

        if (cancelled) return;

        const rec = json?.record || json?.data || (json && !json.message ? json : null);

        if (rec) {
          setForm((f) => ({
            ...f,
            date: rec.date ? String(rec.date).slice(0, 10) : "",
            category: rec.category || "",
            amount: rec.amount ?? "",
            remarks: rec.remarks || "",
            receipt: null,
            equipmentName: rec.equipmentName || "",
            unit: rec.unit || "",
            quantity: rec.quantity ?? "",
            serialNo: rec.serialNo || "",
            description: rec.description || "",
            supplier: rec.supplier || "",
          }));

          if (rec.receipt) setExistingReceipt(rec.receipt);
          setExistingPod(rec.proofOfDelivery || "");

          if (Array.isArray(rec.feedSets) && rec.feedSets.length > 0) {
            setFeedSets(
              rec.feedSets.map((fs) => ({
                _id: fs._id,
                feedType: fs.feedType || "",
                unit: fs.unit || "Sacks",
                quantity: fs.quantity ?? "",
                // The price per unit isn't stored on the feed set; it is the
                // saved subtotal divided by the quantity.
                unitPrice: fs.unitPrice ?? (Number(fs.quantity) > 0
                  ? Math.round((Number(fs.amount || 0) / Number(fs.quantity)) * 100) / 100
                  : ""),
                // Each feed set's own receipt is kept as saved.
                receipt: fs.receipt || "",
              }))
            );

            setSavedFeedSets(
              rec.feedSets.map((fs) => ({
                _id: fs._id,
                feedType: fs.feedType || "",
                sackWeightKg: fs.sackWeightKg,
              }))
            );
          }
        } else {
          setError(tr(json?.message || "Failed to load record."));
        }
      } catch (err) {
        if (!cancelled) setError(tr(err?.message || "Cannot connect to server. Please try again."));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    fetchRecord();
    return () => { cancelled = true; };
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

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
    setForm((f) => ({ ...f, [name]: value }));
  };

  const handleFeedSetChange = (index, field, value) => {
    setFeedSets((current) =>
      current.map((fs, i) =>
        i === index ? { ...fs, [field]: value } : fs
      )
    );
  };

  const addFeedSet = () => {
    setFeedSets((current) => [...current, createFeedSet()]);
  };

  const removeFeedSet = (index) => {
    setFeedSets((current) =>
      current.length > 1
        ? current.filter((_, i) => i !== index)
        : current
    );
  };

  const feedPurchaseTotal = feedSets.reduce(
    (total, fs) => total + feedSetSubtotal(fs),
    0
  );

  const totalQuantityKg = feedSets.reduce(
    (total, fs) =>
      total + feedQuantityToKg(fs.quantity, fs.unit, feedSetSackWeight(fs)),
    0
  );

  // A chosen file that can't be uploaded (wrong type or over 5MB) is not
  // kept, and the reason shows right away; the saved receipt stays as is.
  const rejectFile = (e, file) => {
    const problem = receiptFileError(file);
    if (!problem) return false;
    e.target.value = "";
    setError(tr(problem));
    return true;
  };

  const handleFile = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (rejectFile(e, file)) return;
    setError("");
    setForm((f) => ({ ...f, receipt: file }));
    setPreview(file.type.startsWith("image/") ? URL.createObjectURL(file) : "");
  };

  const removeFile = () => {
    setForm((f) => ({ ...f, receipt: null }));
    setPreview("");
  };

  const handlePodFile = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (rejectFile(e, file)) return;
    e.target.value = "";
    setError("");
    setPodFile(file);
    setPodPreview(file.type.startsWith("image/") ? URL.createObjectURL(file) : "");
  };

  // Drops only the newly chosen file; the saved one stays.
  const removePodFile = () => {
    setPodFile(null);
    setPodPreview("");
  };

  // The Serial ID message is also shown right under its field.
  const serialError = error === tr("Serial ID is required.");

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (saving) return;
    setError("");
    setSuccess("");
    setSaving(true);
    try {
      if (isFeedPurchase) {
        if (!form.supplier.trim()) {
          throw new Error("Please select a supplier.");
        }

        const hasInvalidFeedSet = feedSets.some(
          (fs) =>
            !fs.feedType ||
            !fs.quantity ||
            Number.isNaN(Number(fs.quantity)) ||
            Number(fs.quantity) <= 0 ||
            !fs.unitPrice ||
            Number.isNaN(Number(fs.unitPrice)) ||
            Number(fs.unitPrice) < 0
        );

        if (hasInvalidFeedSet) {
          throw new Error("Please complete all required feed purchase fields.");
        }
      } else {
        if (
          form.amount === "" ||
          Number.isNaN(Number(form.amount)) ||
          Number(form.amount) < 0
        ) {
          throw new Error("Please enter a valid amount.");
        }
      }

      if (isEquipment && !form.serialNo.trim()) {
        throw new Error("Serial ID is required.");
      }

      if (
        isEquipment &&
        (!form.quantity ||
          Number.isNaN(Number(form.quantity)) ||
          Number(form.quantity) <= 0)
      ) {
        throw new Error("Please enter a valid quantity.");
      }

      let uploadedReceiptPath = existingReceipt || null;

      if (form.receipt) {
        const uploadResult = await uploadReceipt(form.receipt);
        uploadedReceiptPath = uploadResult.receipt;
      }

      // Proof of Delivery: a new file replaces the saved one; otherwise the
      // saved one is kept as it is.
      let proofOfDelivery = existingPod || "";
      if (isFeedPurchase && podFile) {
        proofOfDelivery = (await uploadReceipt(podFile)).receipt;
      }

      const payload = isFeedPurchase
        ? {
            date: form.date,
            category: "Feed Purchase",
            supplier: form.supplier.trim(),
            remarks: form.remarks,
            receipt: uploadedReceiptPath,
            proofOfDelivery,
            amount: feedPurchaseTotal,
            feedSets: feedSets.map((fs) => ({
              ...(fs._id ? { _id: fs._id } : {}),
              feedType: fs.feedType,
              unit: fs.unit,
              quantity: Number(fs.quantity),
              unitPrice: Number(fs.unitPrice),
              amount: feedSetSubtotal(fs),
              receipt: fs.receipt || "",
            })),
          }
        : {
            date: form.date,
            category: form.category,
            amount: Number(form.amount),
            remarks: form.remarks,
            receipt: uploadedReceiptPath,
            ...(isEquipment
              ? {
                  equipmentName: form.equipmentName.trim(),
                  unit: form.unit,
                  quantity: Number(form.quantity),
                  serialNo: form.serialNo.trim(),
                  description: form.description.trim(),
                }
              : {}),
          };

      await updateExpenseRecord(id, payload);
      setSuccess(tr("Expense record updated successfully!"));
      try { window.dispatchEvent(new Event("pb_data_changed")); } catch { /* ignore */ }
      setTimeout(() => navigate("/sales-transactions/expenses"), 1000);
    } catch (err) {
      setError(tr(err?.message || "Cannot connect to server. Please try again."));
      if (err?.message === "Serial ID is required.") document.querySelector('[name="serialNo"]')?.focus();
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <PageLayout
        background="#f4f4f2"
        breadcrumbItems={[
          { label: "SALES AND TRANSACTIONS", path: "/sales-transactions" },
          { label: "EXPENSES RECORD", path: "/sales-transactions/expenses" },
          { label: "EDIT EXPENSE" },
        ]}
      >
        <p className="pb-loading-text">{tr("Loading record...")}</p>
      </PageLayout>
    );
  }

  return (
    <PageLayout
      background="#f4f4f2"
      breadcrumbItems={[
        { label: "SALES AND TRANSACTIONS", path: "/sales-transactions" },
        { label: "EXPENSES RECORD", path: "/sales-transactions/expenses" },
        { label: "EDIT EXPENSE" },
      ]}
    >
        {success && <div className="ee-success-banner">{success}</div>}
        {error   && <div className="ee-error-banner">{error}</div>}

        {(isEquipment || isFeedPurchase) && (
          <div className="ee-sync-banner">
            {isEquipment
              ? "Saving here will automatically update the connected Equipment & Tools record."
              : "Saving here will automatically update the connected Feed Inventory record(s)."}
          </div>
        )}

        <form className="ee-form-card" onSubmit={handleSubmit}>

          <div className="ee-section-header">
            <FiInfo />
            <h3>{tr("Expense Details")}</h3>
            <div className="ee-line" />
          </div>

          <div className="ee-form-grid">
            <div className="ee-form-group">
              <label>{isFeedPurchase ? "Date Purchased" : "Expense Date"} <span className="req">*</span></label>
              <input type="date" name="date" value={form.date} onChange={handleChange} max={new Date().toLocaleDateString("en-CA")} required />
            </div>

            <div className="ee-form-group">
              <label>{tr("Category")}{" "}<span className="req">*</span></label>
              <select name="category" value={form.category} onChange={handleChange} required>
                <option value="">{tr("Select category")}</option>
                {CATEGORIES.map((c) => <option key={c} value={c}>{tr(c)}</option>)}
              </select>
            </div>

            {isFeedPurchase && (
              <div className="ee-form-group">
                <label>{tr("Supplier")}{" "}<span className="req">*</span></label>
                <SupplierSelect
                  value={form.supplier}
                  onChange={(supplier) => setForm((prev) => ({ ...prev, supplier }))}
                  required
                />
              </div>
            )}

            {!isFeedPurchase && (
              <div className="ee-form-group">
                <label>{tr("Amount")}{" "}<span className="req">*</span></label>
                <div className="ee-input-with-prefix">
                  <span className="ee-prefix">₱</span>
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
            )}

            {isEquipment && (
              <>
                <div className="ee-form-group">
                  <label>{tr("Equipment/Tool Name")}{" "}<span className="req">*</span></label>
                  <input type="text" name="equipmentName" value={form.equipmentName} onChange={handleChange} required />
                </div>

                <div className="ee-form-group">
                  <label>{tr("Serial/ID No.")}{" "}<span className="req">*</span></label>
                  <input type="text" name="serialNo" value={form.serialNo} onChange={handleChange} aria-required="true" aria-invalid={serialError || undefined} />
                  {serialError && <span className="pb-field-error">{error}</span>}
                </div>

                <div className="ee-form-group ee-full-width">
                  <label>{tr("Description/Specification")}{" "}<span className="req">*</span></label>
                  <textarea name="description" value={form.description} onChange={handleChange} rows="3" required />
                </div>

                <div className="ee-form-group">
                  <label>{tr("Quantity")}{" "}<span className="req">*</span></label>
                  <input type="number" name="quantity" min="0" value={form.quantity} onChange={handleChange} onKeyDown={blockInvalidNumberKeys} onPaste={blockInvalidNumberPaste} required />
                </div>

                <div className="ee-form-group">
                  <label>{tr("Unit")}{" "}<span className="req">*</span></label>
                  <select name="unit" value={form.unit} onChange={handleChange} required>
                    <option value="">{tr("Select unit")}</option>
                    <option value="pcs">{tr("pcs")}</option>
                    <option value="units">{tr("units")}</option>
                    <option value="sets">{tr("sets")}</option>
                    <option value="pairs">{tr("pairs")}</option>
                    <option value="kg">{tr("kg")}</option>
                    <option value="liters">{tr("liters")}</option>
                  </select>
                </div>
              </>
            )}

            {!isFeedPurchase && (
              <div className="ee-form-group">
                <label>{tr("Receipt")}{" "}<span className="ee-optional">{tr("(optional)")}</span></label>
                <div className="ee-file-wrap">
                  <label className="ee-file-btn">
                    <FiUpload />{" "}{tr("Choose file")}<input type="file" accept=".jpg,.jpeg,.png,.pdf" onChange={handleFile} hidden />
                  </label>
                  <span className="ee-file-name">
                    {form.receipt ? form.receipt.name : (existingReceipt || "No file chosen")}
                  </span>
                </div>

                {preview && (
                  <div className="ee-file-preview">
                    <img src={preview} alt="Receipt preview" />
                    <button type="button" className="ee-file-remove" onClick={removeFile}>{tr("Remove")}</button>
                  </div>
                )}

                <small>{tr("Upload a new receipt to replace the current one. JPG, PNG, or PDF (max 5MB).")}</small>
              </div>
            )}
          </div>

          {isFeedPurchase && (
            <>
              <div className="ee-section-header">
                <FiFileText />
                <h3>{tr("Feed Sets")}</h3>
                <div className="ee-line" />
              </div>

              {feedSets.map((fs, index) => (
                <div className="ee-feed-set-row" key={index}>
                  <div className="ee-form-grid">
                    <div className="ee-form-group">
                      <label>{tr("Feed Type")}{" "}<span className="req">*</span></label>
                      <select
                        value={fs.feedType}
                        onChange={(e) => handleFeedSetChange(index, "feedType", e.target.value)}
                        required
                      >
                        <option value="">{tr("Select feed type")}</option>
                        <option value="Layer Feed">{tr("Layer Feed")}</option>
                        <option value="Grower Feed">{tr("Grower Feed")}</option>
                      </select>
                    </div>

                    <div className="ee-form-group">
                      <label>{tr("Quantity")}{" "}<span className="req">*</span></label>
                      <div className="ee-quantity-unit">
                        <input
                          type="number"
                          min="0"
                          step="1"
                          value={fs.quantity}
                          onChange={(e) => handleFeedSetChange(index, "quantity", e.target.value)}
                          onKeyDown={blockInvalidNumberKeys}
                          onPaste={blockInvalidNumberPaste}
                          placeholder={tr("Enter quantity")}
                          required
                        />
                        <select
                          value={fs.unit}
                          onChange={(e) => handleFeedSetChange(index, "unit", e.target.value)}
                          required
                        >
                          <option value="Sacks">{tr("sacks")}</option>
                          <option value="Kilogram">{tr("kg")}</option>
                        </select>
                      </div>
                      <small className="ee-unit-equivalent">
                        {sackWeightHint(fs.unit, feedSetSackWeight(fs))}
                      </small>
                    </div>

                    <div className="ee-form-group">
                      <label>{tr("Price per")}{" "}{fs.unit === "Sacks" ? "Sack" : "Kg"} <span className="req">*</span></label>
                      <div className="ee-input-with-prefix">
                        <span className="ee-prefix">₱</span>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={fs.unitPrice}
                          onChange={(e) => handleFeedSetChange(index, "unitPrice", e.target.value)}
                          onKeyDown={blockInvalidNumberKeys}
                          onPaste={blockInvalidNumberPaste}
                          placeholder={tr("Enter price per unit")}
                          required
                        />
                      </div>
                    </div>

                    <div className="ee-form-group">
                      <label>{tr("Subtotal")}</label>
                      <div className="ee-input-with-prefix">
                        <span className="ee-prefix">₱</span>
                        <input
                          type="text"
                          value={feedSetSubtotal(fs).toLocaleString(undefined, {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                          placeholder={tr("Subtotal")}
                          disabled
                          readOnly
                        />
                      </div>
                    </div>

                    {index === 0 && (
                      <div className="ee-form-group">
                        <label>{tr("Receipt")}{" "}<span className="ee-optional">{tr("(optional)")}</span></label>
                        <div className="ee-file-wrap">
                          <label className="ee-file-btn">
                            <FiUpload />{" "}{tr("Choose file")}<input type="file" accept=".jpg,.jpeg,.png,.pdf" onChange={handleFile} hidden />
                          </label>
                          <span className="ee-file-name">
                            {form.receipt ? form.receipt.name : (existingReceipt || "No file chosen")}
                          </span>
                        </div>

                        {preview && (
                          <div className="ee-file-preview">
                            <img src={preview} alt="Receipt preview" />
                            <button type="button" className="ee-file-remove" onClick={removeFile}>{tr("Remove")}</button>
                          </div>
                        )}

                        <small>{tr("Upload a new receipt to replace the current one. JPG, PNG, or PDF (max 5MB).")}</small>
                      </div>
                    )}

                    {/* Beside the Receipt -- Feed Purchase only, never required. */}
                    {index === 0 && (
                      <div className="ee-form-group">
                        <label>{tr("Proof of Delivery")}{" "}<span className="ee-optional">{tr("(optional)")}</span></label>
                        <div className="ee-file-wrap">
                          <label className="ee-file-btn">
                            <FiUpload />{" "}{tr("Choose file")}<input type="file" name="proofOfDelivery" accept=".jpg,.jpeg,.png,.pdf" onChange={handlePodFile} hidden />
                          </label>
                          <span className="ee-file-name">
                            {podFile ? podFile.name : existingPod ? existingPod.split("/").pop() : "No file chosen"}
                          </span>
                        </div>

                        {podFile ? (
                          <div className="ee-file-preview">
                            {podPreview && <img src={podPreview} alt="Proof of Delivery preview" />}
                            <button type="button" className="ee-file-remove" onClick={removePodFile}>{tr("Remove")}</button>
                          </div>
                        ) : existingPod ? (
                          <div className="ee-file-preview">
                            {/\.(jpe?g|png|gif|webp)$/i.test(existingPod) ? (
                              <img src={`${API_BASE}${existingPod}`} alt="Current Proof of Delivery" />
                            ) : (
                              <a href={`${API_BASE}${existingPod}`} target="_blank" rel="noopener noreferrer">{tr("View current Proof of Delivery")}</a>
                            )}
                          </div>
                        ) : null}

                        <small>
                          {existingPod && !podFile
                            ? tr("Current file is kept. Choose a new file to replace it. JPG, PNG, or PDF (max 5MB).")
                            : tr("Photo of the delivered feed or the delivery receipt (max 5MB). JPG, PNG, or PDF.")}
                        </small>
                      </div>
                    )}
                  </div>

                  {feedSets.length > 1 && (
                    <button
                      type="button"
                      className="ee-remove-feed-set-btn"
                      onClick={() => removeFeedSet(index)}
                    >
                      <FiTrash2 />{" "}{tr("Remove Feed Set")}</button>
                  )}
                </div>
              ))}

              <button type="button" className="ee-add-feed-set-btn" onClick={addFeedSet}>{tr("+ Add Another Feed Set")}</button>

              <div className="ee-feed-summary">
                <div className="ee-summary-card">
                  <span>{tr("Total Quantity")}</span>
                  <strong>{totalQuantityKg.toLocaleString()}{" "}{tr("kg")}</strong>
                </div>

                <div className="ee-summary-card">
                  <span>{tr("Grand Total")}</span>
                  <strong>
                    ₱
                    {feedPurchaseTotal.toLocaleString(undefined, {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}
                  </strong>
                </div>
              </div>
            </>
          )}

          <div className="ee-section-header">
            <FiFileText />
            <h3>{tr("Additional Details")}</h3>
            <div className="ee-line" />
          </div>

          <div className="ee-form-group ee-full-width">
            <label>{tr("Remarks")}{" "}<span className="ee-optional">{tr("(optional)")}</span></label>
            <textarea
              name="remarks"
              value={form.remarks}
              onChange={handleChange}
              placeholder={tr("Enter remarks or notes about this expense...")}
              maxLength={255}
            />
            <small className="ee-char-count">{(form.remarks || "").length} / 255</small>
          </div>

          <div className="ee-form-actions">
            <p className="ee-required-note">{tr("Fields with * are required.")}</p>
            <div className="ee-action-btns">
              <button type="button" className="ee-cancel-btn" onClick={() => navigate("/sales-transactions/expenses")} disabled={saving}>
                <FiX />{" "}{tr("Cancel")}</button>
              <button type="submit" disabled={saving} className="ee-save-btn">
                <FiSave /> {saving ? "Saving..." : "Update Record"}
              </button>
            </div>
          </div>

        </form>

    </PageLayout>
  );
}