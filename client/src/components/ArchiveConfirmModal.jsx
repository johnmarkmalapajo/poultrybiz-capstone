import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import "./ArchiveConfirmModal.css";
import { useLanguage } from "../i18n/LanguageContext";

/**
 * ArchiveConfirmModal — same visual design across every page (matches the
 * Logout confirmation and Flock Profile's archive confirmation): cream
 * card, bold title, pill-shaped Cancel/Archive buttons.
 *
 * Pair with useArchiveConfirm() — pass its `pending`, `cancelArchive`,
 * and `confirmArchive` straight through.
 */
export default function ArchiveConfirmModal({ pending, onCancel, onConfirm }) {
  const { t: tr } = useLanguage();
  if (!pending) return null;

  return (
    <div className="pb-confirm-overlay" onClick={onCancel}>
      <div className="pb-confirm-modal" onClick={(e) => e.stopPropagation()}>
        <h3 className="pb-confirm-title">{tr("Archive Record")}</h3>
        <p className="pb-confirm-message">{tr("Move \"")}{pending.name || "this record"}{tr("\" to the archive? You can restore it anytime from the Archive page.")}</p>
        <div className="pb-confirm-actions">
          <button className="pb-confirm-cancel" onClick={onCancel}>{tr("Cancel")}</button>
          <button className="pb-confirm-archive" onClick={onConfirm}>{tr("Archive")}</button>
        </div>
      </div>
    </div>
  );
}

const hasViewText = (value) => value != null && String(value).trim() !== "";

export function TextViewModal({ title, label = "Remarks", text, details = [], onClose }) {
  const { t: tr } = useLanguage();

  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const shown = details.filter((d) => d && hasViewText(d.value));

  return createPortal(
    <div className="pb-confirm-overlay" onClick={onClose}>
      <div
        className="pb-confirm-modal pb-text-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title || tr(label)}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="pb-confirm-title">{title || tr(label)}</h3>
        {shown.length > 0 && (
          <div className="pb-text-modal-details">
            {shown.map((d) => (
              <div key={d.label}>
                <small>{tr(d.label)}</small>
                <p>{d.value}</p>
              </div>
            ))}
          </div>
        )}
        <small className="pb-text-modal-label">{tr(label)}</small>
        <div className="pb-view-text-body">{hasViewText(text) ? String(text) : "—"}</div>
        <div className="pb-confirm-actions">
          <button type="button" className="pb-confirm-cancel" onClick={onClose} autoFocus>{tr("Close")}</button>
        </div>
      </div>
    </div>,
    document.body
  );
}

export function ViewTextCell({ text, label = "Remarks", title, details, onView }) {
  const { t: tr } = useLanguage();
  const [open, setOpen] = useState(false);

  if (!hasViewText(text)) return <span className="pb-view-text-empty">—</span>;

  return (
    <>
      <button
        type="button"
        className="pb-view-text-link"
        onClick={(e) => {
          e.stopPropagation();
          if (onView) onView();
          else setOpen(true);
        }}
      >
        {tr(`View ${label}`)}
      </button>
      {open && (
        <TextViewModal title={title} label={label} text={text} details={details} onClose={() => setOpen(false)} />
      )}
    </>
  );
}