import { ArrowLeft, ArrowRight, Box, Download, Languages, MessageCircle, Sun, Package, Ruler, RotateCcw, Stamp } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { BrandingSnapshot } from "../../lib/branding";
import { BAG_LABELS, BAG_TYPES, RESINS, RESIN_LABELS, contentsFit, defaultConfig, defaultDesign, fitContents, geometryProblems,
  kindChange, limitProblems, maxContent, presetFor, ruleRange, shapeRanges, type BagType, type ContentField, type Contents, type Design, type Resin, type StudioConfig } from "../../../../shared/studio";
import BagScene, { PRESETS, type Snapshot } from "./BagScene";
import PrintEditor from "./PrintEditor";
import { Measure, fitDesign } from "./controls";
import { isEnglish, num, pick, tx } from "./util";
import "./studio.css";
import "./design.css";

type Boot = { config: StudioConfig; colors: { name: string; name_ar: string | null; color_hex: string }[]; phone: string };
const KINDS: [Contents["kind"], string, string][] = [["none", "فارغ", "Empty"], ["box", "صندوق", "Box"], ["drink", "مشروب", "Drink"],
  ["cylinder", "علبة", "Can"], ["trash", "نفايات", "Waste"]];
const BACKGROUNDS: [string, string, string][] = [["#e7e2d6", "رملي", "Sand"], ["#ffffff", "أبيض", "White"], ["#cfe3ea", "سماوي", "Sky"],
  ["#dce8d5", "أخضر فاتح", "Mint"], ["#8a8f8d", "رمادي", "Grey"], ["#18201d", "داكن", "Dark"]];
