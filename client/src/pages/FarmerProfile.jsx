import { useLanguage } from "../i18n/LanguageContext";
import { useState, useRef, useEffect } from "react";
import Sidebar from "../components/Sidebar";
import {
  FiBell, FiCalendar, FiCamera, FiMail, FiPhone, FiUser,
  FiClock, FiLock, FiEye, FiEyeOff, FiSave, FiX, FiCheckCircle,
} from "react-icons/fi";
import "./Profile.css";
import {
  getMyProfile,
  updateMyProfile,
  changeMyPassword,
  uploadAvatar,
  updateTextSize,
} from "../api/profile";
import { updateStoredUser, normalizeTextSize, applyTextSize, TEXT_SIZES } from "../hooks/useUser";
import { TextSizeSection } from "./AdminProfile";

const EMPTY_PROFILE = {
  fullName: "",
  email: "",
  phone: "",
  address: "",
  avatar: "",
  dateJoined: "",
  status: "Active",
  position: "",
  employmentStatus: "",
  role: "Farmer",
  lastLogin: "",
  language: "English",
  textSize: "default",
  timezone: "(GMT+08:00) Asia/Manila",
  emailNotif: true,
  loginAlerts: true,
};

const STATUS_STYLE = {
  "Active":   { bg: "#eaf7f1", color: "#2e9e6b"},
  "Inactive": { bg: "#f0efec", color: "#7a7469" },
};


