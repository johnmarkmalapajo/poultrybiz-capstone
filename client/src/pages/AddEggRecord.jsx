import { phToday } from "../phDate";
import { useState, useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import {
  FiInfo, FiGrid, FiFileText, FiBarChart2, FiSave, FiX,
} from "react-icons/fi";
import PageLayout from "../components/PageLayout";
import "./AddEggRecord.css";
import { createEggRecord, listEggRecords } from "../api/eggRecord";
import { listFlocks } from "../api/flockProfile";
import { useLanguage } from "../i18n/LanguageContext";
import { sortBatchIds } from "../hooks/useTableSort";

const SIZE_FIELDS = [
  { name: "peewee",     label: "Peewee" },
  { name: "small",      label: "Small" },
  { name: "medium",     label: "Medium" },
  { name: "large",      label: "Large" },
  { name: "extraLarge", label: "Extra Large" },
  { name: "jumbo",      label: "Jumbo" },
];
const COUNT_FIELDS = [...SIZE_FIELDS, { name: "crackedEggs", label: "Cracked Eggs" }];

// Local calendar date, not UTC -- toISOString() reports the wrong day
// during early-morning hours in timezones ahead of UTC (e.g. PH).
const localToday = () => {
  return phToday();
};

// Production status badge from Hen-Day %
function productionStatus(rate) {
  if (rate == null) return null;
  if (rate >= 95) return { label: "Excellent", dot: "🟢", color: "#2e9e6b", bg: "#eaf7f1" };
  if (rate >= 90) return { label: "Good",      dot: "🟢", color: "#2e9e6b", bg: "#eaf7f1" };
  if (rate >= 80) return { label: "Monitor",   dot: "🟡", color: "#c8930c", bg: "#fdf3e3" };
  return            { label: "Critical",  dot: "🔴", color: "#d94f4f", bg: "#fdf0f0" };
}

export default function AddEggRecord() {
  const { t: tr } = useLanguage();
  const submitLock = useRef(false); // blocks a second click before React re-renders
  const navigate = useNavigate();
  const today = localToday();

  const [formData, setFormData] = useState({
    batchId: "",
    currentQuantity: "",
    collectionDate: today,
    peewee: "", small: "", medium: "", large: "", extraLarge: "", jumbo: "",
    crackedEggs: "",
    remarks: "",
  });

  const [saving, setSaving]   = useState(false);
  const [error, setError]     = useState("");
  const [success, setSuccess] = useState("");
  const [flocks, setFlocks]   = useState([]);
  const [eggRecords, setEggRecords] = useState([]);

  useEffect(() => {
    listFlocks()
      .then((data) => setFlocks(Array.isArray(data) ? data : data.records || data.flocks || []))
      .catch(() => setFlocks([]));
  }, []);

  useEffect(() => {
    listEggRecords()
      .then((data) => setEggRecords(data.records || []))
      .catch(() => setEggRecords([]));
  }, []);

  // Only Active flocks are eligible for a new Egg Record -- Culled is
  // terminal, and Quarantined always means "still under Ongoing
  // Quarantine" (Flock.status only becomes Active again through the
  // Quarantine Release workflow, so this one check always stays in
  // sync without needing a separate Quarantine lookup).
  const eligibleFlocks = flocks.filter((f) => f.status === "Active");
  // A batch that already has an egg record for the selected date is not
  // offered again for that date. The list comes from the saved records in
  // the database, so this holds after a refresh, a new login or another
  // device, and the batch reappears automatically on the next Philippine date.
  const recordedBatchIdsForDate = new Set(
    eggRecords
      .filter((r) => (r.collectionDate || "").slice(0, 10) === formData.collectionDate)
      .map((r) => r.batchId)
  );
  const allEligibleBatchIds = sortBatchIds(eligibleFlocks.map((f) => f.batchId), flocks);
  const batchOptions = allEligibleBatchIds.filter((id) => !recordedBatchIdsForDate.has(id));

  const num = (v) => parseInt(v, 10) || 0;

  // ── Frontend computations ──
  const goodEggs =
    num(formData.peewee) + num(formData.small) + num(formData.medium) +
    num(formData.large) + num(formData.extraLarge) + num(formData.jumbo);
  const totalEggs = goodEggs + num(formData.crackedEggs);

  const currentBirds = formData.currentQuantity !== "" ? num(formData.currentQuantity) : null;
  const henDayRate =
    currentBirds && currentBirds > 0
      ? Math.round((totalEggs / currentBirds) * 100 * 100) / 100
      : null;
  const henDayDisplay = henDayRate == null ? "--" : `${henDayRate.toFixed(2)}%`;
  const status = productionStatus(henDayRate);

  const eggTotalExceeded = currentBirds != null && totalEggs > currentBirds;

  // An egg record already exists for this exact batch + collection date.
  const isDuplicateBatchDate =
    !!formData.batchId &&
    !!formData.collectionDate &&
    eggRecords.some(
      (r) =>
        r.batchId === formData.batchId &&
        (r.collectionDate || "").slice(0, 10) === formData.collectionDate
    );

  // Whole-number-only handler for egg counts -- rejects anything that
  // isn't plain digits (so "1e5", "1.5", "-3" etc. never get through),
  // rather than parsing first and clamping after, which would silently
  // accept scientific notation as a large number.
  const handleCountChange = (e) => {
    const { name, value } = e.target;
    if (value === "") return setFormData((p) => ({ ...p, [name]: "" }));
    if (!/^\d+$/.test(value)) return;
    setFormData((p) => ({ ...p, [name]: value }));
    setError("");
  };

  const handleCountPaste = (e) => {
    const text = e.clipboardData.getData("text");
    if (!/^\d+$/.test(text)) e.preventDefault();
  };

  const handleChange = (e) => {
    const { name } = e.target;
    let value = e.target.value;
    // iOS date pickers ignore the `max` attribute, so enforce it here too.
    const futureBlocked = e.target.type === "date" && e.target.max && value > e.target.max;
    if (futureBlocked) value = e.target.max;
    setFormData((prev) => {
      const next = { ...prev, [name]: value };
      // Changing the date to one where the chosen batch is already recorded
      // clears the batch, so it cannot be submitted by mistake.
      if (
        name === "collectionDate" &&
        prev.batchId &&
        eggRecords.some(
          (r) => r.batchId === prev.batchId && (r.collectionDate || "").slice(0, 10) === value
        )
      ) {
        next.batchId = "";
        next.currentQuantity = "";
      }
      return next;
    });
    setError(futureBlocked ? tr("Date cannot be a future date.") : "");
  };

  // Selecting a batch auto-fills current birds
  const handleBatchChange = (e) => {
    const batchId = e.target.value;
    const flock = flocks.find((f) => f.batchId === batchId);
    setFormData((prev) => ({
      ...prev,
      batchId,
      currentQuantity: flock?.currentQuantity ?? "",
    }));
    setError("");
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (saving || submitLock.current) return;

    if (formData.collectionDate > today) {
      setError(tr("Collection Date cannot be a future date."));
      return;
    }
    if (isDuplicateBatchDate) {
      setError(tr("This batch in this day is already collected. Please choose a different batch or date."));
      return;
    }
    if (eggTotalExceeded) {
      setError(`Total eggs: ${totalEggs}. Current chickens: ${currentBirds}. Please reduce the egg quantities.`);
      return;
    }

    submitLock.current = true;
    setSaving(true); setError(""); setSuccess("");
    try {
      const res = await createEggRecord({
        ...formData, goodEggs, totalEggs,
        henDayPercent: henDayRate == null ? null : henDayRate,
        productionStatus: status?.label ?? null,
      });
      // Take the batch out of the list right away for this date.
      setEggRecords((prev) => [
        ...prev,
        res?.record || { batchId: formData.batchId, collectionDate: formData.collectionDate },
      ]);
      setSuccess(tr("Egg record saved successfully!"));
      try { window.dispatchEvent(new Event("pb_data_changed")); } catch { /* ignore */ }
      setTimeout(() => navigate("/records/egg"), 1200);
    } catch (err) {
      setError(tr(err?.message || "Cannot connect to server. Please try again."));
    } finally {
      submitLock.current = false;
      setSaving(false);
    }
  };

  return (
    <PageLayout
      background="#f4f4f2"
      breadcrumbItems={[
        { label: "RECORDS", path: "/records" },
        { label: "EGG RECORD", path: "/records/egg" },
        { label: "ADD EGG RECORD" },
      ]}
    >
        {/* Banners */}
        {success && <div className="aer-success-banner">{success}</div>}
        {error   && <div className="aer-error-banner">{error}</div>}

        <form className="aer-form-card" onSubmit={handleSubmit}>

          {/* BATCH INFORMATION */}
          <div className="aer-section-header">
            <FiInfo />
            <h3>{tr("Batch Information")}</h3>
            <div className="aer-line" />
          </div>

          <div className="aer-form-grid">
            <div className="aer-form-group">
              <label>{tr("Batch")}{" "}<span className="aer-req">*</span></label>
              <select name="batchId" value={formData.batchId} onChange={handleBatchChange} required>
                <option value="">{tr("Select Batch")}</option>
                {batchOptions.map((opt) => <option key={opt} value={opt}>{opt}</option>)}
              </select>
              <small>{tr("Only Active batches are eligible for Egg Record.")}</small>
              {allEligibleBatchIds.length > 0 && batchOptions.length === 0 && (
                <small>{tr("All eligible batches already have an egg record for this date.")}</small>
              )}
            </div>

            <div className="aer-form-group">
              <label>{" "}{tr("Date")}{" "}<span className="aer-req">*</span></label>
              <input type="date" name="collectionDate" value={formData.collectionDate} onChange={handleChange} max={today} required />
            </div>
          </div>

          {isDuplicateBatchDate && (
            <div className="aer-error-banner">{tr("This batch in this day is already collected. Please choose a different batch or date.")}</div>
          )}

          {/* EGG COLLECTION */}
          <div className="aer-section-header">
            <FiGrid />
            <h3>{tr("Egg Collection")}</h3>
            <div className="aer-line" />
          </div>

          <div className="aer-count-grid">
            {COUNT_FIELDS.map((f) => (
              <div className="aer-form-group" key={f.name}>
                <label>{tr(f.label)}</label>
                <input
                  type="text" inputMode="numeric" name={f.name}
                  value={formData[f.name]} onChange={handleCountChange}
                  onPaste={handleCountPaste}
                  onKeyDown={(e) => ["-", "+", "e", "E", "."].includes(e.key) && e.preventDefault()}
                  placeholder="0"
                />
              </div>
            ))}
          </div>

          {eggTotalExceeded && (
            <div className="aer-error-banner">{tr("Total eggs:")}{" "}{totalEggs}{tr(". Current chickens:")}{" "}{currentBirds}{tr(". Please reduce the egg quantities.")}</div>
          )}

          {/* ADDITIONAL INFORMATION */}
          <div className="aer-section-header">
            <FiFileText />
            <h3>{tr("Additional Information")}</h3>
            <div className="aer-line" />
          </div>

          <div className="aer-form-group aer-full-width">
            <label>{tr("Remarks")}{" "}<span style={{ color: "#a39e94", fontWeight: 400 }}>{tr("(optional)")}</span></label>
            <textarea name="remarks" value={formData.remarks} onChange={handleChange}
              placeholder={tr("Enter remarks or observations...")} maxLength={500} />
            <small className="aer-char-count">{formData.remarks.length} / 500</small>
          </div>

          {/* PRODUCTION SUMMARY (read-only) */}
          <div className="aer-section-header">
            <FiBarChart2 />
            <h3>{tr("Production Summary")}</h3>
            <div className="aer-line" />
          </div>

          <div className="aer-result-grid">
            <div className="aer-result-card">
              <h4>{tr("Current Birds")}</h4>
              <div className="aer-result-value">{currentBirds == null ? "--" : currentBirds}</div>
              <p>{tr("From selected batch")}</p>
            </div>

            <div className="aer-result-card">
              <h4>{tr("Good Eggs")}</h4>
              <div className="aer-result-value">{goodEggs}</div>
              <p>{tr("Sum of all egg sizes")}</p>
            </div>

            <div className="aer-result-card">
              <h4>{tr("Total Eggs")}</h4>
              <div className="aer-result-value" style={eggTotalExceeded ? { color: "#d94f4f" } : undefined}>{totalEggs}</div>
              <p>{tr("Good Eggs + Cracked Eggs")}</p>
            </div>

            <div className="aer-result-card">
              <h4>{tr("Hen-Day Production")}</h4>
              <div className="aer-result-value green">{henDayDisplay}</div>
              <p>{tr("( Total Eggs / Current Birds ) × 100")}</p>
            </div>

            <div className="aer-result-card">
              <h4>{tr("Production Status")}</h4>
              <div className="aer-result-value" style={{ fontSize: "1rem" }}>
                {status ? (
                  <span style={{
                    display: "inline-flex", alignItems: "center", gap: "6px",
                    background: status.bg, color: status.color,
                    padding: "4px 12px", borderRadius: "999px", fontWeight: 700, fontSize: "0.85rem",
                  }}>
                    {tr(status.label)}
                  </span>
                ) : "--"}
              </div>
              <p>{tr("Based on Hen-Day %")}</p>
            </div>
          </div>


          {/* Actions */}
          <div className="aer-form-actions">
           
            <div className="aer-action-btns">
              <button type="button" className="aer-cancel-btn" onClick={() => navigate("/records/egg")} disabled={saving}>
                <FiX />{" "}{tr("Cancel")}</button>
              <button type="submit" className="aer-save-btn" disabled={saving || !!success || eggTotalExceeded || isDuplicateBatchDate}>
                <FiSave /> {saving ? "Saving..." : "Save Record"}
              </button>
            </div>
          </div>

        </form>

    </PageLayout>
  );
}