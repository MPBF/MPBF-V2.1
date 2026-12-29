import { ArrowLeft, ArrowRight, Box, ChevronDown, ChevronUp, Download, Languages, Lamp, MessageCircle, Plus, Send, Sun, Package, Ruler, RotateCcw, Stamp, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { BrandingSnapshot } from "../../lib/branding";
import { BAG_LABELS, BAG_TYPES, MAX_BAGS, RESINS, RESIN_LABELS, contentsFit, phoneDigits, specOf, type DesignEvent, defaultConfig, defaultDesign, fitContents, geometryProblems,
  kindChange, limitProblems, maxContent, presetFor, ruleRange, shapeRanges, type BagType, type ContentField, type Contents, type Design, type Resin, type StudioConfig } from "../../../../shared/studio";
import BagScene, { PRESETS, type Lighting, type Snapshot } from "./BagScene";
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
const GREY = "#8a8f8d";
/** The same scene controls the staff studio has, plus the shadow. */
const LIGHTS: [keyof Lighting, string, string, number, number, number][] = [
  ["key", "الإضاءة الرئيسية", "Key light", 0, 4, 0.1], ["fill", "الإضاءة الجانبية", "Fill light", 0, 4, 0.1],
  ["back", "الإضاءة الخلفية", "Back light", 0, 4, 0.1], ["ambient", "الإضاءة المحيطية", "Ambient light", 0, 2, 0.05],
  ["angle", "زاوية الإضاءة", "Light angle", -90, 90, 5], ["kelvin", "حرارة اللون K", "Temperature K", 2700, 8000, 100],
  ["shadow", "قوة الظل", "Shadow strength", 0, 1, 0.05],
];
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

/** A random code per browser tab; it identifies a visit in the event log and nothing about the person. */
const visitor = (() => {
  const fresh = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, "0")).join("");
  try {
    const found = sessionStorage.getItem("design-visitor") || fresh;
    sessionStorage.setItem("design-visitor", found);
    return found;
  } catch { return fresh; }
})();
const post = (path: string, body: unknown) => fetch(`/api/public-studio/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const track = (event: DesignEvent, detail = "") => { void post("events", { visitor, event, detail }).catch(() => {}); };
let visited = false;
/** Keeps a preview small enough to store and email. */
async function shrink(src: string | null) {
  if (!src) return null;
  const image = new Image();
  image.src = src;
  await image.decode();
  const scale = Math.min(1, 800 / Math.max(image.width, image.height)), canvas = document.createElement("canvas");
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.8);
}
type Bag = { id: number; design: Design; image: string | null };

export default function PublicDesignPage({ branding, onLanguage }: { branding: BrandingSnapshot; onLanguage: (language: "ar" | "en") => void }) {
  const [boot, setBoot] = useState<Boot>({ config: defaultConfig(), colors: [], phone: "" });
  const [bags, setBags] = useState<Bag[]>(() => [{ id: 1, design: defaultDesign(), image: null }]);
  const [active, setActive] = useState(1);
  const current = bags.find(b => b.id === active) ?? bags[0];
  const design = current.design;
  const setDesign = (next: Design) => setBags(list => list.map(b => b.id === current.id ? { ...b, design: next } : b));
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  /** The request just sent; any later edit makes it a new request. */
  const [sent, setSent] = useState<{ id: number; signature: string } | null>(null);
  useEffect(() => { if (!visited) { visited = true; track("visit"); } }, []);
  const [step, setStep] = useState(0);
  const [resetKey, setResetKey] = useState(0);
  const [note, setNote] = useState("");
  // Kept apart from `note`, which every edit clears, so a failed load stays visible.
  const [loadError, setLoadError] = useState("");
  const capture = useRef<Snapshot | null>(null);
  const onReady = useCallback((fn: Snapshot) => { capture.current = fn; }, []);
  const [preset, setPreset] = useState("commercial");
  const [lighting, setLighting] = useState<Lighting>({ ...PRESETS.commercial.lighting, shadow: 0.3 });
  const [background, setBackground] = useState(GREY);
  const narrow = useNarrow();
  // Phones only: folds the controls away so the bag gets the screen.
  const [folded, setFolded] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => { body.current?.scrollTo(0, 0); }, [step]);
  // Lets the bottom bar respect the phone's home indicator, on this page only.
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]'), before = meta?.content;
    if (meta) meta.content = `${before}, viewport-fit=cover`;
    return () => { if (meta && before) meta.content = before; };
  }, []);
  useEffect(() => {
    fetch("/api/public-studio").then(r => (r.ok ? r.json() : Promise.reject())).then(setBoot)
      .catch(() => setLoadError(tx("تعذر تحميل ألوان المصنع وبيانات التواصل", "Factory colours and contact could not be loaded")));
  }, []);

  const set = (change: Partial<Design>) => {
    const next = fitDesign(design, change);
    if (change.type && change.type !== design.type) track("type", change.type);
    if ((!design.front.length && next.design.front.length) || (!design.back.length && next.design.back.length)) track("print_added", design.type);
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
    ...summary.map(([label, value]) => `• ${label}: ${value}`), ...(bags.length > 1 ? [tx(`وعدد الأكياس في الطلب: ${bags.length}`, `Bags in the request: ${bags.length}`)] : [])].join("\n");
  const download = () => {
    const url = capture.current?.(false);
    if (!url) return;
    const link = document.createElement("a");
    link.href = url;
    link.download = "my-bag.jpg";
    link.click();
    track("download", design.type);
  };
  /** The preview shows one bag at a time, so its picture is kept when leaving it. */
  const keepImage = (list: Bag[]) => list.map(x => x.id === current.id ? { ...x, image: capture.current?.(false) ?? x.image } : x);
  const choose = (id: number) => { setBags(keepImage); setActive(id); setNote(""); };
  const addBag = () => {
    const id = Math.max(...bags.map(x => x.id)) + 1;
    setBags(list => [...keepImage(list), { id, design: defaultDesign(), image: null }]);
    setActive(id); setStep(1); setNote("");
    track("bag_added");
  };
  const removeBag = () => {
    if (!window.confirm(tx("حذف هذا الكيس من الطلب؟", "Remove this bag from the request?"))) return;
    const rest = bags.filter(x => x.id !== current.id);
    setBags(rest); setActive(rest[0].id);
    track("bag_removed");
  };
  const signature = JSON.stringify([name, phone, bags.map(x => x.design)]);
  const submitted = sent?.signature === signature ? sent : null;
  const badBag = bags.findIndex(x => geometryProblems(x.design).length > 0);
  const submit = async () => {
    if (!phoneDigits(phone)) { setSendError(tx("أدخل رقم واتساب صحيحاً، مثل 05XXXXXXXX", "Enter a valid WhatsApp number, e.g. 05XXXXXXXX")); return; }
    setSending(true); setSendError("");
    try {
      const list = keepImage(bags);
      const response = await post("requests", { visitor, name: name.trim(), phone,
        bags: await Promise.all(list.map(async x => ({ ...specOf(x.design), image: await shrink(x.image).catch(() => null) }))) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error((isEnglish() ? data.message_en : data.message) || "");
      setSent({ id: data.id, signature });
    } catch (e) {
      setSendError((e as Error).message || tx("تعذر إرسال الطلب، حاول مرة أخرى", "The request could not be sent; please try again"));
    }
    setSending(false);
  };

  const steps = [
    { icon: Lamp, label: tx("الاستيديو", "Studio") },
    { icon: Package, label: tx("النوع", "Type") }, { icon: Ruler, label: tx("المقاس", "Size") },
    { icon: Stamp, label: tx("الطباعة", "Print") }, { icon: Box, label: tx("المحتوى", "Contents") },
    { icon: MessageCircle, label: tx("الإرسال", "Send") },
  ];
  const english = isEnglish();
  const Next = english ? ArrowRight : ArrowLeft, Back = english ? ArrowLeft : ArrowRight;
  const wa = phoneDigits(boot.phone);
  const content = (label: string, field: ContentField) => <Measure label={label} value={design.contents[field]} min={1}
    max={maxContent(design, field)} step={field === "count" ? 1 : 0.5} onChange={v => setContents({ [field]: v })} />;
  const chips = <T extends string>(label: string, value: T, options: [T, string][], change: (v: T) => void) =>
    <div className="dz-chips" role="group" aria-label={label}>{options.map(([key, text]) =>
      <button key={key} type="button" aria-pressed={value === key} onClick={() => change(key)}>{text}</button>)}</div>;

  const chat = wa ? `https://wa.me/${wa}?text=${encodeURIComponent(submitted ? `${message}\n${tx("رقم الطلب", "Request no.")}: ${submitted.id}` : message)}` : "";

  return <div className="dz studio">
    <header className="dz-head">
      <a className="dz-brand" href="https://www.mpbf.net" target="_blank" rel="noopener noreferrer" title="www.mpbf.net">
        {branding.logoSrc && <img src={branding.logoSrc} alt="www.mpbf.net" />}
        <span><strong lang="ar" dir="rtl">{branding.companyNameAr}</strong><small lang="en" dir="ltr">{branding.companyNameEn}</small></span>
      </a>
      <button type="button" className="dz-lang" aria-label={tx("Switch to English", "التبديل إلى العربية")} onClick={() => onLanguage(english ? "ar" : "en")}><Languages size={18} />{english ? "ع" : "EN"}</button>
    </header>

    <main className={folded ? "dz-main dz-folded" : "dz-main"}>
      <section className="dz-view" aria-label={tx("المعاينة", "Preview")}>
        {geometry.length ? <div className="studio-stage studio-invalid">{geometry.map(p => <p key={p[1]}>{pick(p)}</p>)}</div>
          : <BagScene interactive design={design} config={boot.config} lighting={lighting} background={background} resetKey={resetKey} onReady={onReady} />}
        <div className="dz-tools">
          <button type="button" title={tx("إعادة ضبط المنظر", "Reset view")} aria-label={tx("إعادة ضبط المنظر", "Reset view")} onClick={() => setResetKey(k => k + 1)}><RotateCcw size={20} /></button>
          <button type="button" title={tx("تنزيل الصورة", "Download image")} aria-label={tx("تنزيل الصورة", "Download image")} onClick={download} disabled={geometry.length > 0}><Download size={20} /></button>
        </div>
      </section>

      <section className="dz-panel">
        <button type="button" className="dz-fold" aria-expanded={!folded} onClick={() => setFolded(v => !v)}>
          {folded ? <ChevronUp size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}{folded ? tx("إظهار الأدوات", "Show controls") : tx("إخفاء الأدوات", "Hide controls")}
        </button>
        <h1>{tx("استوديو MODERN", "MODERN Studio")}</h1>
        <div className="dz-bags" role="group" aria-label={tx("أكياس الطلب", "Bags in this request")}>
          {bags.map((x, i) => <button key={x.id} type="button" aria-pressed={x.id === current.id} onClick={() => x.id !== current.id && choose(x.id)}>{tx("كيس", "Bag")} {i + 1}</button>)}
          {bags.length < MAX_BAGS && <button type="button" onClick={addBag}><Plus size={16} />{tx("كيس آخر", "Add bag")}</button>}
          {bags.length > 1 && <button type="button" title={tx("حذف الكيس الحالي", "Remove this bag")} aria-label={tx("حذف الكيس الحالي", "Remove this bag")} onClick={removeBag}><Trash2 size={16} /></button>}
        </div>
        <nav className="dz-steps">{steps.map(({ icon: Icon, label }, index) =>
          <button key={index} type="button" aria-current={step === index ? "step" : undefined} onClick={() => setStep(index)}><Icon size={20} /><span>{label}</span></button>)}</nav>
        <div className="dz-body" ref={body}>
        {loadError && <p className="studio-warn" role="alert">{loadError}</p>}
        {note && <p className="studio-warn" role="status">{note}</p>}

        {step === 0 && <div className="studio-grid">
          <label><span>{tx("وضع الإضاءة", "Lighting preset")}</span><select value={preset} onChange={e => {
            const next = PRESETS[e.target.value];
            setPreset(e.target.value); setLighting({ ...next.lighting, shadow: lighting.shadow }); setBackground(next.background);
          }}>{Object.entries(PRESETS).map(([key, value]) => <option key={key} value={key}>{pick(value.label)}</option>)}</select></label>
          <div className="dz-swatches" role="group" aria-label={tx("الخلفية", "Background")}>
            {BACKGROUNDS.map(([color, ar, en]) => <button key={color} type="button" title={tx(ar, en)} aria-label={tx(ar, en)} aria-pressed={background === color} style={{ background: color }} onClick={() => setBackground(color)} />)}
            <input type="color" title={tx("خلفية مخصصة", "Custom background")} aria-label={tx("خلفية مخصصة", "Custom background")} value={background} onChange={e => setBackground(e.target.value)} />
          </div>
          {LIGHTS.map(([key, ar, en, min, max, stepSize]) => <label key={key}><span>{tx(ar, en)}</span>
            <input type="range" min={min} max={max} step={stepSize} value={lighting[key]} onChange={e => setLighting({ ...lighting, [key]: Number(e.target.value) })} /></label>)}
        </div>}

        {step === 1 && <>
          <div className="dz-types">{BAG_TYPES.map(type => <button key={type} type="button" aria-pressed={design.type === type}
            onClick={() => set(presetFor(type as BagType))}><svg viewBox="0 0 40 48" aria-hidden="true"><path fillRule="evenodd" d={SHAPES[type]} /></svg>{pick(BAG_LABELS[type])}</button>)}</div>
          {chips<Resin>(tx("الخامة", "Material"), design.resin, RESINS.filter(r => !r.startsWith("R_")).map(r => [r, pick(RESIN_LABELS[r])]), resin => set({ resin }))}
        </>}

        {step === 2 && <div className="studio-grid">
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

        {step === 3 && <PrintEditor key={current.id} design={design} maxHeight={narrow ? 260 : 460} onChange={faces => set(faces)} />}

        {step === 4 && <>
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

        {step === 5 && <>
          <label className="dz-quantity"><span>{tx("رقم الواتساب لاستلام عرض السعر", "WhatsApp number for your quote")}</span>
            <input type="tel" inputMode="tel" dir="ltr" autoComplete="tel" maxLength={30} placeholder="05XXXXXXXX" value={phone} onChange={e => { setPhone(e.target.value); setSendError(""); }} /></label>
          <label className="dz-quantity"><span>{tx("الاسم (اختياري)", "Name (optional)")}</span>
            <input autoComplete="name" maxLength={80} value={name} onChange={e => setName(e.target.value)} /></label>
          {sendError && <p className="studio-warn" role="alert">{sendError}</p>}
          {submitted && <p className="studio-ok" role="status">{tx(`تم تسجيل طلبك رقم ${submitted.id}، وسنرسل عرض السعر على الواتساب.`, `Request ${submitted.id} received; we will send the quote on WhatsApp.`)}</p>}
          <label className="dz-quantity"><span>{tx("الكمية (كيس)", "Quantity (bags)")}</span>
            <select value={design.quantity} onChange={e => set({ quantity: Number(e.target.value) })}>{QUANTITIES.map(q => <option key={q} value={q}>{num(q, 0)}</option>)}</select></label>
          <dl className="dz-summary">{summary.map(([label, value]) => <div key={label}><dt>{label}</dt><dd dir="auto">{value}</dd></div>)}</dl>
          {badBag >= 0 && <div className="studio-warn" role="alert">
            <p>{tx("صحّح المقاس قبل الإرسال:", "Fix the size before sending:")} {tx("كيس", "Bag")} {badBag + 1}</p>{geometryProblems(bags[badBag].design).map(p => <p key={p[1]}>• {pick(p)}</p>)}</div>}
          {limits.length > 0 && <div className="studio-warn" role="status">
            <p>{tx("قد يحتاج التصميم مراجعة من المصنع:", "The factory may need to review this design:")}</p>{limits.map(p => <p key={p[1]}>• {pick(p)}</p>)}</div>}
          <p className="dz-hint">{tx("تُحفظ مواصفات التصميم وصورته ورقمك لإعداد عرض السعر.", "Your design, its picture and number are stored to prepare the quote.")}</p>
          <button type="button" className="dz-secondary" onClick={download} disabled={geometry.length > 0}><Download size={18} />{tx("تنزيل صورة التصميم", "Download design image")}</button>
          {submitted && chat && <a className="dz-secondary" href={chat} target="_blank" rel="noopener noreferrer" onClick={() => track("whatsapp_opened")}><MessageCircle size={18} />{tx("محادثة المصنع", "Chat with the factory")}</a>}
        </>}
        </div>
        <footer className="dz-nav">
          <button type="button" onClick={() => setStep(step - 1)} disabled={step === 0}><Back size={18} />{tx("السابق", "Back")}</button>
          {step < steps.length - 1 ? <button type="button" className="dz-next" onClick={() => setStep(step + 1)}>{tx("التالي", "Next")}<Next size={18} /></button>
            : <button type="button" className="dz-whatsapp" onClick={() => void submit()} disabled={sending || badBag >= 0 || Boolean(submitted)}><Send size={20} />{submitted ? tx("أُرسل الطلب", "Request sent") : tx("إرسال طلب عرض السعر", "Request a quote")}</button>}
        </footer>
      </section>
    </main>
  </div>;
}
