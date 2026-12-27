import { BadgeCheck, Download, FilePlus2, FileText, RotateCcw, Save, Send } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { BAG_LABELS, BAG_TYPES, RESINS, RESIN_LABELS, STUDIO_MANAGE, STUDIO_QUOTES, containContents, contentsFit, defaultDesign, fitContents, geometryProblems,
  hasHandleCut, limitProblems, maxContent, presetFor, weigh, type BagType, type ContentField, type Contents, type Design, type Feature, type Resin, type StudioConfig } from "../../../../shared/studio";
import BagScene, { PRESETS, type Lighting, type Snapshot } from "./BagScene";
import PrintEditor from "./PrintEditor";
import { printProof } from "./proof";
import StudioLists from "./StudioLists";
import StudioSettings from "./StudioSettings";
import { flatDiagram, num, pick, studioApi, tx } from "./util";
import "./studio.css";

type Boot = { version: number; config: StudioConfig; disabled: Feature[]; colors: any[]; customers: any[] };
type Saved = { id: number; version: number; approval: string | null; fingerprint: string; snapshot: string | null; grams: number };
type Tab = "design" | "projects" | "quotes" | "settings";

const fingerprintOf = (name: string, customer: string, design: Design) => JSON.stringify([name, customer, design]);
const KINDS: Record<Contents["kind"], [string, string]> = {
  none: ["بدون محتويات", "No contents"], box: ["صندوق مستطيل", "Box"], sandwich: ["عبوة ساندويتش", "Sandwich pack"],
  cylinder: ["علبة أسطوانية", "Cylinder can"], trash: ["نفايات تقريبية", "Approximate waste"],
};

