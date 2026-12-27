import { ArrowLeft, ArrowRight, Box, Download, Languages, MessageCircle, Package, Ruler, RotateCcw, Stamp } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { BrandingSnapshot } from "../../lib/branding";
import { BAG_LABELS, BAG_TYPES, RESINS, RESIN_LABELS, contentsFit, defaultConfig, defaultDesign, fitContents, geometryProblems,
  hasHandleCut, limitProblems, maxContent, presetFor, ruleRange, shapeRanges, type BagType, type ContentField, type Contents, type Design, type Resin, type StudioConfig } from "../../../../shared/studio";
import BagScene, { PRESETS, type Snapshot } from "./BagScene";
import PrintEditor from "./PrintEditor";
import { Measure, fitDesign } from "./controls";
import { isEnglish, num, pick, tx } from "./util";
import "./studio.css";
import "./design.css";

type Boot = { config: StudioConfig; colors: { name: string; name_ar: string | null; color_hex: string }[]; phone: string };
const KINDS: [Contents["kind"], string, string][] = [["none", "فارغ", "Empty"], ["box", "صندوق", "Box"], ["sandwich", "ساندويتش", "Sandwich"],
  ["cylinder", "علبة", "Can"], ["trash", "نفايات", "Waste"]];
const QUANTITIES = [500, 1000, 5000, 10000, 25000, 50000, 100000, 500000, 1000000];

/** wa.me needs the international form; local Saudi numbers are converted. */
const waNumber = (phone: string) => phone.replace(/\D/g, "").replace(/^00/, "").replace(/^0?(5\d{8})$/, "966$1");