/** Simple silhouettes so each bag type is recognisable at a glance. */
const SHAPES: Record<BagType, string> = {
  trash: "M8 8 L14 12 20 8 26 12 32 8 34 44 6 44Z", flat: "M8 6H32V44H8Z",
  tshirt: "M7 4H14V12Q20 22 26 12V4H33V44H7Z", diecut: "M7 6H33V44H7Z M14 12H26A3 3 0 0 1 26 18H14A3 3 0 0 1 14 12Z",
};
/** Phones get a shorter print canvas so the controls stay reachable. */
function useNarrow() {
  const [narrow, setNarrow] = useState(() => window.matchMedia("(max-width: 899px)").matches);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 899px)"), change = () => setNarrow(query.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);
  return narrow;
}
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
  const [brightness, setBrightness] = useState(1);
  const [background, setBackground] = useState(BACKGROUNDS[0][0]);
  const [lightOpen, setLightOpen] = useState(false);
  const narrow = useNarrow();
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => { body.current?.scrollTo(0, 0); }, [step]);
  // Lets the bottom bar respect the phone's home indicator, on this page only.
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]'), before = meta?.content;
    if (meta) meta.content = `${before}, viewport-fit=cover`;
    return () => { if (meta && before) meta.content = before; };
  }, []);
  const base = PRESETS.commercial.lighting;
  const lighting = { ...base, key: base.key * brightness, fill: base.fill * brightness, back: base.back * brightness, ambient: base.ambient * brightness };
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
  /** Copies the design to the factory's email as the WhatsApp chat opens; a failure never blocks the chat. */
  const emailed = useRef("");
  const emailFactory = () => {
    const details = { type: design.type, resin: design.resin, width: design.width, length: design.length, gusset: design.gussetRight,
      thickness: design.thickness, color: design.color, front: design.front.length > 0, back: design.back.length > 0, quantity: design.quantity };
    const signature = JSON.stringify([details, design.front.length, design.back.length]);
    if (emailed.current === signature) return;
    emailed.current = signature;
    fetch("/api/public-studio/notify", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...details, image: capture.current?.(false) ?? null }) })
      .then(r => { if (!r.ok) emailed.current = ""; }).catch(() => { emailed.current = ""; });
  };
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

  const send = wa && geometry.length === 0 ? `https://wa.me/${wa}?text=${encodeURIComponent(message)}` : "";
  const lightLabel = tx("الإضاءة والخلفية", "Light and background");

  return <div className="dz studio">
    <header className="dz-head">
      <a className="dz-brand" href="https://www.mpbf.net" target="_blank" rel="noopener noreferrer" title="www.mpbf.net">
        {branding.logoSrc && <img src={branding.logoSrc} alt="www.mpbf.net" />}
        <span><strong lang="ar" dir="rtl">{branding.companyNameAr}</strong><small lang="en" dir="ltr">{branding.companyNameEn}</small></span>
      </a>
      <button type="button" className="dz-lang" aria-label={tx("Switch to English", "التبديل إلى العربية")} onClick={() => onLanguage(english ? "ar" : "en")}><Languages size={18} />{english ? "ع" : "EN"}</button>
    </header>

    <main className="dz-main">
      <section className="dz-view" aria-label={tx("المعاينة", "Preview")}>
        {geometry.length ? <div className="studio-stage studio-invalid">{geometry.map(p => <p key={p[1]}>{pick(p)}</p>)}</div>
          : <BagScene design={design} config={boot.config} lighting={lighting} background={background} resetKey={resetKey} onReady={onReady} />}
        <div className="dz-tools">
          <button type="button" title={lightLabel} aria-label={lightLabel} aria-expanded={lightOpen} onClick={() => setLightOpen(!lightOpen)}><Sun size={20} /></button>
          <button type="button" title={tx("إعادة ضبط المنظر", "Reset view")} aria-label={tx("إعادة ضبط المنظر", "Reset view")} onClick={() => setResetKey(k => k + 1)}><RotateCcw size={20} /></button>
          <button type="button" title={tx("تنزيل الصورة", "Download image")} aria-label={tx("تنزيل الصورة", "Download image")} onClick={download} disabled={geometry.length > 0}><Download size={20} /></button>
        </div>
        {lightOpen && <div className="dz-light">
          <label><Sun size={16} /><span>{tx("الإضاءة", "Light")}</span>
            <input type="range" min={0.3} max={1.8} step={0.1} value={brightness} onChange={e => setBrightness(Number(e.target.value))} /></label>
          <div className="dz-swatches" role="group" aria-label={tx("الخلفية", "Background")}>
            {BACKGROUNDS.map(([color, ar, en]) => <button key={color} type="button" title={tx(ar, en)} aria-label={tx(ar, en)} aria-pressed={background === color} style={{ background: color }} onClick={() => setBackground(color)} />)}
            <input type="color" title={tx("خلفية مخصصة", "Custom background")} aria-label={tx("خلفية مخصصة", "Custom background")} value={background} onChange={e => setBackground(e.target.value)} />
          </div>
        </div>}
      </section>

      <section className="dz-panel">
        <h1>{tx("صمّم كيسك", "Design your bag")}</h1>
        <nav className="dz-steps">{steps.map(({ icon: Icon, label }, index) =>
          <button key={index} type="button" aria-current={step === index ? "step" : undefined} onClick={() => setStep(index)}><Icon size={20} /><span>{label}</span></button>)}</nav>
        <div className="dz-body" ref={body}>
        {loadError && <p className="studio-warn" role="alert">{loadError}</p>}
        {note && <p className="studio-warn" role="status">{note}</p>}

        {step === 0 && <>
          <div className="dz-types">{BAG_TYPES.map(type => <button key={type} type="button" aria-pressed={design.type === type}
            onClick={() => set(presetFor(type as BagType))}><svg viewBox="0 0 40 48" aria-hidden="true"><path fillRule="evenodd" d={SHAPES[type]} /></svg>{pick(BAG_LABELS[type])}</button>)}</div>
          {chips<Resin>(tx("الخامة", "Material"), design.resin, RESINS.filter(r => !r.startsWith("R_")).map(r => [r, pick(RESIN_LABELS[r])]), resin => set({ resin }))}
        </>}

        {step === 1 && <div className="studio-grid">
          <Measure label={tx("العرض سم", "Width cm")} value={design.width} {...bound("width", 8, 120)} onChange={width => set({ width })} />
          <Measure label={tx("الطول سم", "Length cm")} value={design.length} {...bound("length", 10, 150)} onChange={length => set({ length })} />
          <Measure label={tx("الثنية الجانبية سم", "Side gusset cm")} value={design.gussetRight} {...ranges.gusset}
            onChange={gusset => set({ gussetRight: gusset, gussetLeft: gusset })} />
          <Measure label={tx("السماكة µm", "Thickness µm")} value={design.thickness} {...bound("thickness", 8, 120)} step={1} onChange={thickness => set({ thickness })} />
          <div className="dz-swatches" role="group" aria-label={tx("لون الكيس", "Bag colour")}>
            {boot.colors.filter(c => /^#[0-9a-fA-F]{6}$/.test(c.color_hex)).map(c => {
              const label = tx(c.name_ar || c.name, c.name || c.name_ar || "");
              return <button key={c.name + c.color_hex} type="button" title={label} aria-label={label} aria-pressed={design.color === c.color_hex}
                style={{ background: c.color_hex }} onClick={() => set({ color: c.color_hex })} />;
            })}
            {boot.config.customColors && <input type="color" title={tx("لون مخصص", "Custom colour")} aria-label={tx("لون مخصص", "Custom colour")} value={design.color} onChange={e => set({ color: e.target.value })} />}
          </div>
        </div>}

        {step === 2 && <PrintEditor design={design} maxHeight={narrow ? 260 : 460} onChange={faces => set(faces)} />}

        {step === 3 && <>
          {chips<Contents["kind"]>(tx("المحتوى", "Contents"), design.contents.kind, KINDS.map(([key, ar, en]) => [key, tx(ar, en)]), kind => setContents(kindChange(kind)))}
          {design.contents.kind !== "none" && <div className="studio-grid">
            {content(design.contents.kind === "cylinder" || design.contents.kind === "drink" ? tx("القطر سم", "Diameter cm") : tx("العرض سم", "Width cm"), "width")}
            {design.contents.kind !== "cylinder" && design.contents.kind !== "drink" && content(tx("العمق سم", "Depth cm"), "depth")}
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
          <p className="dz-hint">{tx("عند الإرسال تصل نسخة من التصميم لبريد المصنع. نزّل الصورة لإرفاقها في واتساب.", "Sending also emails the design to the factory. Download the image to attach it in WhatsApp.")}</p>
          <button type="button" className="dz-secondary" onClick={download} disabled={geometry.length > 0}><Download size={18} />{tx("تنزيل صورة التصميم", "Download design image")}</button>
          {!wa && <p className="studio-warn">{tx("رقم تواصل المصنع غير متاح حالياً، حاول لاحقاً", "The factory contact number is not available right now; please try later")}</p>}
        </>}
        </div>

        <footer className="dz-nav">
          <button type="button" onClick={() => setStep(step - 1)} disabled={step === 0}><Back size={18} />{tx("السابق", "Back")}</button>
          {step < steps.length - 1 ? <button type="button" className="dz-next" onClick={() => setStep(step + 1)}>{tx("التالي", "Next")}<Next size={18} /></button>
            : send && <a className="dz-whatsapp" onClick={emailFactory} target="_blank" rel="noopener noreferrer" href={send}><MessageCircle size={20} />{tx("إرسال عبر واتساب", "Send on WhatsApp")}</a>}
        </footer>
      </section>
    </main>
  </div>;
}
