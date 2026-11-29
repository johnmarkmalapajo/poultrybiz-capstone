import { useLanguage } from "../i18n/LanguageContext";
import { useState, useRef, useEffect } from "react";
import Sidebar from "../components/Sidebar";
import {
  FiBell, FiCalendar, FiCamera, FiMail, FiPhone, FiUser, FiClock, FiMapPin,
  FiLock, FiEye, FiEyeOff, FiSave, FiX, FiCheckCircle, FiSettings, FiImage,
  FiType, FiRotateCcw, FiMinus, FiPlus,
} from "react-icons/fi";
import "./Profile.css";
import { useUser } from "../hooks/useUser";
import { updateStoredUser, TEXT_SIZES, normalizeTextSize, applyTextSize } from "../hooks/useUser";
import {
  getMyProfile,
  updateMyProfile,
  updateEmailNotifications,
  changeMyPassword,
  uploadAvatar,
  uploadFarmLogo,
  updateTextSize,
} from "../api/profile";

const storedTextSize = () => {
  try { return normalizeTextSize(JSON.parse(localStorage.getItem("user") || "{}").textSize); }
  catch { return "default"; }
};

/**
 * My Profile > Text Size, shared by the Owner (AdminProfile) and Farmer
 * (FarmerProfile) pages. Picking a size applies it to the whole app at once
 * (no refresh) and saves it on the signed-in account right away, so it is
 * the same after logout / login and on every device. Each account keeps its
 * own size. If saving fails, the previous size comes back.
 */
export function TextSizeSection() {
  const { t } = useLanguage();
  const [size, setSize] = useState(storedTextSize);
  const [status, setStatus] = useState(null); // null | saving | saved | error
  const savedRef = useRef(size);
  const requestRef = useRef(0);

  // The account's size can arrive from the server after this page opened
  // (AuthGate refreshes the stored user).
  useEffect(() => {
    const onUser = () => {
      const v = storedTextSize();
      savedRef.current = v;
      setSize(v);
    };
    window.addEventListener("pb_user_updated", onUser);
    return () => window.removeEventListener("pb_user_updated", onUser);
  }, []);

  const choose = async (value) => {
    value = normalizeTextSize(value);
    if (value === size && status !== "error") return;
    const request = ++requestRef.current;
    setSize(value);
    applyTextSize(value);
    setStatus("saving");
    try {
      await updateTextSize(value);
      if (request !== requestRef.current) return;
      savedRef.current = value;
      updateStoredUser({ textSize: value });
      setStatus("saved");
    } catch {
      if (request !== requestRef.current) return;
      setSize(savedRef.current);
      applyTextSize(savedRef.current);
      setStatus("error");
    }
  };

  const index = TEXT_SIZES.findIndex((s) => s.value === size);
  const current = TEXT_SIZES[index] || TEXT_SIZES[1];

  return (
    <div className="pf-card pf-section pf-textsize">
      <div className="pf-section-head"><div className="pf-section-ico"><FiType /></div><h2>{t("Text Size")}</h2></div>
      <p className="pf-textsize-note">{t("Adjust the text size used across PoultryBiz. It is saved to your account and applies on every device you sign in to.")}</p>

      <div className="pf-textsize-current">
        <button
          type="button"
          className="pf-textsize-step"
          onClick={() => choose(TEXT_SIZES[Math.max(0, index - 1)].value)}
          disabled={index <= 0}
          aria-label={t("Decrease text size")}
        ><FiMinus /></button>
        <span className="pf-textsize-label" aria-live="polite">
          {t("Current size:")} <strong>{t(current.label)}</strong>
        </span>
        <button
          type="button"
          className="pf-textsize-step"
          onClick={() => choose(TEXT_SIZES[Math.min(TEXT_SIZES.length - 1, index + 1)].value)}
          disabled={index >= TEXT_SIZES.length - 1}
          aria-label={t("Increase text size")}
        ><FiPlus /></button>
      </div>

      <div className="pf-textsize-options" role="radiogroup" aria-label={t("Text Size")}>
        {TEXT_SIZES.map((s) => (
          <button
            key={s.value}
            type="button"
            role="radio"
            aria-checked={size === s.value}
            className={`pf-textsize-option${size === s.value ? " active" : ""}`}
            onClick={() => choose(s.value)}
          >
            {/* Fixed sample size (not scaled) so each option shows how big it is. */}
            <span className="pf-textsize-sample" style={{ fontSize: `${Math.round(18 * s.scale)}px` }} aria-hidden="true">Aa</span>
            <span className="pf-textsize-name">{t(s.label)}</span>
          </button>
        ))}
      </div>

      <div className="pf-textsize-foot">
        <span className={`pf-textsize-status${status === "error" ? " error" : ""}`} role="status">
          {status === "saving" && t("Saving...")}
          {status === "saved" && <><FiCheckCircle /> {t("Saved to your account")}</>}
          {status === "error" && t("Couldn't save the text size. Please try again.")}
        </span>
        <button
          type="button"
          className="pf-btn pf-btn-cancel pf-textsize-reset"
          onClick={() => choose("default")}
          disabled={size === "default"}
        >
          <FiRotateCcw /> {t("Reset to Default")}
        </button>
      </div>
    </div>
  );
}