export default function StudioPage({ user }: { user: { permissions?: string[] } }) {
  const can = (list: string[]) => list.some(p => user.permissions?.includes(p));
  const [tab, setTab] = useState<Tab>("design");
  const [boot, setBoot] = useState<Boot | null>(null);
  const [design, setDesign] = useState<Design>(defaultDesign);
  const [name, setName] = useState("");
  const [customer, setCustomer] = useState("");
  const [saved, setSaved] = useState<Saved | null>(null);
  const [panel, setPanel] = useState<"shape" | "print" | "contents" | "light">("shape");
  const [preset, setPreset] = useState("neutral");
  const [lighting, setLighting] = useState<Lighting>(PRESETS.neutral.lighting);
  const [background, setBackground] = useState(PRESETS.neutral.background);
  const [resetKey, setResetKey] = useState(0);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const capture = useRef<Snapshot | null>(null);
  const onReady = useCallback((fn: Snapshot) => { capture.current = fn; }, []);
  const clean = useRef(fingerprintOf("", "", defaultDesign()));

  const loadBoot = useCallback(() => { studioApi<Boot>("/bootstrap").then(setBoot).catch(e => setError(e.message)); }, []);
  useEffect(loadBoot, [loadBoot]);
  const dirty = fingerprintOf(name, customer, design) !== (saved?.fingerprint ?? clean.current);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  if (!boot) return <div>{error ? <div className="error" role="alert">{error}</div> : <div className="skeleton" />}</div>;
  const { config } = boot;
  const set = (change: Partial<Design>) => {
    const next = { ...design, ...change };
    // Keep dependent measures inside the new bag size, matching the slider ends.
    const half = Math.floor(next.width) / 2;
    next.gussetLeft = Math.min(next.gussetLeft, half);
    next.gussetRight = Math.min(next.gussetRight, half);
    next.cutWidth = Math.min(next.cutWidth, Math.floor((next.width - (next.type === "diecut" ? 6 : 5)) * 2) / 2);
    next.cutDepth = Math.min(next.cutDepth, Math.floor(next.length * 0.9) / 2);
    const contents = containContents(next);
    const shrunk = JSON.stringify(contents) !== JSON.stringify(next.contents);
    setDesign({ ...next, contents });
    setMessage(shrunk ? tx("عُدّل المحتوى ليناسب سعة الكيس", "Contents adjusted to the bag's space") : "");
  };
  const setContents = (change: Partial<Contents>) => set({ contents: { ...design.contents, ...change } });
  const enabled = (feature: Feature) => !boot.disabled.includes(feature);
  const geometry = geometryProblems(design), limits = limitProblems(design, config);
  const weight = weigh(design, config), fit = fitContents(design);
  const approvable = saved && !dirty && !geometry.length && !limits.length;
  const customerName = (row: any) => tx(row.name_ar || row.name, row.name || row.name_ar) || row.id;

  const run = async (work: () => Promise<string | void>) => {
    setBusy(true); setError(""); setMessage("");
    try { setMessage((await work()) || ""); } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };
  const save = () => run(async () => {
    if (!name.trim()) throw new Error(tx("أدخل اسم المشروع", "Enter a project name"));
    const snapshot = capture.current?.(false) ?? null;
    const body = { name: name.trim(), customer_id: customer || null, design, snapshot };
    if (JSON.stringify(body).length > 15_000_000) throw new Error(tx("صور الطباعة كبيرة جداً؛ قلّل عددها", "Artwork is too large; use fewer images"));
    const result = saved ? await studioApi(`/projects/${saved.id}`, "PUT", body) : await studioApi("/projects", "POST", body);
    setSaved({ ...result, approval: null, fingerprint: fingerprintOf(name, customer, design), snapshot, grams: weight.grams });
    return tx(`حُفظ الإصدار ${result.version}`, `Saved version ${result.version}`);
  });
  const open = (id: number, version?: number) => {
    if (dirty && !window.confirm(tx("توجد تغييرات غير محفوظة. متابعة؟", "Discard unsaved changes?"))) return;
    void run(async () => {
      const data = await studioApi(`/projects/${id}${version ? `?version=${version}` : ""}`);
      const next = data.version.design as Design, owner = data.project.customer_id ?? "";
      setDesign(next); setName(data.project.name); setCustomer(owner); setTab("design"); setResetKey(k => k + 1);
      setSaved({ id, version: data.version.version, fingerprint: fingerprintOf(data.project.name, owner, next), snapshot: data.version.snapshot, grams: data.version.weight_grams,
        approval: data.version.approved_at ? `${data.version.approver_ar || data.version.approver || ""} ${data.version.approved_at.slice(0, 10)}` : null });
    });
  };
  const fresh = () => {
    if (dirty && !window.confirm(tx("توجد تغييرات غير محفوظة. متابعة؟", "Discard unsaved changes?"))) return;
    const next = defaultDesign();
    clean.current = fingerprintOf("", "", next);
    setDesign(next); setName(""); setCustomer(""); setSaved(null); setMessage(""); setError("");
  };
  const act = (action: "approve" | "quote") => {
    const notes = action === "quote" ? window.prompt(tx("ملاحظات للمبيعات (اختياري)", "Notes for sales (optional)"), "") : "";
    if (notes === null || (action === "approve" && !window.confirm(tx("اعتماد هذا الإصدار؟ لا يتغير بعد اعتماده.", "Approve this version? It cannot change afterwards.")))) return;
    void run(async () => {
      await studioApi(`/projects/${saved!.id}/versions/${saved!.version}/${action}`, "POST", action === "quote" ? { notes } : {});
      if (action === "approve") setSaved({ ...saved!, approval: tx("معتمد", "Approved") });
      return action === "approve" ? tx("تم الاعتماد", "Approved") : tx("أُرسل طلب عرض السعر، دون إنشاء أمر إنتاج", "Quote requested; no production order was created");
    });
  };
  const download = () => {
    const url = capture.current?.(true);
    if (!url) return;
    const link = document.createElement("a");
    link.href = url;
    link.download = `modern-studio-${saved?.id ?? "design"}.png`;
    link.click();
  };

  /** Bounded slider with fine-step buttons; no typed values. */
  const measure = (label: string, value: number, min: number, max: number, change: (v: number) => void, step = 0.5) => {
    const low = Math.min(min, value), high = Math.max(max, low);
    const move = (v: number) => change(Math.min(high, Math.max(low, Math.round(v / step) * step)));
    return <div className="studio-measure">
      <span>{label}<b>{num(value, 1)}</b></span>
      <div>
        <button type="button" aria-label={`${label} -`} onClick={() => move(value - step)} disabled={value <= low}>−</button>
        <input type="range" aria-label={label} min={low} max={high} step={step} value={value} onChange={e => move(Number(e.target.value))} />
        <button type="button" aria-label={`${label} +`} onClick={() => move(value + step)} disabled={value >= high}>+</button>
      </div>
    </div>;
  };
  /** Factory limits set the slider ends when configured. */
  const rule = config.rules.find(r => r.type === design.type && r.resin === design.resin && r.enabled);
  const bound = (key: "width" | "length" | "thickness" | "gusset", min: number, max: number): [number, number] =>
    [rule?.[key].min ?? min, rule?.[key].max ?? max];
  const content = (label: string, field: ContentField) => measure(label, design.contents[field], 1, maxContent(design, field),
    v => setContents({ [field]: v }), field === "count" ? 1 : 0.5);
  const quantities = [...new Set([design.quantity, 100, 500, 1000, 5000, 10000, 25000, 50000, 100000, 500000, 1000000])].sort((a, b) => a - b);
  const slider = (label: string, value: number, min: number, max: number, step: number, change: (v: number) => void) =>
    <label><span>{label}</span><input type="range" min={min} max={max} step={step} value={value} onChange={e => change(Number(e.target.value))} /></label>;
  const button = (label: string, Icon: typeof Save, action: () => void, disabled = false, primary = false) =>
    <button type="button" className={`btn ${primary ? "btn-primary" : "btn-muted"}`} title={label} aria-label={label} onClick={action} disabled={disabled || busy}><Icon size={16} /></button>;

  const tabs: [Tab, string][] = [["design", tx("التصميم", "Design")], ["projects", tx("المشاريع", "Projects")], ["quotes", tx("طلبات الأسعار", "Quotes")],
    ...(can(STUDIO_MANAGE) ? [["settings", tx("الإعدادات", "Settings")] as [Tab, string]] : [])];

  return <div className="studio">
    <header className="studio-head">
      <nav>{tabs.map(([key, label]) => <button key={key} type="button" className={`btn ${tab === key ? "btn-primary" : "btn-muted"}`} aria-pressed={tab === key} onClick={() => setTab(key)}>{label}</button>)}</nav>
    </header>
    {error && <div className="error" role="alert">{error}</div>}
    {message && <div className="studio-ok" role="status">{message}</div>}
    {(tab === "projects" || tab === "quotes") && <StudioLists kind={tab} canHandle={can(STUDIO_QUOTES)} onOpen={open} />}
    {tab === "settings" && <StudioSettings onSaved={loadBoot} />}
    {/* The design view stays mounted so the 3D scene and editor history survive tab changes. */}
    <div hidden={tab !== "design"}>
      <div className="studio-bar panel">
        <input aria-label={tx("اسم المشروع", "Project name")} placeholder={tx("اسم المشروع", "Project name")} maxLength={120} value={name} onChange={e => setName(e.target.value)} />
        <select aria-label={tx("العميل", "Customer")} value={customer} onChange={e => setCustomer(e.target.value)}>
          <option value="">{tx("بدون عميل", "No customer")}</option>
          {boot.customers.map(c => <option key={c.id} value={c.id}>{customerName(c)}</option>)}
        </select>
        {button(tx("تصميم جديد", "New design"), FilePlus2, fresh)}
        {button(tx("حفظ إصدار", "Save version"), Save, () => void save(), !dirty, true)}
        {button(tx("بروفة PDF للإصدار المحفوظ", "PDF proof of the saved version"), FileText, () => void run(async () => {
          await printProof({ design, config, name, customer: customer ? customerName(boot.customers.find(c => c.id === customer) ?? { id: customer }) : "",
            project: saved!.id, version: saved!.version, snapshot: saved!.snapshot, grams: saved!.grams, approval: saved!.approval ?? tx("غير معتمد", "Not approved") });
        }), !saved || dirty)}
        {button(tx("اعتماد الإصدار", "Approve version"), BadgeCheck, () => act("approve"), !approvable || Boolean(saved?.approval))}
        {enabled("quote") && button(tx("طلب عرض سعر", "Request a quote"), Send, () => act("quote"), !approvable)}
        {saved && <span className="notify-tag">#{saved.id} · {tx("إصدار", "v")} {saved.version}{saved.approval ? " ✓" : ""}{dirty ? " *" : ""}</span>}
      </div>
      <div className="studio-layout">
        <section className="panel studio-controls">
          <nav className="studio-bar">{([["shape", "الكيس", "Bag"], ["print", "الطباعة", "Print"], ["contents", "المحتويات", "Contents"], ["light", "الإضاءة", "Light"]] as const)
            .filter(([key]) => key === "shape" || key === "light" || enabled(key)).map(([key, ar, en]) =>
              <button key={key} type="button" className={`btn ${panel === key ? "btn-primary" : "btn-muted"}`} aria-pressed={panel === key} onClick={() => setPanel(key)}>{tx(ar, en)}</button>)}</nav>
          {panel === "shape" && <div className="studio-grid">
            <label><span>{tx("النوع", "Type")}</span><select value={design.type} onChange={e => set(presetFor(e.target.value as BagType))}>{BAG_TYPES.map(t => <option key={t} value={t}>{pick(BAG_LABELS[t])}</option>)}</select></label>
            <label><span>{tx("الخامة وأصلها", "Material")}</span><select value={design.resin} onChange={e => set({ resin: e.target.value as Resin })}>{RESINS.map(r => <option key={r} value={r}>{pick(RESIN_LABELS[r])}</option>)}</select></label>
            {measure(tx("العرض سم", "Width cm"), design.width, ...bound("width", 10, 150), width => set({ width }))}
            {measure(tx("الطول سم", "Length cm"), design.length, ...bound("length", 15, 200), length => set({ length }))}
            {measure(tx("سماكة الطبقة µm", "Layer µm"), design.thickness, ...bound("thickness", 5, 150), thickness => set({ thickness }), 1)}
            {measure(tx("الثنية الجانبية سم (لكل جانب)", "Side gusset cm (each)"), design.gussetRight, ...bound("gusset", 0, Math.min(40, Math.floor(design.width) / 2)),
              gusset => set({ gussetRight: gusset, gussetLeft: gusset }))}
            {hasHandleCut(design.type) && measure(tx("عرض الفتحة سم", "Opening width cm"), design.cutWidth, design.type === "diecut" ? 5 : 3,
              Math.floor((design.width - (design.type === "diecut" ? 6 : 5)) * 2) / 2, cutWidth => set({ cutWidth }))}
            {hasHandleCut(design.type) && measure(tx("عمق الفتحة سم", "Opening depth cm"), design.cutDepth, design.type === "diecut" ? 2 : 3,
              Math.floor(design.length * 0.9) / 2, cutDepth => set({ cutDepth }))}
            {design.type === "diecut" && measure(tx("بعد الفتحة عن الأعلى سم", "Hole from top cm"), design.cutTop, 2, Math.floor(design.length / 2), cutTop => set({ cutTop }))}
            <label><span>{tx("لون الخامة", "Film colour")}</span><select value={boot.colors.some(c => c.color_hex === design.color) ? design.color : ""} onChange={e => e.target.value && set({ color: e.target.value })}>
              <option value="">{tx("لون آخر", "Other")}</option>
              {boot.colors.filter(c => /^#[0-9a-fA-F]{6}$/.test(c.color_hex)).map(c => <option key={c.id} value={c.color_hex}>{tx(c.name_ar || c.name, c.name || c.name_ar)}</option>)}
            </select></label>
            {config.customColors && <label><span>{tx("لون مخصص", "Custom colour")}</span><input type="color" value={design.color} onChange={e => set({ color: e.target.value })} /></label>}
            {slider(tx("عتامة", "Opacity"), design.opacity, 0.2, 3, 0.05, opacity => set({ opacity }))}
            {slider(tx("اللمعان", "Gloss"), design.gloss, 0, 1, 0.05, gloss => set({ gloss }))}
            {design.resin.startsWith("R_") && <label><span>{tx("شوائب دقيقة", "Specks")}</span><input type="checkbox" checked={design.speckles} onChange={e => set({ speckles: e.target.checked })} /></label>}
            <label><span>{tx("طبقة بيضاء تأسيسية", "White base")}</span><input type="checkbox" checked={design.whiteBase} onChange={e => set({ whiteBase: e.target.checked })} /></label>
            <label><span>{tx("كمية الطلب (كيس)", "Order quantity (bags)")}</span><select value={design.quantity} onChange={e => set({ quantity: Number(e.target.value) })}>
              {quantities.map(q => <option key={q} value={q}>{num(q, 0)}</option>)}</select></label>
          </div>}
          {panel === "print" && enabled("print") && <PrintEditor design={design} onChange={faces => set(faces)} />}
          {panel === "contents" && enabled("contents") && <div className="studio-grid">
            <label><span>{tx("القالب", "Template")}</span><select value={design.contents.kind} onChange={e => setContents({ kind: e.target.value as Contents["kind"] })}>{Object.entries(KINDS).map(([key, label]) => <option key={key} value={key}>{pick(label)}</option>)}</select></label>
            {design.contents.kind !== "none" && <>
              {content(design.contents.kind === "cylinder" ? tx("القطر سم", "Diameter cm") : tx("العرض سم", "Width cm"), "width")}
              {design.contents.kind !== "cylinder" && content(tx("العمق سم", "Depth cm"), "depth")}
              {content(tx("الارتفاع سم", "Height cm"), "height")}
              {content(tx("العدد", "Count"), "count")}
              <label><span>{tx("اللون", "Colour")}</span><input type="color" value={design.contents.color} onChange={e => setContents({ color: e.target.value })} /></label>
              {design.contents.kind !== "trash" && <label><span>{tx("الاتجاه", "Orientation")}</span><select value={design.contents.lying ? "1" : "0"} onChange={e => setContents({ lying: e.target.value === "1" })}>
                <option value="0">{tx("قائم", "Upright")}</option><option value="1">{tx("مستلقٍ", "Lying")}</option></select></label>}
            </>}
          </div>}
          {panel === "light" && <div className="studio-grid">
            <label><span>{tx("الوضع", "Preset")}</span><select value={preset} onChange={e => { setPreset(e.target.value); setLighting(PRESETS[e.target.value].lighting); setBackground(PRESETS[e.target.value].background); }}>
              {Object.entries(PRESETS).map(([key, p]) => <option key={key} value={key}>{pick(p.label)}</option>)}</select></label>
            <label><span>{tx("الخلفية", "Background")}</span><select value={background} onChange={e => setBackground(e.target.value)}>
              <option value="#ffffff">{tx("أبيض", "White")}</option><option value="#e9ecea">{tx("رمادي فاتح", "Light grey")}</option><option value="#8a8f8d">{tx("رمادي", "Grey")}</option><option value="#111111">{tx("أسود", "Black")}</option></select></label>
            {slider(tx("رئيسية", "Key"), lighting.key, 0, 4, 0.1, key => setLighting({ ...lighting, key }))}
            {slider(tx("جانبية", "Fill"), lighting.fill, 0, 4, 0.1, fill => setLighting({ ...lighting, fill }))}
            {slider(tx("خلفية", "Back"), lighting.back, 0, 4, 0.1, back => setLighting({ ...lighting, back }))}
            {slider(tx("محيطية", "Ambient"), lighting.ambient, 0, 2, 0.05, ambient => setLighting({ ...lighting, ambient }))}
            {slider(tx("الزاوية", "Angle"), lighting.angle, -90, 90, 5, angle => setLighting({ ...lighting, angle }))}
            {slider(tx("حرارة اللون K", "Temperature K"), lighting.kelvin, 2700, 8000, 100, kelvin => setLighting({ ...lighting, kelvin }))}
          </div>}
        </section>
        <section className="studio-view">
          {geometry.length ? <div className="studio-stage studio-invalid">{geometry.map(p => <p key={p[1]}>{pick(p)}</p>)}</div>
            : <BagScene design={design} config={config} lighting={lighting} background={background} resetKey={resetKey} onReady={onReady} />}
          <div className="studio-bar">
            {button(tx("إعادة ضبط المنظر", "Reset view"), RotateCcw, () => setResetKey(k => k + 1))}
            {enabled("export") && button(tx("تصدير PNG بخلفية شفافة", "Export transparent PNG"), Download, download, geometry.length > 0)}
            <small className="cell-sub">{tx("معاينة تقريبية؛ اللون والملمس غير مضمونين.", "Approximate preview; colour and texture are not guaranteed.")}</small>
          </div>
          {limits.length > 0 && <ul className="studio-warn" title={tx("يمنع الاعتماد وطلب السعر", "Blocks approval and quoting")}>{limits.map(p => <li key={p[1]}>⚠ {pick(p)}</li>)}</ul>}
          {fit.status !== "none" && <p className={contentsFit(design) ? "studio-ok" : "studio-warn"}>{pick(fit.reason)}</p>}
          <div className="studio-weight panel">
            <div><small>{tx("وزن الكيس الصافي", "Net bag weight")}</small><b>{num(weight.grams)} {tx("جم", "g")}</b></div>
            <div><small>{tx("عدد/كجم", "Bags/kg")}</small><b>{num(weight.perKg, 1)}</b></div>
            <div><small>{tx("وزن الطلب", "Order weight")}</small><b>{num(weight.orderKg)} {tx("كجم", "kg")}</b></div>
            <div><small>{tx("مع الهدر", "With waste")} {weight.wastePercent}%</small><b>{num(weight.orderKgWithWaste)} {tx("كجم", "kg")}</b></div>
            <small className="cell-sub">{tx("المساحة الصافية", "Net area")} {num(weight.areaCm2, 0)} {tx("سم²", "cm²")} · {design.thickness} µm · {weight.density} g/cm³ · {tx("دون حبر أو إضافات", "no ink or additives")}</small>
          </div>
          <figure className="studio-flat panel"><div dangerouslySetInnerHTML={{ __html: flatDiagram(design) }} />
            <figcaption className="cell-sub">{tx("العرض هو الوجه الظاهر، والثنية عمق الطية للداخل لكل جانب (سم).", "Width is the visible face; a gusset is the inward fold depth per side (cm).")}</figcaption></figure>
        </section>
      </div>
    </div>
  </div>;
}