export default function FarmerProfile({ embedded = false, onBack }) {
  const { t, setLanguage } = useLanguage();
  const [saved, setSaved] = useState(EMPTY_PROFILE);
  const [form, setForm] = useState(EMPTY_PROFILE);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState("");
  const [error, setError] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [pendingAvatarFile, setPendingAvatarFile] = useState(null);
  const [pendingAvatarPreview, setPendingAvatarPreview] = useState("");
  const fileRef = useRef(null);
  const toastRef = useRef(null);
  const avatarPreviewRef = useRef("");
  const savingRef = useRef(false);

  useEffect(() => () => clearTimeout(toastRef.current), []);
  useEffect(() => () => { if (avatarPreviewRef.current) URL.revokeObjectURL(avatarPreviewRef.current); }, []);

  useEffect(() => {
  setLoading(true);
  getMyProfile()
    .then((data) => {
      console.log("PROFILE API:", data);

      const loaded = { ...EMPTY_PROFILE, ...(data.record || data.data || data) };
      const p = { ...loaded, textSize: normalizeTextSize(loaded.textSize) };

      // A device with no language choice yet adopts the account's saved language.
      try {
        if (localStorage.getItem("pb_lang") === null && p.language === "Filipino") setLanguage("Filipino");
      } catch { /* storage unavailable */ }

      console.log("PROFILE OBJECT:", p);

      setSaved(p);
      setForm(p);
    })
      .catch((err) => setError(t(err?.message || "Couldn't load your profile.")))
      .finally(() => setLoading(false));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty =
    form.fullName !== saved.fullName ||
    form.email !== saved.email ||
    form.phone !== saved.phone ||
    form.avatar !== saved.avatar ||
    normalizeTextSize(form.textSize) !== normalizeTextSize(saved.textSize) ||
    !!pendingAvatarFile;

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const clearPendingAvatar = () => {
    if (avatarPreviewRef.current) URL.revokeObjectURL(avatarPreviewRef.current);
    avatarPreviewRef.current = "";
    setPendingAvatarFile(null);
    setPendingAvatarPreview("");
  };

  // Selecting a photo only previews it locally — it is uploaded and
  // persisted when Save Changes is clicked.
  const onPickPhoto = (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";

    if (!file) return;

    if (avatarPreviewRef.current) URL.revokeObjectURL(avatarPreviewRef.current);
    const preview = URL.createObjectURL(file);
    avatarPreviewRef.current = preview;
    setPendingAvatarFile(file);
    setPendingAvatarPreview(preview);
    setError("");
  };

  const flash = (msg) => {
    setToast(msg);
    clearTimeout(toastRef.current);
    toastRef.current = setTimeout(() => setToast(""), 3000);
  };

  const onSave = async () => {
    if (savingRef.current) return;
    if (!form.fullName.trim() || !form.email.trim()) {
      flash(t("Full Name and Email are required."));
      return;
    }
    const nextTextSize = normalizeTextSize(form.textSize);
    if (!TEXT_SIZES.some((s) => s.value === nextTextSize)) {
      setError(t("Please choose a valid text size."));
      return;
    }
    const profileChanged =
      form.fullName !== saved.fullName ||
      form.email !== saved.email ||
      form.phone !== saved.phone ||
      form.avatar !== saved.avatar ||
      !!pendingAvatarFile;
    const textSizeChanged = nextTextSize !== normalizeTextSize(saved.textSize);
    savingRef.current = true;
    setSaving(true); setError("");
    try {
      let p = { ...saved };
      if (profileChanged) {
        let avatar = form.avatar;
        if (pendingAvatarFile) {
          const result = await uploadAvatar(pendingAvatarFile);
          avatar = result.avatar;
        }
        const updated = await updateMyProfile({ fullName: form.fullName, email: form.email, phone: form.phone, avatar });
        p = { ...form, avatar, ...(updated?.record || updated?.data || updated || {}), textSize: saved.textSize };
        clearPendingAvatar();
        updateStoredUser({ name: p.fullName, email: p.email, avatar: p.avatar });
        try { window.dispatchEvent(new Event("pb_data_changed")); } catch { /* ignore */ }
      }
      let sizeError = false;
      if (textSizeChanged) {
        try {
          await updateTextSize(nextTextSize);
          p = { ...p, textSize: nextTextSize };
          updateStoredUser({ textSize: nextTextSize });
          applyTextSize(nextTextSize);
        } catch {
          sizeError = true;
        }
      }
      setSaved(p);
      setForm(sizeError ? { ...p, textSize: nextTextSize } : p);
      if (sizeError) {
        setError(t(profileChanged ? "Your profile was saved, but the text size couldn't be saved. Please try again." : "Couldn't save the text size. Please try again."));
      } else {
        flash(t(profileChanged ? "Profile saved. Personnel record updated." : "Profile saved successfully."));
      }
    } catch (err) {
      setError(t(err?.message || "Couldn't save your profile. Please try again."));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const onCancel = () => {
    clearPendingAvatar();
    setForm(saved);
    setError("");
  };

  const st = STATUS_STYLE[saved.employmentStatus] || STATUS_STYLE["Active"];
  const today = new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

  return (
    <div className={embedded ? "pf-embedded" : "pf-page"}>
      {!embedded && <Sidebar />}

      <div className="pf-main">
        {}

        {error && <div className="pb-error-banner">{error}</div>}
        {loading && <p className="pb-loading-text">{t("Loading your profile...")}</p>}

        <div className="pf-layout">
          {}
          <div className="pf-card pf-side">
            <div className="pf-avatar-wrap">
              <div className="pf-avatar">
                {pendingAvatarPreview || form.avatar ? 
                <img
                  src={
                    pendingAvatarPreview
                      ? pendingAvatarPreview
                      : form.avatar?.startsWith("http")
                        ? form.avatar
                        : `${import.meta.env.VITE_API_URL || "http://localhost:5000"}${form.avatar}`
                  }
                  alt="Profile"
              /> : 
              <FiUser />}
              </div>
              <button className="pf-cam" onClick={() => fileRef.current?.click()} disabled={saving} aria-label={t("Change photo")}><FiCamera /></button>
              <input ref={fileRef} type="file" accept="image/*" hidden onChange={onPickPhoto} />
            </div>
            <h3 className="pf-name">{form.fullName || "—"}</h3>
            <p className="pf-pos">{saved.position}</p>

            <div className="pf-divider" />

            <div className="pf-info-list">
              <div className="pf-info-row"><FiMail />{form.email || "—"}</div>
              <div className="pf-info-row"><FiPhone />{form.phone || "—"}</div>
              <div className="pf-info-row"><FiCalendar />{t("Joined:")} {saved.dateJoined}</div>
              <div className="pf-info-row"><FiUser />{t("Position:")} {saved.position}</div>
              <div className="pf-info-row"><FiClock />{t("Last Login:")} {saved.lastLogin}</div>
            </div>

            <button className="pf-changepass" onClick={() => setShowPass(true)}>
              <FiLock /> {t("Change Password")}
            </button>
          </div>

          {}
          <div className="pf-right">
          <div className="pf-card pf-section">
            <div className="pf-section-head">
              <div className="pf-section-ico"><FiUser /></div>
              <h2>{t("Personal Information")}</h2>
            </div>

            <div className="pf-grid">
              <div className="pf-field">
                <label className="pf-label">{t("Full Name")}<span className="req">*</span></label>
                <input className="pf-input" value={form.fullName} onChange={(e) => set("fullName", e.target.value)} placeholder={t("Full name")} />
              </div>
              <div className="pf-field">
                <label className="pf-label">{t("Email Address")}<span className="req">*</span></label>
                <input className="pf-input" type="email" value={form.email} onChange={(e) => set("email", e.target.value)} placeholder="you@email.com" />
              </div>

              <div className="pf-field">
                <label className="pf-label">{t("Contact Number")}</label>
                <input className="pf-input" value={form.phone} onChange={(e) => set("phone", e.target.value)} placeholder="0912 345 6789" />
              </div>

              <div className="pf-field">
                <label className="pf-label">{t("Position")}</label>
                <input className="pf-input readonly" value={saved.position} readOnly tabIndex={-1} />
              </div>
              <div className="pf-field">
                <label className="pf-label">{t("Employment Status")}</label>
                <span className="pf-status-pill" style={{ background: st.bg, color: st.color }}>
                  {st.dot} {saved.employmentStatus ? t(saved.employmentStatus) : "—"}
                </span>
              </div>

              <div className="pf-field">
                <label className="pf-label">{t("Date Joined")}</label>
                <input className="pf-input readonly" value={saved.dateJoined} readOnly tabIndex={-1} />
              </div>
              <div className="pf-field">
                <label className="pf-label">{t("Last Login")}</label>
                <input className="pf-input readonly" value={saved.lastLogin} readOnly tabIndex={-1} />
              </div>
            </div>
          </div>

          <TextSizeSection value={form.textSize} savedValue={saved.textSize} onChange={(v) => set("textSize", v)} disabled={saving} />
          </div>
        </div>

        {}
        <div className="pf-actions">
          <button className="pf-btn pf-btn-cancel" onClick={onCancel} disabled={!dirty || saving}>{t("Cancel")}</button>
          <button className="pf-btn pf-btn-save" onClick={onSave} disabled={!dirty || saving}><FiSave /> {saving ? t("Saving...") : t("Save Changes")}</button>
        </div>
      </div>

      {toast && <div className="pf-toast"><FiCheckCircle /> {toast}</div>}

      {}
      {showPass && <ChangePasswordModal onClose={() => setShowPass(false)} />}
    </div>
  );
}

function ChangePasswordModal({ onClose }) {
  const { t } = useLanguage();
  const [vals, setVals] = useState({ current: "", next: "", confirm: "" });
  const [show, setShow] = useState({ current: false, next: false, confirm: false });
  const [msg, setMsg] = useState(null);  const [submitting, setSubmitting] = useState(false);

  const set = (k, v) => setVals((s) => ({ ...s, [k]: v }));
  const toggle = (k) => setShow((s) => ({ ...s, [k]: !s[k] }));

  const submit = async () => {
    if (submitting) return;
    if (!vals.current || !vals.next || !vals.confirm) {
      return setMsg({ type: "error", text: t("Please fill in all password fields.") });
    }
    if (vals.next.length < 8) {
      return setMsg({ type: "error", text: t("New password must be at least 8 characters.") });
    }
    if (vals.next === vals.current) {
      return setMsg({ type: "error", text: t("New password must be different from the current one.") });
    }
    if (vals.next !== vals.confirm) {
      return setMsg({ type: "error", text: t("New password and confirmation do not match.") });
    }
    setSubmitting(true);
    try {
      await changeMyPassword({ currentPassword: vals.current, newPassword: vals.next });
      setMsg({ type: "success", text: t("Password updated successfully!") });
      setTimeout(onClose, 1300);
    } catch (err) {
      setMsg({ type: "error", text: t(err?.message || "Couldn't update your password. Please try again.") });
    } finally {
      setSubmitting(false);
    }
  };

  const fields = [
    { label: "Current Password", k: "current", placeholder: "Enter current password" },
    { label: "New Password", k: "next", placeholder: "Enter new password" },
    { label: "Confirm New Password", k: "confirm", placeholder: "Re-enter new password" },
  ];

  return (
    <div className="pf-overlay" onClick={onClose}>
      <div className="pf-modal" onClick={(e) => e.stopPropagation()}>
        <div className="pf-modal-head">
          <h3>{t("Change Password")}</h3>
          <button onClick={onClose} aria-label={t("Close")}><FiX /></button>
        </div>
        <p className="pf-modal-sub">{t("Use at least 8 characters. Keep your account secure.")}</p>

        {msg && (
          <div className={`pf-msg ${msg.type}`}>
            {msg.type === "success" ? <FiCheckCircle /> : <FiX />} {msg.text}
          </div>
        )}

        {fields.map((f) => (
          <div className="pf-pass-field" key={f.k}>
            <label>{t(f.label)}</label>
            <div className="pf-pass-input">
              <input
                type={show[f.k] ? "text" : "password"}
                value={vals[f.k]}
                onChange={(e) => set(f.k, e.target.value)}
                placeholder={t(f.placeholder)}
              />
              <button className="pf-eye" onClick={() => toggle(f.k)} aria-label={t("Toggle visibility")} tabIndex={-1}>
                {show[f.k] ? <FiEyeOff /> : <FiEye />}
              </button>
            </div>
          </div>
        ))}

        <div className="pf-modal-btns">
          <button className="pf-mb-cancel" onClick={onClose} disabled={submitting}>{t("Cancel")}</button>
          <button className="pf-mb-update" onClick={submit} disabled={submitting}>{submitting ? t("Updating...") : t("Update Password")}</button>
        </div>
      </div>
    </div>
  );
}