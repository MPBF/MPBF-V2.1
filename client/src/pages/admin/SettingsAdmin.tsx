import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Building2, Check, RotateCw } from "lucide-react";
import FactoryAttendanceSettings from "./FactoryAttendanceSettings";
import OfficialHolidaysSettings from "./OfficialHolidaysSettings";
import { api, can, list, type Row } from "../../lib/app-api";
import { useTranslation } from "react-i18next";
import { settingsMessage as message, renderSettingsMessage, settingsRequestError, type SettingsMessage } from "./settings-messages";

export default function SettingsAdmin({ user, refreshToken = 0 }: { user?: Row; refreshToken?: number }) {
  const { i18n } = useTranslation();
  const isEn = i18n.language.startsWith("en");
  const label = (ar: string, en: string) => isEn ? en : ar;
  const canManageSettings = !user || can(user, ["manage_settings", "admin"]);
  const [profile, setProfile] = useState<Row>({
    name: "",
    name_ar: "",
    tax_number: "",
    phone: "",
    email: "",
    address: "",
    default_language: "ar",
  });
  const [settings, setSettings] = useState<Row[]>([]);
  const [logoDataUrl, setLogoDataUrl] = useState("");
  const [logoFileName, setLogoFileName] = useState("");
  const [error, setError] = useState<SettingsMessage>("");
  const [saved, setSaved] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const initialized = useRef(false);
  const edited = useRef(false);
  const editVersion = useRef(0);
  const requestId = useRef(0);
  const savingRef = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const languageOptions = [
    { value: "ar", label: "العربية" },
    { value: "en", label: "English" },
  ];

  const settingsByKey = useMemo(
    () => Object.fromEntries(settings.map((row) => [String(row.setting_key), row])),
    [settings],
  );
  const identityReady = initialized.current;
  const formDisabled = loading || saving || !identityReady;

  const load = async () => {
    if (savingRef.current) return;
    const request = ++requestId.current;
    setLoading(true);
    setError("");
    try {
      const [company, sys] = await Promise.all([api("/company-profile"), list("/system-settings")]);
      if (request !== requestId.current) return;
      const rows = Array.isArray(sys) ? sys : [];
      setSettings(rows);
      if (!initialized.current || !edited.current) {
        const loadedProfile = company || {};
        setProfile({
          name: loadedProfile.name ?? "",
          name_ar: loadedProfile.name_ar ?? "",
          tax_number: loadedProfile.tax_number ?? "",
          phone: loadedProfile.phone ?? "",
          email: loadedProfile.email ?? "",
          address: loadedProfile.address ?? "",
          default_language: loadedProfile.default_language ?? "ar",
        });
        const byKey = Object.fromEntries(rows.map((row: Row) => [String(row.setting_key), row]));
        setLogoDataUrl(String(byKey.company_logo_data_url?.setting_value ?? ""));
        setLogoFileName(String(byKey.company_logo_file_name?.setting_value ?? ""));
        edited.current = false;
        initialized.current = true;
      }
    } catch (cause) {
      if (request === requestId.current) setError(settingsRequestError(cause));
    } finally {
      if (request === requestId.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (!canManageSettings) {
      setLoading(false);
      return;
    }
    void load();
  }, [refreshToken, canManageSettings]);
  // Keep async responses from a previous refresh from replacing this screen.
  useEffect(() => () => { requestId.current++; }, []);

  const upsertSetting = async (key: string, value: string, type: string, description: string) => {
    let existing = settingsByKey[key];
    if (!existing) {
      const candidates = await list("/system-settings", key);
      if (Array.isArray(candidates)) {
        const matchingSetting = candidates.find((row) => String(row.setting_key) === key);
        if (matchingSetting) existing = matchingSetting;
      }
    }
    if (existing?.id) {
      await api(`/system-settings/${existing.id}`, {
        method: "PUT",
        body: JSON.stringify({ setting_value: value }),
      });
      return;
    }
    await api("/system-settings", {
      method: "POST",
      body: JSON.stringify({
        setting_key: key,
        setting_value: value,
        setting_type: type,
        description,
        is_editable: true,
      }),
    });
  };

  const markEdited = () => {
    editVersion.current++;
    edited.current = true;
    setSaved("");
    setError("");
  };

  const saveCompanyAndOperations = async (event: FormEvent) => {
    event.preventDefault();
    if (savingRef.current || loading) return;
    savingRef.current = true;
    setSaving(true);
    const versionAtSave = editVersion.current;
    const profileAtSave = { ...profile };
    const logoAtSave = logoDataUrl;
    const logoNameAtSave = logoFileName;
    setError("");
    setSaved("");
    try {
      if (!String(profileAtSave.name || "").trim()) throw new Error(label("اسم الشركة مطلوب", "Company name is required"));
      await api("/company-profile", {
        method: "PUT",
        body: JSON.stringify({
          name: String(profileAtSave.name).trim(),
          name_ar: profileAtSave.name_ar || null,
          tax_number: profileAtSave.tax_number || null,
          phone: profileAtSave.phone || null,
          email: profileAtSave.email || null,
          address: profileAtSave.address || null,
          default_language: profileAtSave.default_language || "ar",
        }),
      });
      await upsertSetting("company_logo_data_url", logoAtSave || "", "string", "ملف شعار الشركة المرفوع");
      await upsertSetting("company_logo_file_name", logoNameAtSave || "", "string", "اسم ملف شعار الشركة");
      setSettings(await list("/system-settings"));
      if (versionAtSave === editVersion.current) {
        setSaved(label("تم حفظ هوية المصنع", "Factory identity saved"));
        edited.current = false;
      }
      window.dispatchEvent(new Event("branding:updated"));
    } catch (e) {
      setError(settingsRequestError(e));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const onLogoFileChange = (event: any) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setError(message("ملف الشعار يجب أن يكون صورة", "Logo must be an image"));
      return;
    }
    if (file.size > 1_500_000) {
      setError(message("حجم الشعار كبير. الحد الأقصى 1.5MB", "Logo is too large. Maximum size is 1.5 MB"));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setLogoDataUrl(String(reader.result || ""));
      setLogoFileName(file.name);
      markEdited();
      setError("");
    };
    reader.onerror = () => setError(message("تعذر قراءة ملف الشعار", "Could not read the logo file"));
    reader.readAsDataURL(file);
  };

  if (!canManageSettings) {
    return (
      <div className="settings-layout">
        <OfficialHolidaysSettings refreshToken={refreshToken} />
      </div>
    );
  }

  return (
    <div className="settings-layout">
      <div aria-live="polite">
        {error && <div className="error" role="alert">{renderSettingsMessage(error, isEn)}</div>}
        {saved && <div className="success"><Check size={16} />{label("تم حفظ هوية المصنع", "Factory identity saved")}</div>}
      </div>
      <section className="panel settings-section">
        <div className="panel-head">
          <div>
            <div className="eyebrow">{label("هوية المصنع", "Factory identity")}</div>
            <h3>{label("بيانات المصنع والتواصل", "Factory details & contact")}</h3>
          </div>
          <Building2 size={21} color="var(--orange)" />
        </div>
        {loading && !initialized.current && <p role="status">{label("جارٍ تحميل بيانات الهوية…", "Loading factory identity…")}</p>}
        {error && !initialized.current && <button type="button" className="btn" onClick={() => void load()}><RotateCw size={15} /> {label("إعادة المحاولة", "Retry")}</button>}
        {error && initialized.current && <button type="button" className="btn" disabled={saving || loading}
          onClick={() => formRef.current?.requestSubmit()}><RotateCw size={15} /> {label("إعادة محاولة الحفظ", "Retry save")}</button>}
        <form ref={formRef} className="form-grid" onSubmit={saveCompanyAndOperations} aria-busy={loading || saving}>
          <div className="field">
            <label htmlFor="profile-name-ar">{label("اسم المصنع بالعربية", "Factory name in Arabic")}</label>
            <input id="profile-name-ar" disabled={formDisabled} value={profile.name_ar ?? ""} onChange={(e) => { markEdited(); setProfile({ ...profile, name_ar: e.target.value }); }} />
          </div>
          <div className="field">
            <label htmlFor="profile-name">{label("اسم المصنع بالإنجليزية", "Factory name in English")}</label>
            <input id="profile-name" required disabled={formDisabled} value={profile.name ?? ""} onChange={(e) => { markEdited(); setProfile({ ...profile, name: e.target.value }); }} />
          </div>
          <div className="field">
            <label htmlFor="profile-tax">{label("الرقم الضريبي", "Tax number")}</label>
            <input id="profile-tax" disabled={formDisabled} value={profile.tax_number ?? ""} onChange={(e) => { markEdited(); setProfile({ ...profile, tax_number: e.target.value }); }} />
          </div>
          <div className="field">
            <label htmlFor="profile-phone">{label("الهاتف", "Phone")}</label>
            <input id="profile-phone" type="tel" disabled={formDisabled} value={profile.phone ?? ""} onChange={(e) => { markEdited(); setProfile({ ...profile, phone: e.target.value }); }} />
          </div>
          <div className="field">
            <label htmlFor="profile-email">{label("البريد الإلكتروني", "Email")}</label>
            <input id="profile-email" type="email" disabled={formDisabled} value={profile.email ?? ""} onChange={(e) => { markEdited(); setProfile({ ...profile, email: e.target.value }); }} />
          </div>
          <div className="field wide">
            <label htmlFor="profile-address">{label("العنوان", "Address")}</label>
            <textarea id="profile-address" disabled={formDisabled} value={profile.address ?? ""} onChange={(e) => { markEdited(); setProfile({ ...profile, address: e.target.value }); }} />
          </div>
          <div className="field wide">
            <label htmlFor="profile-logo-file">{label("شعار المصنع", "Factory logo")}</label>
            <input id="profile-logo-file" disabled={formDisabled} type="file" accept="image/*" onChange={onLogoFileChange} />
            {logoFileName && <small className="cell-sub">{label("الملف الحالي:", "Current file:")} {logoFileName}</small>}
            {logoDataUrl && <img src={logoDataUrl} alt={label("شعار المصنع", "Factory logo")} style={{ marginTop: 8, maxHeight: 72, borderRadius: 8, border: "1px solid var(--line)" }} />}
          </div>
          <div className="field">
            <label htmlFor="default-language">{label("لغة المصنع الافتراضية", "Default factory language")}</label>
            <select id="default-language" disabled={formDisabled} value={profile.default_language ?? "ar"} onChange={(e) => { markEdited(); setProfile({ ...profile, default_language: e.target.value }); }}>
              {languageOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </div>
          <div className="wide">
            <button className="btn btn-primary" disabled={formDisabled}>{saving ? label("جارٍ الحفظ…", "Saving…") : label("حفظ الهوية", "Save identity")}</button>
          </div>
        </form>
      </section>
      <FactoryAttendanceSettings refreshToken={refreshToken} />
      <OfficialHolidaysSettings refreshToken={refreshToken} />
    </div>
  );
}