export default function PublicDesignPage({ branding, onLanguage }: { branding: BrandingSnapshot; onLanguage: (language: "ar" | "en") => void }) {
  const [boot, setBoot] = useState<Boot>({ config: defaultConfig(), colors: [], phone: "" });
  const [design, setDesign] = useState<Design>(defaultDesign);
  const [step, setStep] = useState(0);
  const [resetKey, setResetKey] = useState(0);
  const [note, setNote] = useState("");
  // Kept apart from `note`, which every edit clears, so a failed load stays visible.
  const [loadError, setLoadError] = useState("");
  const capture = useRef<Snapshot | null>(null);
  const onReady = useCallback((fn: Snapshot) => { capture.current = fn; }, []);
  useEffect(() => {
    fetch("/api/public-studio").then(r => (r.ok ? r.json() : Promise.reject())).then(setBoot)
      .catch(() => setLoadError(tx("تعذر تحميل ألوان المصنع وبيانات التواصل", "Factory colours and contact could not be loaded")));
  }, []);

  const set = (change: Partial<Design>) => {
    const next = fitDesign(design, change);
    setDesign(next.design);
    setNote(next.shrunk ? tx("عُدّل المحتوى ليناسب سعة الكيس", "Contents adjusted to the bag's space") : "");
  };
  const setContents = (change: Partial<Contents>) => set({ contents: { ...design.contents, ...change } });
  // Shared with the staff studio, so sliders never reach a shape geometryProblems() rejects.
  const ranges = shapeRanges(design, boot.config);
  const bound = (key: "width" | "length" | "thickness", min: number, max: number) => ruleRange(design, boot.config, key, min, max);
  const limits = boot.config.rules.length ? limitProblems(design, boot.config) : [];
  const geometry = geometryProblems(design), fit = fitContents(design);
  const company = tx(branding.companyNameAr, branding.companyNameEn);
  const colorName = () => {
    const found = boot.colors.find(c => c.color_hex === design.color);
    return found ? tx(found.name_ar || found.name, found.name || found.name_ar || "") :
      design.color === "#f4f4f0" ? tx("أبيض", "White") : design.color === "#23262b" ? tx("أسود", "Black") : `${tx("لون مخصص", "Custom")} ${design.color}`;
  };
  const faces = [design.front.length ? tx("أمامي", "front") : "", design.back.length ? tx("خلفي", "back") : ""].filter(Boolean).join(" + ");
  const summary: [string, string][] = [
    [tx("النوع", "Type"), pick(BAG_LABELS[design.type])],
    [tx("الخامة", "Material"), pick(RESIN_LABELS[design.resin])],
    [tx("العرض × الطول", "Width × length"), `${design.width} × ${design.length} ${tx("سم", "cm")}`],
    [tx("الثنية لكل جانب", "Gusset each side"), `${design.gussetRight} ${tx("سم", "cm")}`],
    [tx("السماكة", "Thickness"), `${design.thickness} µm`],
    [tx("اللون", "Colour"), colorName()],
    [tx("الطباعة", "Print"), faces || tx("بدون", "None")],
    [tx("الكمية", "Quantity"), num(design.quantity, 0)],
  ];
  const message = [tx(`السلام عليكم، صممت كيساً في ${company} وأرغب بعرض سعر:`, `Hello, I designed a bag at ${company} and would like a quote:`),
    ...summary.map(([label, value]) => `• ${label}: ${value}`), tx("(سأرفق صورة التصميم)", "(I will attach the design image)")].join("\n");
  const download = () => {
    const url = capture.current?.(false);
    if (!url) return;
    const link = document.createElement("a");
    link.href = url;
    link.download = "my-bag.jpg";
    link.click();
  };

  const steps = [
    { icon: Package, label: tx("النوع", "Type") }, { icon: Ruler, label: tx("المقاس", "Size") },
    { icon: Stamp, label: tx("الطباعة", "Print") }, { icon: Box, label: tx("المحتوى", "Contents") },
    { icon: MessageCircle, label: tx("الإرسال", "Send") },
  ];
  const english = isEnglish();
  const Next = english ? ArrowRight : ArrowLeft, Back = english ? ArrowLeft : ArrowRight;
  const wa = waNumber(boot.phone);
  const content = (label: string, field: ContentField) => <Measure label={label} value={design.contents[field]} min={1}
    max={maxContent(design, field)} step={field === "count" ? 1 : 0.5} onChange={v => setContents({ [field]: v })} />;
  const chips = <T extends string>(label: string, value: T, options: [T, string][], change: (v: T) => void) =>
    <div className="dz-chips" role="group" aria-label={label}>{options.map(([key, text]) =>
      <button key={key} type="button" aria-pressed={value === key} onClick={() => change(key)}>{text}</button>)}</div>;

  return <div className="dz studio">
    <header className="dz-head">
      {branding.logoSrc && <img src={branding.logoSrc} alt="" />}
      <div><strong>{company}</strong><h1>{tx("صمّم كيسك", "Design your bag")}</h1></div>
      <button type="button" className="dz-lang" onClick={() => onLanguage(english ? "ar" : "en")}><Languages size={16} />{english ? "العربية" : "English"}</button>
    </header>

    <main className="dz-main">
      <section className="dz-view" aria-label={tx("المعاينة", "Preview")}>
        {geometry.length ? <div className="studio-stage studio-invalid">{geometry.map(p => <p key={p[1]}>{pick(p)}</p>)}</div>
          : <BagScene design={design} config={boot.config} lighting={PRESETS.commercial.lighting} background="#e7e2d6" resetKey={resetKey} onReady={onReady} />}
        <div className="dz-tools">
          <button type="button" title={tx("إعادة ضبط المنظر", "Reset view")} aria-label={tx("إعادة ضبط المنظر", "Reset view")} onClick={() => setResetKey(k => k + 1)}><RotateCcw size={18} /></button>
          <button type="button" title={tx("تنزيل الصورة", "Download image")} aria-label={tx("تنزيل الصورة", "Download image")} onClick={download} disabled={geometry.length > 0}><Download size={18} /></button>
        </div>
        <small>{tx("اسحب لتدوير الكيس · معاينة تقريبية", "Drag to rotate · approximate preview")}</small>
      </section>

      <section className="dz-panel">
        <nav className="dz-steps">{steps.map(({ icon: Icon, label }, index) =>
          <button key={index} type="button" aria-current={step === index ? "step" : undefined} onClick={() => setStep(index)}><Icon size={18} /><span>{label}</span></button>)}</nav>
        {loadError && <p className="studio-warn" role="alert">{loadError}</p>}
        {note && <p className="studio-warn" role="status">{note}</p>}

        {step === 0 && <>
          <div className="dz-types">{BAG_TYPES.map(type => <button key={type} type="button" aria-pressed={design.type === type}
            onClick={() => set(presetFor(type as BagType))}>{pick(BAG_LABELS[type])}</button>)}</div>
          {chips<Resin>(tx("الخامة", "Material"), design.resin, RESINS.map(r => [r, pick(RESIN_LABELS[r])]), resin => set({ resin }))}
        </>}

        {step === 1 && <div className="studio-grid">
          <Measure label={tx("العرض سم", "Width cm")} value={design.width} {...bound("width", 8, 120)} onChange={width => set({ width })} />
          <Measure label={tx("الطول سم", "Length cm")} value={design.length} {...bound("length", 10, 150)} onChange={length => set({ length })} />
          <Measure label={tx("الثنية الجانبية سم", "Side gusset cm")} value={design.gussetRight} {...ranges.gusset}
            onChange={gusset => set({ gussetRight: gusset, gussetLeft: gusset })} />
          <Measure label={tx("السماكة µm", "Thickness µm")} value={design.thickness} {...bound("thickness", 8, 120)} step={1} onChange={thickness => set({ thickness })} />
          {hasHandleCut(design.type) && <Measure label={tx("عرض الفتحة سم", "Opening width cm")} value={design.cutWidth} {...ranges.cutWidth} onChange={cutWidth => set({ cutWidth })} />}
          {hasHandleCut(design.type) && <Measure label={tx("عمق الفتحة سم", "Opening depth cm")} value={design.cutDepth} {...ranges.cutDepth} onChange={cutDepth => set({ cutDepth })} />}
          <div className="dz-swatches" role="group" aria-label={tx("لون الكيس", "Bag colour")}>
            {boot.colors.filter(c => /^#[0-9a-fA-F]{6}$/.test(c.color_hex)).map(c => {
              const label = tx(c.name_ar || c.name, c.name || c.name_ar || "");
              return <button key={c.name + c.color_hex} type="button" title={label} aria-label={label} aria-pressed={design.color === c.color_hex}
                style={{ background: c.color_hex }} onClick={() => set({ color: c.color_hex })} />;
            })}
            {boot.config.customColors && <input type="color" title={tx("لون مخصص", "Custom colour")} aria-label={tx("لون مخصص", "Custom colour")} value={design.color} onChange={e => set({ color: e.target.value })} />}
          </div>
        </div>}

        {step === 2 && <PrintEditor design={design} onChange={faces => set(faces)} />}

        {step === 3 && <>
          {chips<Contents["kind"]>(tx("المحتوى", "Contents"), design.contents.kind, KINDS.map(([key, ar, en]) => [key, tx(ar, en)]), kind => setContents({ kind }))}
          {design.contents.kind !== "none" && <div className="studio-grid">
            {content(design.contents.kind === "cylinder" ? tx("القطر سم", "Diameter cm") : tx("العرض سم", "Width cm"), "width")}
            {design.contents.kind !== "cylinder" && content(tx("العمق سم", "Depth cm"), "depth")}
            {content(tx("الارتفاع سم", "Height cm"), "height")}
            {content(tx("العدد", "Count"), "count")}
            <label><span>{tx("اللون", "Colour")}</span><input type="color" value={design.contents.color} onChange={e => setContents({ color: e.target.value })} /></label>
          </div>}
          {fit.status !== "none" && <p className={contentsFit(design) ? "studio-ok" : "studio-warn"}>{pick(fit.reason)}</p>}
        </>}

        {step === 4 && <>
          <label className="dz-quantity"><span>{tx("الكمية (كيس)", "Quantity (bags)")}</span>
            <select value={design.quantity} onChange={e => set({ quantity: Number(e.target.value) })}>{QUANTITIES.map(q => <option key={q} value={q}>{num(q, 0)}</option>)}</select></label>
          <dl className="dz-summary">{summary.map(([label, value]) => <div key={label}><dt>{label}</dt><dd dir="auto">{value}</dd></div>)}</dl>
          {geometry.length > 0 && <div className="studio-warn" role="alert">
            <p>{tx("صحّح المقاس قبل الإرسال:", "Fix the size before sending:")}</p>{geometry.map(p => <p key={p[1]}>• {pick(p)}</p>)}</div>}
          {limits.length > 0 && <div className="studio-warn" role="status">
            <p>{tx("قد يحتاج التصميم مراجعة من المصنع:", "The factory may need to review this design:")}</p>{limits.map(p => <p key={p[1]}>• {pick(p)}</p>)}</div>}
          <p className="dz-hint">{tx("نزّل الصورة ثم أرفقها في محادثة واتساب", "Download the image, then attach it in the WhatsApp chat")}</p>
          <button type="button" className="dz-secondary" onClick={download} disabled={geometry.length > 0}><Download size={18} />{tx("تنزيل صورة التصميم", "Download design image")}</button>
          {!wa && <p className="studio-warn">{tx("رقم تواصل المصنع غير متاح حالياً، حاول لاحقاً", "The factory contact number is not available right now; please try later")}</p>}
          {wa && geometry.length === 0 && <a className="dz-whatsapp" target="_blank" rel="noopener noreferrer"
            href={`https://wa.me/${wa}?text=${encodeURIComponent(message)}`}><MessageCircle size={20} />{tx("إرسال للمصنع عبر واتساب", "Send to the factory on WhatsApp")}</a>}
        </>}

        <footer className="dz-nav">
          <button type="button" onClick={() => setStep(step - 1)} disabled={step === 0}><Back size={16} />{tx("السابق", "Back")}</button>
          {step < steps.length - 1 && <button type="button" className="dz-next" onClick={() => setStep(step + 1)}>{tx("التالي", "Next")}<Next size={16} /></button>}
        </footer>
      </section>
    </main>
  </div>;
}