const EMPTY_ADMIN = {
  fullName: "", email: "", phone: "", address: "", avatar: "",
  dateJoined: "", status: "Active", role: "Owner", position: "", employmentStatus: "", lastLogin: "",
  language: "English", timezone: "(GMT+08:00) Asia/Manila",
  emailNotif: true, loginAlerts: true,
  farmName: "", farmLocation: "", farmLogo: "", farmContact: "", farmEmail: "",
};

const STATUS_STYLE = {
  "Active":   { bg: "#eaf7f1", color: "#2e9e6b" },
  "Inactive": { bg: "#f0efec", color: "#7a7469" },
};


export default function AdminProfile({ embedded = false, onBack }) {
  const { t, setLanguage } = useLanguage();
  const { isOwner } = useUser();
  const [saved, setSaved] = useState(EMPTY_ADMIN);
  const [form, setForm] = useState(EMPTY_ADMIN);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState("");
  const [error, setError] = useState("");
  const [pendingLogoFile, setPendingLogoFile] = useState(null);
  const [pendingLogoPreview, setPendingLogoPreview] = useState("");
  const [pendingAvatarFile, setPendingAvatarFile] = useState(null);
  const [pendingAvatarPreview, setPendingAvatarPreview] = useState("");
  const avatarPreviewRef = useRef("");
  const [showPass, setShowPass] = useState(false);
  const fileRef = useRef(null);
  const logoFileRef = useRef(null);
  const toastRef = useRef(null);
  useEffect(() => () => clearTimeout(toastRef.current), []);
  useEffect(() => () => { if (avatarPreviewRef.current) URL.revokeObjectURL(avatarPreviewRef.current); }, []);

  useEffect(() => {
    setLoading(true);
    getMyProfile()
      .then((data) => {
        const loaded = { ...EMPTY_ADMIN, ...(data.record || data.data || data) };
        // Language: this device's choice wins; a device with no choice yet
        // adopts the language saved on the account.
        let storedLang = null;
        try { storedLang = localStorage.getItem("pb_lang"); } catch { /* storage unavailable */ }
        const lang = storedLang || (loaded.language === "Filipino" ? "Filipino" : "English");
        if (!storedLang) setLanguage(lang);
        const p = { ...loaded, language: lang };
        setSaved(p);
        setForm(p);
      })
      .catch((err) => setError(t(err?.message || "Couldn't load your profile.")))
      .finally(() => setLoading(false));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = JSON.stringify(form) !== JSON.stringify(saved) || !!pendingAvatarFile || !!pendingLogoFile;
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

  const flash = (m) => { setToast(m); clearTimeout(toastRef.current); toastRef.current = setTimeout(() => setToast(""), 3000); };

  const [emailSaving, setEmailSaving] = useState(false);
  const toggleEmailNotif = async () => {
    if (emailSaving) return;
    const next = !form.emailNotif;
    setEmailSaving(true);
    setError("");
    setForm((f) => ({ ...f, emailNotif: next }));
    try {
      const res = await updateEmailNotifications(next);
      const value = typeof res?.emailNotif === "boolean" ? res.emailNotif : next;
      setForm((f) => ({ ...f, emailNotif: value }));
      setSaved((s) => ({ ...s, emailNotif: value }));
      flash(value ? t("Email Notifications turned ON.") : t("Email Notifications turned OFF. No notification emails will be sent."));
    } catch (err) {
      setForm((f) => ({ ...f, emailNotif: !next }));
      setError(t(err?.message || "Couldn't save Email Notifications. Please try again."));
    } finally {
      setEmailSaving(false);
    }
  };

const onPickLogo = (e) => {
  const file = e.target.files?.[0];

  if (!file) return;

  if (pendingLogoPreview) URL.revokeObjectURL(pendingLogoPreview);

  setPendingLogoFile(file);
  setPendingLogoPreview(URL.createObjectURL(file));
};

  const onSave = async () => {
    if (!form.fullName.trim() || !form.email.trim()) {
      return flash(t("Full Name and Email are required."));
    }
    setSaving(true); setError("");
    try {
      let avatar = form.avatar;
      if (pendingAvatarFile) {
        const result = await uploadAvatar(pendingAvatarFile);
        avatar = result.avatar;
      }
      let farmLogo = form.farmLogo;
      if (pendingLogoFile) {
        const result = await uploadFarmLogo(pendingLogoFile);
        farmLogo = result.farmLogo;
      }
      const payload = {
        fullName: form.fullName, email: form.email, phone: form.phone, address: form.address,
        avatar, language: form.language, timezone: form.timezone,
        emailNotif: form.emailNotif, loginAlerts: form.loginAlerts,
        farmName: form.farmName, farmLocation: form.farmLocation,
        farmContact: form.farmContact, farmEmail: form.farmEmail,
      };
      const updated = await updateMyProfile(payload);
      const p = { ...form, avatar, ...(updated?.record || updated?.data || updated || {}), farmLogo };
      if (pendingLogoPreview) URL.revokeObjectURL(pendingLogoPreview);
      setPendingLogoFile(null);
      setPendingLogoPreview("");
      clearPendingAvatar();
      setSaved(p);
      setForm(p);
      updateStoredUser({ name: p.fullName, email: p.email, avatar: p.avatar });
      setLanguage(p.language === "Filipino" ? "Filipino" : "English");
      flash(t("Profile saved successfully."));
    } catch (err) {
      setError(t(err?.message || "Couldn't save your profile. Please try again."));
    } finally {
      setSaving(false);
    }
  };
  const onCancel = () => {
    if (pendingLogoPreview) URL.revokeObjectURL(pendingLogoPreview);
    setPendingLogoFile(null);
    setPendingLogoPreview("");
    clearPendingAvatar();
    setForm(saved);
    setLanguage(saved.language === "Filipino" ? "Filipino" : "English");
  };

  const st = STATUS_STYLE[form.employmentStatus] || STATUS_STYLE["Active"];
  const joinedLabel = (() => { const d = new Date(form.dateJoined); return isNaN(d) ? form.dateJoined : d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }); })();
  const today = new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

  return (
    <div className={embedded ? "pf-embedded" : "pf-page"}>
      {!embedded && <Sidebar />}

      <div className="pf-main">

        {error && <div className="pb-error-banner">{error}</div>}
        {loading && <p className="pb-loading-text">{t("Loading your profile...")}</p>}

        <div className="pf-layout">
          {}
          <div className="pf-card pf-side">
            <div className="pf-avatar-wrap">
              <div className="pf-avatar">{pendingAvatarPreview || form.avatar ? 
                <img src={
                  pendingAvatarPreview
                  ? pendingAvatarPreview
                  : form.avatar?.startsWith("http")
                  ? form.avatar
                  : `${import.meta.env.VITE_API_URL || "http://localhost:5000"}${form.avatar}`
                }
                alt="Profile"
              /> 
              : <FiUser />
              }
              </div>
              <button className="pf-cam" onClick={() => fileRef.current?.click()} disabled={saving} aria-label={t("Change photo")}><FiCamera /></button>
              <input ref={fileRef} type="file" accept="image/*" hidden onChange={onPickPhoto} />
            </div>
            <h3 className="pf-name">{form.fullName || "—"}</h3>
            <p className="pf-pos">{form.position || "—"}</p>
            <div className="pf-divider" />
            <div className="pf-info-list">
              <div className="pf-info-row"><FiMail />{form.email || "—"}</div>
              <div className="pf-info-row"><FiPhone />{form.phone || "—"}</div>
              <div className="pf-info-row"><FiCalendar />{t("Joined:")} {joinedLabel}</div>
              <div className="pf-info-row"><FiUser />{t("Position:")} {form.position || "—"}</div>
              <div className="pf-info-row"><FiClock />{t("Last Login:")} {saved.lastLogin}</div>
            </div>
            <button className="pf-changepass" onClick={() => setShowPass(true)}><FiLock /> {t("Change Password")}</button>
          </div>

          {}
          <div className="pf-right">
            {}
            <div className="pf-card pf-section">
              <div className="pf-section-head"><div className="pf-section-ico"><FiUser /></div><h2>{t("Personal Information")}</h2></div>
              <div className="pf-grid">
                <div className="pf-field">
                  <label className="pf-label">{t("Full Name")}<span className="req">*</span></label>
                  <input className="pf-input" value={form.fullName} onChange={(e) => set("fullName", e.target.value)} />
                </div>
                <div className="pf-field">
                  <label className="pf-label">{t("Email Address")}<span className="req">*</span></label>
                  <input className="pf-input" type="email" value={form.email} onChange={(e) => set("email", e.target.value)} />
                </div>
                <div className="pf-field">
                  <label className="pf-label">{t("Phone Number")}</label>
                  <input className="pf-input" value={form.phone} onChange={(e) => set("phone", e.target.value)} />
                </div>
                <div className="pf-field">
                  <label className="pf-label">{t("Position")}</label>
                  <input className="pf-input readonly" value={form.position || "—"} readOnly tabIndex={-1} />
                </div>
                <div className="pf-field full">
                  <label className="pf-label">{t("Address")}</label>
                  <input className="pf-input" value={form.address} onChange={(e) => set("address", e.target.value)} />
                </div>
                <div className="pf-field">
                  <label className="pf-label">{t("Date Joined")}</label>
                  <input
                    className="pf-input readonly"
                    type="date"
                    value={form.dateJoined}
                    readOnly
                    disabled
                    tabIndex={-1}
                  />
                </div>
                <div className="pf-field">
                  <label className="pf-label">{t("Employment Status")}</label>
                  <span className="pf-status-pill" style={{ background: st.bg, color: st.color }}>
                    {st.dot} {form.employmentStatus ? t(form.employmentStatus) : "—"}
                  </span>
                </div>
                <div className="pf-field">
                  <label className="pf-label">{t("Last Login")}</label>
                  <input className="pf-input readonly" value={saved.lastLogin || "—"} readOnly tabIndex={-1} />
                </div>
              </div>
            </div>

            {}
            <div className="pf-card pf-section">
              <div className="pf-section-head"><div className="pf-section-ico"><FiSettings /></div><h2>{t("Account Preferences")}</h2></div>
              <div className="pf-grid">
                <div className="pf-field">
                  <label className="pf-label">{t("Language")}</label>
                  <select className="pf-select" value={form.language} onChange={(e) => { set("language", e.target.value); setLanguage(e.target.value); }}>
                    <option>English</option><option>Filipino</option>
                  </select>
                </div>
                <div className="pf-field">
                  <label className="pf-label">{t("Time Zone")}</label>
                  <select className="pf-select" value={form.timezone} onChange={(e) => set("timezone", e.target.value)}>
                    <option>(GMT+08:00) Asia/Manila</option><option>(GMT+00:00) UTC</option>
                  </select>
                </div>
              </div>
              <div style={{ marginTop: 8 }}>
                <div className="pf-pref-row">
                  <div className="pf-pref-text"><h4>{t("Email Notifications")}</h4><p>{t("Send PoultryBiz notifications by email to you and your Farmers. When off, no notification emails are sent; notifications still appear in the system.")}</p></div>
                  <button className={`pf-switch ${form.emailNotif ? "on" : ""}`} onClick={toggleEmailNotif} disabled={emailSaving} aria-pressed={!!form.emailNotif} aria-label={t("Toggle email notifications")} />
                </div>
                <div className="pf-pref-row">
                  <div className="pf-pref-text"><h4>{t("Login Alerts")}</h4><p>{t("Get notified when a new device logs in to your account.")}</p></div>
                  <button className={`pf-switch ${form.loginAlerts ? "on" : ""}`} onClick={() => set("loginAlerts", !form.loginAlerts)} aria-label={t("Toggle login alerts")} />
                </div>
              </div>
            </div>

            <TextSizeSection />

            {}
            {isOwner && (
              <div className="pf-card pf-section">
                <div className="pf-section-head"><div className="pf-section-ico"><FiImage /></div><h2>{t("Farm Information")}</h2></div>
                <p style={{ fontSize: 12.5, color: "#8a8478", margin: "-8px 0 14px" }}>
                  {t("Shown on exported reports (PDF headers) across the system.")}
                </p>
                <div className="pf-grid">
                  <div className="pf-field">
                    <label className="pf-label">{t("Farm Name")}</label>
                    <input className="pf-input" value={form.farmName} onChange={(e) => set("farmName", e.target.value)} placeholder={t("e.g. DMDC Farm")} />
                  </div>
                  <div className="pf-field">
                    <label className="pf-label">{t("Farm Location")}</label>
                    <input className="pf-input" value={form.farmLocation} onChange={(e) => set("farmLocation", e.target.value)} placeholder={t("e.g. Poras, Boac, Marinduque")} />
                  </div>
                  <div className="pf-field">
                    <label className="pf-label">{t("Farm Contact Number")}</label>
                    <input className="pf-input" value={form.farmContact} onChange={(e) => set("farmContact", e.target.value)} placeholder={t("e.g. 0917-123-4567")} />
                  </div>
                  <div className="pf-field">
                    <label className="pf-label">{t("Farm Email")} <span style={{ fontWeight: 400, color: "#a39e94" }}>({t("optional")})</span></label>
                    <input className="pf-input" type="email" value={form.farmEmail} onChange={(e) => set("farmEmail", e.target.value)} placeholder={t("e.g. contact@dmdcfarm.com")} />
                  </div>
                  <div className="pf-field full">
                    <label className="pf-label">{t("Farm Logo")}</label>
                    <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                      <div style={{ width: 64, height: 64, borderRadius: 10, border: "1px solid #e4e0d8", display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden", background: "#faf8f3", flexShrink: 0 }}>
                        {pendingLogoPreview || form.farmLogo ? (
                          <img
                            src={pendingLogoPreview || (form.farmLogo?.startsWith("http") ? form.farmLogo : `${import.meta.env.VITE_API_URL || "http://localhost:5000"}${form.farmLogo}`)}
                            alt="Farm logo"
                            style={{ width: "100%", height: "100%", objectFit: "cover" }}
                          />
                        ) : <FiImage style={{ color: "#c9c2b3" }} />}
                      </div>
                      <div>
                        <button type="button" className="pf-btn pf-btn-cancel" onClick={() => logoFileRef.current?.click()} disabled={saving}>
                          <FiCamera /> {pendingLogoPreview || form.farmLogo ? t("Change Logo") : t("Upload Logo")}
                        </button>
                        <input ref={logoFileRef} type="file" accept="image/*" hidden onChange={onPickLogo} />
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="pf-actions">
          <button className="pf-btn pf-btn-cancel" onClick={onCancel} disabled={!dirty || saving}>{t("Cancel")}</button>
          <button className="pf-btn pf-btn-save" onClick={onSave} disabled={!dirty || saving}><FiSave /> {saving ? t("Saving...") : t("Save Changes")}</button>
        </div>
      </div>

      {toast && <div className="pf-toast"><FiCheckCircle /> {toast}</div>}
      {showPass && <ChangePasswordModal onClose={() => setShowPass(false)} />}
    </div>
  );
}

function ChangePasswordModal({ onClose }) {
  const { t } = useLanguage();
  const [vals, setVals] = useState({ current: "", next: "", confirm: "" });
  const [show, setShow] = useState({ current: false, next: false, confirm: false });
  const [msg, setMsg] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const set = (k, v) => setVals((s) => ({ ...s, [k]: v }));
  const toggle = (k) => setShow((s) => ({ ...s, [k]: !s[k] }));
  const fields = [
    { label: "Current Password", k: "current", placeholder: "Enter current password" },
    { label: "New Password", k: "next", placeholder: "Enter new password" },
    { label: "Confirm New Password", k: "confirm", placeholder: "Re-enter new password" },
  ];
  const submit = async () => {
    if (submitting) return;
    if (!vals.current || !vals.next || !vals.confirm) return setMsg({ type: "error", text: t("Please fill in all password fields.") });
    if (vals.next.length < 8) return setMsg({ type: "error", text: t("New password must be at least 8 characters.") });
    if (vals.next === vals.current) return setMsg({ type: "error", text: t("New password must be different from the current one.") });
    if (vals.next !== vals.confirm) return setMsg({ type: "error", text: t("New password and confirmation do not match.") });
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
  return (
    <div className="pf-overlay" onClick={onClose}>
      <div className="pf-modal" onClick={(e) => e.stopPropagation()}>
        <div className="pf-modal-head"><h3>{t("Change Password")}</h3><button onClick={onClose} aria-label={t("Close")}><FiX /></button></div>
        <p className="pf-modal-sub">{t("Use at least 8 characters. Keep your account secure.")}</p>
        {msg && <div className={`pf-msg ${msg.type}`}>{msg.type === "success" ? <FiCheckCircle /> : <FiX />} {msg.text}</div>}
        {fields.map((f) => (
          <div className="pf-pass-field" key={f.k}>
            <label>{t(f.label)}</label>
            <div className="pf-pass-input">
              <input type={show[f.k] ? "text" : "password"} value={vals[f.k]} onChange={(e) => set(f.k, e.target.value)} placeholder={t(f.placeholder)} />
              <button className="pf-eye" onClick={() => toggle(f.k)} aria-label={t("Toggle visibility")} tabIndex={-1}>{show[f.k] ? <FiEyeOff /> : <FiEye />}</button>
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