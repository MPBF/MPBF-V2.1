import i18n from "../../i18n";
import type { Design, PrintItem } from "../../../../shared/studio";

export const tx = (ar: string, en: string) => (i18n.language === "en" ? en : ar);
export const pick = (pair: readonly [string, string]) => tx(pair[0], pair[1]);
export const num = (value: number, digits = 2) => (Number.isFinite(value) ? value.toLocaleString("en-US", { maximumFractionDigits: digits }) : "—");
export const FONTS = ["IBM Plex Sans Arabic", "Arial", "Tahoma", "Times New Roman", "Courier New"];

export async function studioApi<T = any>(path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(`/api/studio${path}`, {
    method, credentials: "include",
    headers: { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((i18n.language === "en" ? data.message_en : data.message) || tx("تعذر تنفيذ العملية", "The operation failed"));
  return data as T;
}

const images = new Map<string, Promise<HTMLImageElement>>();
export function loadImage(src: string) {
  let found = images.get(src);
  if (!found) {
    found = new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => { images.delete(src); reject(new Error("image")); };
      image.src = src;
    });
    images.set(src, found);
  }
  return found;
}

/** Re-encodes any accepted upload as PNG, so SVG scripts or metadata never reach storage. */
export async function safeRaster(file: File) {
  if (!["image/png", "image/jpeg", "image/svg+xml"].includes(file.type) || file.size > 5 * 1024 * 1024)
    throw new Error(tx("اختر صورة PNG أو JPEG أو SVG لا تتجاوز 5 ميجابايت", "Choose a PNG, JPEG or SVG image up to 5 MB"));
  const url = URL.createObjectURL(file);
  try {
    const image = await loadImage(url);
    const width = image.naturalWidth || 1000, height = image.naturalHeight || 1000;
    let max = file.type === "image/svg+xml" ? 2000 : Math.min(2000, Math.max(width, height));
    for (;;) {
      const scale = max / Math.max(width, height);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
      const src = canvas.toDataURL("image/png");
      if (src.length < 2_800_000 || max <= 400) return { src, ratio: canvas.height / canvas.width };
      max = Math.round(max * 0.75);
    }
  } finally { URL.revokeObjectURL(url); }
}

/** Area removed from a face, in millimetres from its top-left corner. */
export function cutPath(context: CanvasRenderingContext2D | Path2D, d: Design) {
  const width = d.width * 10;
  if (d.type === "tshirt") {
    const half = d.cutWidth * 5, round = Math.min(half, d.cutDepth * 10);
    context.moveTo(width / 2 - half, -1);
    context.lineTo(width / 2 - half, d.cutDepth * 10 - round);
    context.ellipse(width / 2, d.cutDepth * 10 - round, half, round, 0, Math.PI, 0, true);
    context.lineTo(width / 2 + half, -1);
    context.closePath();
  } else if (d.type === "diecut") {
    const radius = Math.min(d.cutDepth, d.cutWidth) * 5, top = d.cutTop * 10;
    const left = width / 2 - d.cutWidth * 5 + radius, right = width / 2 + d.cutWidth * 5 - radius;
    context.moveTo(left, top);
    context.lineTo(right, top);
    context.arc(right, top + radius, radius, -Math.PI / 2, Math.PI / 2);
    context.lineTo(left, top + radius * 2);
    context.arc(left, top + radius, radius, Math.PI / 2, -Math.PI / 2);
    context.closePath();
  }
}

/** Draws one face's artwork at true size; holes and seals never receive ink. */
export async function renderPrint(d: Design, items: PrintItem[], whiteBase = false, maxPixels = 2048) {
  const width = Math.max(10, d.width * 10), height = Math.max(10, d.length * 10);
  const scale = maxPixels / Math.max(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext("2d")!;
  const loaded = await Promise.all(items.map(item => (item.kind === "image" ? loadImage(item.src).catch(() => null) : null)));
  await document.fonts.ready;
  context.scale(scale, scale);
  items.forEach((item, index) => {
    context.save();
    context.translate(item.x, item.y);
    context.rotate((item.angle * Math.PI) / 180);
    if (item.kind === "image") {
      const image = loaded[index];
      if (image) context.drawImage(image, -item.width / 2, -item.height / 2, item.width, item.height);
    } else {
      const lines = item.text.split("\n"), line = item.height / lines.length;
      context.font = `${item.bold ? "bold " : ""}100px "${item.font}"`;
      const widest = Math.max(1, ...lines.map(value => context.measureText(value).width));
      context.scale(item.width / widest, line / 116);
      context.fillStyle = item.color;
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.direction = /[\u0600-\u06ff]/.test(item.text) ? "rtl" : "ltr";
      lines.forEach((value, i) => context.fillText(value, 0, (i - (lines.length - 1) / 2) * 116));
    }
    context.restore();
  });
  if (whiteBase) {
    // A white silhouette behind the ink previews the base layer.
    const ink = document.createElement("canvas");
    ink.width = canvas.width; ink.height = canvas.height;
    const white = ink.getContext("2d")!;
    white.drawImage(canvas, 0, 0);
    white.globalCompositeOperation = "source-in";
    white.fillStyle = "#ffffff";
    white.fillRect(0, 0, ink.width, ink.height);
    context.globalCompositeOperation = "destination-over";
    context.drawImage(ink, 0, 0, width, height);
  }
  context.globalCompositeOperation = "destination-out";
  context.beginPath();
  cutPath(context, d);
  context.fill();
  context.fillRect(0, height - 10, width, 10);
  return canvas;
}

/** Flat drawing that shows the measuring convention. Only numbers are interpolated. */
export function flatDiagram(d: Design) {
  const gl = d.type === "diecut" ? 0 : d.gussetLeft, gr = d.type === "diecut" ? 0 : d.gussetRight;
  const W = d.width, L = d.length + d.gussetBottom, total = W + gl + gr, pad = Math.max(total, L) * 0.14;
  const font = Math.max(total, L) * 0.045;
  const hole = new PathRecorder();
  cutPath(hole as unknown as Path2D, { ...d, length: d.length });
  const label = (x: number, y: number, text: string, turn = false) =>
    `<text x="${x}" y="${y}" font-size="${font}" text-anchor="middle" fill="currentColor"${turn ? ` transform="rotate(-90 ${x} ${y})"` : ""}>${text}</text>`;
  const fold = (x: number) => `<line x1="${x}" y1="0" x2="${x}" y2="${L}" stroke="currentColor" stroke-dasharray="${font / 3}" stroke-width="${font / 14}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-pad} ${-pad} ${total + pad * 2} ${L + pad * 2}" style="width:100%;height:100%">
<rect x="0" y="0" width="${total}" height="${L}" fill="none" stroke="currentColor" stroke-width="${font / 9}"/>
${gl ? fold(gl) : ""}${gr ? fold(gl + W) : ""}
${d.gussetBottom ? `<line x1="0" y1="${d.length}" x2="${total}" y2="${d.length}" stroke="currentColor" stroke-dasharray="${font / 3}" stroke-width="${font / 14}"/>` : ""}
<path d="${hole.d}" transform="translate(${gl} 0) scale(0.1)" fill="#8884" stroke="currentColor" stroke-width="${font}"/>
${label(gl + W / 2, L + font * 1.5, `W ${W}`)}${gl ? label(gl / 2, -font * 0.6, `${gl}`) : ""}${gr ? label(gl + W + gr / 2, -font * 0.6, `${gr}`) : ""}
${label(-font, L / 2, `L ${d.length}`, true)}${d.gussetBottom ? label(total + font * 1.6, d.length + d.gussetBottom / 2, `${d.gussetBottom}`) : ""}
</svg>`;
}

/** Records canvas path calls as SVG path data, so the hole shape has a single definition. */
class PathRecorder {
  d = "";
  moveTo(x: number, y: number) { this.d += `M${x} ${y}`; }
  lineTo(x: number, y: number) { this.d += `L${x} ${y}`; }
  closePath() { this.d += "Z"; }
  arc(x: number, y: number, r: number, start: number, end: number, ccw = false) { this.ellipse(x, y, r, r, 0, start, end, ccw); }
  ellipse(x: number, y: number, rx: number, ry: number, _r: number, start: number, end: number, ccw = false) {
    let sweep = end - start;
    if (ccw && sweep > 0) sweep -= Math.PI * 2;
    if (!ccw && sweep < 0) sweep += Math.PI * 2;
    for (let i = 1; i <= 16; i++) this.lineTo(x + rx * Math.cos(start + (sweep * i) / 16), y + ry * Math.sin(start + (sweep * i) / 16));
  }
}
