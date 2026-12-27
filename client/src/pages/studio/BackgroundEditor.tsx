import { useEffect, useRef, useState, type PointerEvent } from "react";
import { loadImage, tx } from "./util";

/** Removes a flat background in the browser; the original stays with the design. */
export default function BackgroundEditor({ src, original, onApply, onClose }: { src: string; original: string; onApply: (src: string) => void; onClose: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const source = useRef<HTMLImageElement | null>(null);
  const [tolerance, setTolerance] = useState(30);
  const [tool, setTool] = useState<"wand" | "erase" | "restore">("wand");
  const [brush, setBrush] = useState(30);
  const down = useRef(false);

  const draw = async (from: string) => {
    const image = await loadImage(from), element = canvas.current!;
    element.width = image.naturalWidth; element.height = image.naturalHeight;
    element.getContext("2d")!.drawImage(image, 0, 0);
  };
  useEffect(() => { void draw(src); void loadImage(original).then(image => { source.current = image; }); }, [src, original]);

  /** Flood fill that clears pixels close in colour to each seed. */
  const flood = (seeds: number[]) => {
    const element = canvas.current!, context = element.getContext("2d")!, { width, height } = element;
    const data = context.getImageData(0, 0, width, height), px = data.data;
    const seen = new Uint8Array(width * height), limit = tolerance * tolerance * 3;
    for (const seed of seeds) {
      if (seen[seed] || !px[seed * 4 + 3]) continue;
      const r = px[seed * 4], g = px[seed * 4 + 1], b = px[seed * 4 + 2], stack = [seed];
      seen[seed] = 1;
      while (stack.length) {
        const at = stack.pop()!, x = at % width, y = (at / width) | 0;
        px[at * 4 + 3] = 0;
        for (const next of [x > 0 ? at - 1 : -1, x < width - 1 ? at + 1 : -1, y > 0 ? at - width : -1, y < height - 1 ? at + width : -1]) {
          if (next < 0 || seen[next] || !px[next * 4 + 3]) continue;
          if ((px[next * 4] - r) ** 2 + (px[next * 4 + 1] - g) ** 2 + (px[next * 4 + 2] - b) ** 2 <= limit) { seen[next] = 1; stack.push(next); }
        }
      }
    }
    context.putImageData(data, 0, 0);
  };
  const auto = () => {
    const { width, height } = canvas.current!;
    flood([0, width - 1, width * (height - 1), width * height - 1, width >> 1, width * (height - 1) + (width >> 1)]);
  };
  const paint = (event: PointerEvent<HTMLCanvasElement>) => {
    const element = canvas.current!, box = element.getBoundingClientRect(), ratio = element.width / box.width;
    const x = (event.clientX - box.left) * ratio, y = (event.clientY - box.top) * ratio;
    if (tool === "wand") {
      if (event.type === "pointerdown") flood([Math.min(element.height - 1, Math.max(0, y | 0)) * element.width + Math.min(element.width - 1, Math.max(0, x | 0))]);
      return;
    }
    const context = element.getContext("2d")!;
    context.save();
    context.beginPath();
    context.arc(x, y, (brush / 2) * ratio, 0, Math.PI * 2);
    context.clip();
    context.clearRect(0, 0, element.width, element.height);
    if (tool === "restore" && source.current) context.drawImage(source.current, 0, 0, element.width, element.height);
    context.restore();
  };

  return <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={tx("إزالة الخلفية", "Remove background")}>
    <div className="modal studio-modal">
      <div className="studio-bar">
        <button type="button" className="btn btn-primary" onClick={auto}>{tx("إزالة تلقائية", "Auto remove")}</button>
        <select aria-label={tx("الأداة", "Tool")} value={tool} onChange={event => setTool(event.target.value as typeof tool)}>
          <option value="wand">{tx("مسح اللون بالنقر", "Click to clear a colour")}</option>
          <option value="erase">{tx("ممحاة", "Eraser")}</option><option value="restore">{tx("استرجاع", "Restore")}</option>
        </select>
        <label>{tx("الحساسية", "Tolerance")} <input type="range" min={1} max={120} value={tolerance} onChange={event => setTolerance(Number(event.target.value))} /></label>
        <label>{tx("الفرشاة", "Brush")} <input type="range" min={5} max={100} value={brush} onChange={event => setBrush(Number(event.target.value))} /></label>
        <button type="button" className="btn btn-muted" onClick={() => void draw(original)}>{tx("الأصل", "Original")}</button>
      </div>
      <div className="studio-checker"><canvas ref={canvas}
        onPointerDown={event => { down.current = true; event.currentTarget.setPointerCapture(event.pointerId); paint(event); }}
        onPointerMove={event => { if (down.current) paint(event); }} onPointerUp={() => { down.current = false; }} /></div>
      <div className="studio-bar">
        <button type="button" className="btn btn-primary" onClick={() => onApply(canvas.current!.toDataURL("image/png"))}>{tx("اعتماد", "Apply")}</button>
        <button type="button" className="btn btn-muted" onClick={onClose}>{tx("إلغاء", "Cancel")}</button>
      </div>
    </div>
  </div>;
}
