import { useEffect, useState } from "react";
import { BAG_LABELS, BAG_TYPES, FEATURES, LIMIT_KEYS, RESINS, RESIN_LABELS, type BagType, type Feature, type Resin, type Rule, type StudioConfig } from "../../../../shared/studio";
import { pick, studioApi, tx } from "./util";

const LIMITS = { width: ["العرض سم", "Width cm"], length: ["الطول سم", "Length cm"], thickness: ["السماكة µm", "Thickness µm"], gusset: ["الثنية سم", "Gusset cm"], handle: ["المقبض / الفتحة سم", "Handle / hole cm"] } as const;
const FEATURE_LABELS: Record<Feature, [string, string]> = { print: ["الطباعة", "Printing"], contents: ["المحتويات", "Contents"], export: ["تصدير الصور", "Export"], quote: ["طلب السعر", "Quote"] };
const emptyRange = () => ({ min: null, max: null });
const emptyRule = (type: BagType, resin: Resin): Rule => ({ type, resin, enabled: false, width: emptyRange(), length: emptyRange(), thickness: emptyRange(), gusset: emptyRange(), handle: emptyRange() });

export default function StudioSettings({ onSaved }: { onSaved: () => void }) {
  const [data, setData] = useState<{ version: number; config: StudioConfig; roles: any[]; history: any[] } | null>(null);
  const [type, setType] = useState<BagType>("tshirt");
  const [resin, setResin] = useState<Resin>("HDPE");
  const [role, setRole] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const load = () => studioApi("/settings").then(setData).catch(e => setMessage(e.message));
  useEffect(() => { void load(); }, []);
  if (!data) return <section className="panel studio-list">{message || <div className="skeleton" />}</section>;
  const { config } = data;
  const update = (change: Partial<StudioConfig>) => { setData({ ...data, config: { ...config, ...change } }); setMessage(""); };
  const rule = config.rules.find(r => r.type === type && r.resin === resin) ?? emptyRule(type, resin);
  const setRule = (next: Rule) => update({ rules: [...config.rules.filter(r => !(r.type === type && r.resin === resin)), next] });
  const material = config.materials[resin];
  const conflict = config.rules.some(r => LIMIT_KEYS.some(k => r[k].min !== null && r[k].max !== null && r[k].min! > r[k].max!));
  const save = async () => {
    setSaving(true);
    try {
      await studioApi("/settings", "PUT", { version: data.version, config });
      await load();
      setMessage(tx("تم الحفظ", "Saved"));
      onSaved();
    } catch (e) { setMessage((e as Error).message); }
    setSaving(false);
  };
  const number = (label: string, value: number | null, change: (v: number | null) => void, step = 0.1) =>
    <label><span>{label}</span><input type="number" min={0} step={step} value={value ?? ""} onChange={e => change(e.target.value === "" ? null : Number(e.target.value))} /></label>;
  const off = config.disabled[role] ?? [];

  return <section className="panel studio-list">
    <div className="studio-bar">
      <select aria-label={tx("نوع الكيس", "Bag type")} value={type} onChange={e => setType(e.target.value as BagType)}>{BAG_TYPES.map(t => <option key={t} value={t}>{pick(BAG_LABELS[t])}</option>)}</select>
      <select aria-label={tx("الخامة", "Material")} value={resin} onChange={e => setResin(e.target.value as Resin)}>{RESINS.map(r => <option key={r} value={r}>{pick(RESIN_LABELS[r])}</option>)}</select>
      <label><input type="checkbox" checked={rule.enabled} onChange={e => setRule({ ...rule, enabled: e.target.checked })} /> {tx("مفعّل للتصنيع", "Enabled for production")}</label>
    </div>
    <h4>{tx("حدود التصنيع", "Manufacturing limits")}</h4>
    <div className="studio-limits">{LIMIT_KEYS.map(key => <fieldset key={key}><legend>{pick(LIMITS[key])}</legend>
      {number(tx("أدنى", "Min"), rule[key].min, min => setRule({ ...rule, [key]: { ...rule[key], min } }))}
      {number(tx("أعلى", "Max"), rule[key].max, max => setRule({ ...rule, [key]: { ...rule[key], max } }))}
    </fieldset>)}</div>
    <h4>{tx("معاملات الخامة (قيم عرض تحتاج معايرة)", "Material factors (display values to calibrate)")}</h4>
    <div className="studio-grid">
      {([["density", "الكثافة g/cm³", "Density g/cm³", 0.001], ["roughness", "الخشونة", "Roughness", 0.01], ["k", "امتصاص الشفاف k", "Clear k", 0.001], ["pigmentK", "امتصاص الملوّن k", "Pigment k", 0.01]] as const)
        .map(([key, ar, en, step]) => <span key={key}>{number(tx(ar, en), material[key], v => update({ materials: { ...config.materials, [resin]: { ...material, [key]: v ?? 0 } } }), step)}</span>)}
    </div>
    <h4>{tx("عام", "General")}</h4>
    <div className="studio-grid">
      {number(tx("الهدر الصناعي %", "Industrial waste %"), config.wastePercent, v => update({ wastePercent: v ?? 0 }))}
      <label><span>{tx("ألوان مخصصة", "Custom colours")}</span><input type="checkbox" checked={config.customColors} onChange={e => update({ customColors: e.target.checked })} /></label>
      <label><span>{tx("ميزات الدور", "Role features")}</span><select value={role} onChange={e => setRole(e.target.value)}>
        <option value="">{tx("اختر دوراً…", "Choose a role…")}</option>
        {data.roles.map(r => <option key={r.id} value={String(r.id)}>{tx(r.name_ar || r.name, r.name || r.name_ar)}</option>)}
      </select></label>
    </div>
    {role && <div className="studio-bar">{FEATURES.map(feature => <label key={feature}><input type="checkbox" checked={!off.includes(feature)}
      onChange={e => update({ disabled: { ...config.disabled, [role]: e.target.checked ? off.filter(x => x !== feature) : [...off, feature] } })} /> {pick(FEATURE_LABELS[feature])}</label>)}</div>}
    <div className="studio-bar">
      <button type="button" className="btn btn-primary" disabled={saving || conflict} onClick={() => void save()}>{tx("حفظ إصدار جديد", "Save new version")}</button>
      {conflict && <span className="studio-warn">{tx("يوجد حد أدنى أكبر من الأعلى", "A minimum exceeds its maximum")}</span>}
      <span role="status">{message}</span>
    </div>
    <h4>{tx("سجل التغييرات", "Change history")}</h4>
    <ul className="studio-history">{data.history.map(h => <li key={h.version}>{tx("إصدار", "Version")} {h.version} · {h.display_name_ar || h.display_name || h.username} · <bdi>{new Date(h.created_at).toLocaleString("en-GB", { timeZone: "Asia/Riyadh" })}</bdi></li>)}</ul>
  </section>;
}
