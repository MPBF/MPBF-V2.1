import { Canvas, FabricImage, FabricText, type FabricObject } from "fabric";
import { AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignStartHorizontal, ArrowDown, ArrowUp, Eraser,
  ImagePlus, Redo2, Trash2, Type, Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Design, PrintItem } from "../../../../shared/studio";
import BackgroundEditor from "./BackgroundEditor";
import { FONTS, cutPath, loadImage, num, safeRaster, tx } from "./util";

type Side = "front" | "back";
type Faces = { front: PrintItem[]; back: PrintItem[] };
type TextItem = Extract<PrintItem, { kind: "text" }>;
const uid = () => Math.random().toString(36).slice(2, 10);

/** Width ÷ height of a text as fabric lays it out, so a box can follow the words instead of squashing them. */
function textRatio(text: string, font: string, bold: boolean) {
  const probe = new FabricText(text, { fontSize: 100, fontFamily: font, fontWeight: bold ? "bold" : "normal" });
  return probe.height > 0 ? probe.width / probe.height : 1;
}
const tenth = (v: number) => Math.max(1, Math.round(v * 10) / 10);

/** Keeps what the user types until it is a valid number, so "0.5", "-" or an empty field can be typed through. */
function NumberField({ label, value, valid, onCommit }: { label: string; value: number; valid: (v: number) => boolean; onCommit: (v: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  const editing = useRef(false);
  useEffect(() => { if (!editing.current) setDraft(String(value)); }, [value]);
  return <label><span>{label}</span><input type="number" inputMode="decimal" value={draft}
    onFocus={() => { editing.current = true; }}
    onChange={event => {
      setDraft(event.target.value);
      const v = event.target.value.trim() === "" ? NaN : Number(event.target.value);
      if (Number.isFinite(v) && valid(v)) onCommit(v);
    }}
    onBlur={() => { editing.current = false; setDraft(String(value)); }} /></label>;
}

/** The text may be emptied while retyping; an empty value is never saved and is restored on leaving the field. */
function TextField({ label, value, onCommit }: { label: string; value: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  const editing = useRef(false);
  useEffect(() => { if (!editing.current) setDraft(value); }, [value]);
  return <label><span>{label}</span><textarea rows={2} maxLength={500} value={draft}
    onFocus={() => { editing.current = true; }}
    onChange={event => { setDraft(event.target.value); if (event.target.value.trim()) onCommit(event.target.value); }}
    onBlur={() => { editing.current = false; setDraft(value); }} /></label>;
}

export default function PrintEditor({ design, onChange, maxHeight = 520 }: { design: Design; onChange: (faces: Faces) => void; maxHeight?: number }) {
  const [side, setSide] = useState<Side>("front");
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [erasing, setErasing] = useState(false);
  const [past, setPast] = useState<Faces[]>([]);
  const [future, setFuture] = useState<Faces[]>([]);
  const holder = useRef<HTMLDivElement>(null);
  const element = useRef<HTMLCanvasElement>(null);
  const fabric = useRef<Canvas | null>(null);
  const [available, setAvailable] = useState(360);
  const items = design[side];
  const widthMm = design.width * 10, heightMm = design.length * 10;
  const scale = Math.max(0.05, Math.min((available - 40) / widthMm, maxHeight / heightMm));
  const item = items.find(entry => entry.id === selected);

  // Latest values for fabric's event handlers, which are bound once.
  const live = useRef({ design, side, scale });
  live.current = { design, side, scale };

  // Typing, colour dragging and number edits on the same field merge into one undo step.
  const lastEdit = useRef({ key: "", at: 0 });
  const commit = (next: PrintItem[], key = "") => {
    const now = Date.now(), merge = key !== "" && key === lastEdit.current.key && now - lastEdit.current.at < 1500;
    lastEdit.current = { key, at: now };
    const current = { front: live.current.design.front, back: live.current.design.back };
    if (!merge) setPast(list => [...list.slice(-30), current]);
    setFuture([]);
    onChange({ ...current, [live.current.side]: next });
  };
  const commitRef = useRef(commit);
  commitRef.current = commit;
  const patch = (change: Partial<PrintItem>, key = "") =>
    commit(items.map(entry => (entry.id === selected ? { ...entry, ...change } as PrintItem : entry)), key && `${selected}:${key}`);
  /** Text, font or weight changes keep the height and any deliberate stretch, and re-fit the width to the new words. */
  const patchText = (entry: TextItem, change: Partial<Pick<TextItem, "text" | "font" | "bold">>, key = "") => {
    const before = textRatio(entry.text, entry.font, entry.bold);
    const next = { ...entry, ...change };
    const stretch = entry.width / (entry.height * before);
    patch({ ...change, width: tenth(entry.height * textRatio(next.text, next.font, next.bold) * (Number.isFinite(stretch) && stretch > 0 ? stretch : 1)) }, key);
  };
  const step = (from: Faces[], setFrom: (list: Faces[]) => void, setTo: (update: (list: Faces[]) => Faces[]) => void) => {
    const next = from[from.length - 1];
    if (!next) return;
    lastEdit.current = { key: "", at: 0 };
    setFrom(from.slice(0, -1));
    setTo(list => [...list, { front: design.front, back: design.back }]);
    onChange(next);
  };

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setAvailable(entry.contentRect.width));
    observer.observe(holder.current!);
    const canvas = new Canvas(element.current!, { preserveObjectStacking: true, selection: false, uniformScaling: false });
    fabric.current = canvas;
    const pickUp = () => setSelected((canvas.getActiveObject() as FabricObject & { uid?: string } | undefined)?.uid ?? "");
    canvas.on("selection:created", pickUp);
    canvas.on("selection:updated", pickUp);
    canvas.on("selection:cleared", event => { if (event.e) setSelected(""); });
    canvas.on("object:modified", ({ target }) => {
      const id = (target as FabricObject & { uid?: string }).uid;
      const { design: current, side: face } = live.current;
      const round = (v: number) => Math.round(v * 10) / 10;
      commitRef.current(current[face].map(entry => entry.id === id ? {
        ...entry, x: round(target.left), y: round(target.top), angle: round(((target.angle % 360) + 360) % 360),
        width: Math.max(1, round(target.width * target.scaleX)), height: Math.max(1, round(target.height * target.scaleY)),
      } : entry));
    });
    // Seals, holes and rulers are drawn above the artwork in millimetres.
    canvas.on("after:render", ({ ctx }) => {
      const { design: d, scale: s } = live.current;
      const ratio = canvas.getRetinaScaling(), w = d.width * 10, h = d.length * 10;
      ctx.save();
      ctx.setTransform(s * ratio, 0, 0, s * ratio, 0, 0);
      ctx.fillStyle = "rgba(200,60,60,.22)";
      ctx.fillRect(0, h - 10, w, 10);
      ctx.beginPath();
      cutPath(ctx, d);
      ctx.fillStyle = "rgba(90,90,90,.55)";
      ctx.fill();
      ctx.strokeStyle = "#555";
      ctx.fillStyle = "#333";
      ctx.lineWidth = 1 / s;
      ctx.font = `${9 / s}px sans-serif`;
      for (let mm = 0; mm <= Math.max(w, h); mm += 10) {
        const long = mm % 50 === 0, size = (long ? 7 : 3) / s;
        ctx.beginPath();
        if (mm <= w) { ctx.moveTo(mm, 0); ctx.lineTo(mm, size); }
        if (mm <= h) { ctx.moveTo(0, mm); ctx.lineTo(size, mm); }
        ctx.stroke();
        if (mm && mm % 100 === 0) {
          if (mm < w) ctx.fillText(String(mm / 10), mm - 5 / s, 17 / s);
          if (mm < h) ctx.fillText(String(mm / 10), 9 / s, mm + 3 / s);
        }
      }
      ctx.restore();
    });
    return () => { observer.disconnect(); fabric.current = null; void canvas.dispose(); };
  }, []);

  useEffect(() => {
    const canvas = fabric.current;
    if (!canvas) return;
    let alive = true;
    void (async () => {
      const images = await Promise.all(items.map(entry => entry.kind === "image" ? loadImage(entry.src).catch(() => null) : null));
      await document.fonts.ready;
      if (!alive || !fabric.current) return;
      canvas.setDimensions({ width: widthMm * scale, height: heightMm * scale });
      canvas.setZoom(scale);
      canvas.remove(...canvas.getObjects());
      canvas.backgroundColor = design.color;
      items.forEach((entry, i) => {
        const object: FabricObject | null = entry.kind === "text"
          ? new FabricText(entry.text, { fontSize: 100, fontFamily: entry.font, fontWeight: entry.bold ? "bold" : "normal", fill: entry.color,
            textAlign: "center", direction: /[\u0600-\u06ff]/.test(entry.text) ? "rtl" : "ltr" })
          : images[i] ? new FabricImage(images[i]!) : null;
        if (!object) return;
        object.set({ originX: "center", originY: "center", left: entry.x, top: entry.y, angle: entry.angle,
          scaleX: entry.width / object.width, scaleY: entry.height / object.height, cornerSize: 10, transparentCorners: false });
        (object as FabricObject & { uid?: string }).uid = entry.id;
        canvas.add(object);
        if (entry.id === selected) canvas.setActiveObject(object);
      });
      canvas.requestRenderAll();
    })();
    return () => { alive = false; };
  }, [items, scale, widthMm, heightMm, design.color, design.type, design.cutWidth, design.cutDepth, design.cutTop, selected]);

  const add = (entry: PrintItem) => {
    if (items.length >= 30) return setError(tx("الحد 30 عنصراً لكل وجه", "Up to 30 items per face"));
    commit([...items, entry]);
    setSelected(entry.id);
  };
  const upload = async (file?: File) => {
    if (!file) return;
    setError("");
    try {
      const { src, ratio } = await safeRaster(file);
      const width = Math.round(Math.min(200, widthMm * 0.7, (heightMm * 0.5) / ratio));
      add({ id: uid(), kind: "image", src, original: src, x: widthMm / 2, y: heightMm / 2, width, height: Math.round(width * ratio * 10) / 10, angle: 0 });
    } catch (problem) { setError((problem as Error).message); }
  };
  const move = (delta: number) => {
    const from = items.findIndex(entry => entry.id === selected), to = from + delta;
    if (from < 0 || to < 0 || to >= items.length) return;
    const next = [...items];
    [next[from], next[to]] = [next[to], next[from]];
    commit(next);
  };
  const icon = (label: string, Icon: typeof Undo2, action: () => void, disabled = false) =>
    <button type="button" className="btn btn-muted" title={label} aria-label={label} onClick={action} disabled={disabled}><Icon size={15} /></button>;

  return <div className="studio-editor" ref={holder}>
    <div className="studio-bar">
      <select aria-label={tx("وجه الطباعة", "Print face")} value={side} onChange={event => { setSide(event.target.value as Side); setSelected(""); }}>
        <option value="front">{tx("الوجه الأمامي", "Front")}</option><option value="back">{tx("الوجه الخلفي", "Back")}</option>
      </select>
      <label className="btn btn-muted" title={tx("رفع صورة PNG / JPEG / SVG", "Upload PNG / JPEG / SVG")}><ImagePlus size={15} />
        <input type="file" hidden accept="image/png,image/jpeg,image/svg+xml" onChange={event => { void upload(event.target.files?.[0]); event.target.value = ""; }} /></label>
      {icon(tx("إضافة نص", "Add text"), Type, () => {
        // Start with the text's own proportions, no wider than 70% of the face.
        const text = tx("اسم المتجر", "Shop name"), ratio = textRatio(text, FONTS[0], true);
        let height = Math.min(50, heightMm * 0.15), width = height * ratio;
        if (width > widthMm * 0.7) { width = widthMm * 0.7; height = width / ratio; }
        add({ id: uid(), kind: "text", text, color: "#c1121f", font: FONTS[0], bold: true,
          x: widthMm / 2, y: heightMm / 2, width: tenth(width), height: tenth(height), angle: 0 });
      })}
      {icon(tx("تراجع", "Undo"), Undo2, () => step(past, setPast, setFuture), !past.length)}
      {icon(tx("إعادة", "Redo"), Redo2, () => step(future, setFuture, setPast), !future.length)}
    </div>
    {error && <div className="error" role="alert">{error}</div>}
    <div className="studio-face" dir="ltr"><canvas ref={element} /></div>
    <small className="cell-sub">{tx("المقاسات بالمليمتر الحقيقي؛ المساطر بالسنتيمتر. الأحمر لحام، والرمادي فراغ لا يُطبع.", "True millimetres; rulers in cm. Red is the seal, grey is a cut-out that never prints.")}</small>
    {items.length > 0 && <select aria-label={tx("الطبقات", "Layers")} value={selected} onChange={event => setSelected(event.target.value)}>
      <option value="">{tx("اختر طبقة…", "Select a layer…")}</option>
      {items.map((entry, i) => <option key={entry.id} value={entry.id}>{i + 1}. {entry.kind === "text" ? entry.text.slice(0, 30) : tx("صورة", "Image")} ({num(entry.width, 1)}×{num(entry.height, 1)} {tx("مم", "mm")})</option>)}
    </select>}
    {item && <>
      <div className="studio-bar">
        {icon(tx("توسيط أفقي", "Center horizontally"), AlignCenterVertical, () => patch({ x: widthMm / 2 }))}
        {icon(tx("توسيط رأسي", "Center vertically"), AlignCenterHorizontal, () => patch({ y: heightMm / 2 }))}
        {icon(tx("محاذاة للأعلى", "Align top"), AlignStartHorizontal, () => patch({ y: item.height / 2 + 10 }))}
        {icon(tx("محاذاة للأسفل", "Align bottom"), AlignEndHorizontal, () => patch({ y: heightMm - item.height / 2 - 10 }))}
        {icon(tx("إلى الأمام", "Bring forward"), ArrowUp, () => move(1))}
        {icon(tx("إلى الخلف", "Send back"), ArrowDown, () => move(-1))}
        {item.kind === "image" && icon(tx("إزالة الخلفية", "Remove background"), Eraser, () => setErasing(true))}
        {icon(tx("حذف", "Delete"), Trash2, () => { commit(items.filter(entry => entry.id !== item.id)); setSelected(""); })}
      </div>
      <div className="studio-grid">
        {([["width", "العرض مم", "Width mm"], ["height", "الارتفاع مم", "Height mm"], ["x", "الموضع أفقياً", "X mm"], ["y", "الموضع رأسياً", "Y mm"], ["angle", "الدوران°", "Angle°"]] as const).map(([key, ar, en]) =>
          <NumberField key={`${item.id}-${key}`} label={tx(ar, en)} value={item[key]}
            valid={value => key === "x" || key === "y" || (key === "angle" ? Math.abs(value) <= 360 : value > 0)}
            onCommit={value => patch({ [key]: value }, key)} />)}
        {item.kind === "text" && <>
          <TextField key={`${item.id}-text`} label={tx("النص", "Text")} value={item.text} onCommit={text => patchText(item, { text }, "text")} />
          <label><span>{tx("الخط", "Font")}</span><select value={item.font} onChange={event => patchText(item, { font: event.target.value })}>{FONTS.map(font => <option key={font}>{font}</option>)}</select></label>
          <label><span>{tx("لون الحبر", "Ink colour")}</span><input type="color" value={item.color} onChange={event => patch({ color: event.target.value }, "color")} /></label>
          <label><span>{tx("عريض", "Bold")}</span><input type="checkbox" checked={item.bold} onChange={event => patchText(item, { bold: event.target.checked })} /></label>
        </>}
      </div>
    </>}
    {erasing && item?.kind === "image" && <BackgroundEditor src={item.src} original={item.original ?? item.src}
      onClose={() => setErasing(false)} onApply={src => { patch({ src, original: item.original ?? item.src }); setErasing(false); }} />}
  </div>;
}
