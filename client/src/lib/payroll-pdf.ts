/// <reference path="./bidi-js.d.ts" />
import type { jsPDF } from "jspdf";
import bidiFactory from "bidi-js";

const bidi = bidiFactory();
const visualOrder = (text: string, direction: "rtl" | "ltr") =>
  bidi.getReorderedString(text, bidi.getEmbeddingLevels(text, direction));

/** Only public, same-origin font assets are fetched; report content never leaves the browser. */
export async function loadPayrollPdfFonts() {
  return Promise.all(["DejaVuSans.ttf", "DejaVuSans-Bold.ttf"].map(async name => {
    const response = await fetch(`/fonts/payroll/${name}`, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error("Could not load the payroll PDF font.");
    const bytes = new Uint8Array(await response.arrayBuffer());
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 8192) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    }
    return { name, data: btoa(binary) };
  }));
}

// Marked content retains logical Unicode, including lam-alef, independently of
// jsPDF's Arabic shaping/presentation glyphs. No invisible duplicate text layer.
function actualText(text: string) {
  let hex = "FEFF";
  for (let i = 0; i < text.length; i++) hex += text.charCodeAt(i).toString(16).padStart(4, "0");
  return `/Span << /ActualText <${hex}> >> BDC`;
}

/** Paint the already measured report, not a second independently paginated table. */
export function paintPayrollPdfPage(pdf: jsPDF, page: HTMLElement) {
  const doc = page.ownerDocument;
  const view = doc.defaultView!;
  const origin = page.getBoundingClientRect();
  const scale = 72 / 96;
  const margin = 10 * 72 / 25.4;
  const topMargin = (page.classList.contains("payroll-page") ? 5 : 10) * 72 / 25.4;
  const x = (left: number) => margin + (left - origin.left) * scale;
  const y = (top: number) => topMargin + (top - origin.top) * scale;
  // jsPDF exposes this plugin primitive at runtime, but omits it from its types.
  const write = (value: string) => (pdf.internal as typeof pdf.internal & { write(value: string): void }).write(value);
  const rgb = (color: string): [number, number, number] | null => {
    const match = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(color);
    return match && match[4] !== "0" ? [+match[1], +match[2], +match[3]] : null;
  };
  pdf.setFillColor("#fffefa");
  pdf.rect(margin, topMargin, origin.width * scale, origin.height * scale, "F");
  // Backgrounds and rules are vector geometry too; only the factory logo is an image.
  for (const element of Array.from(page.querySelectorAll<HTMLElement>("*"))) {
    const rect = element.getBoundingClientRect();
    const style = view.getComputedStyle(element);
    const background = rgb(style.backgroundColor);
    if (background) {
      pdf.setFillColor(...background);
      pdf.rect(x(rect.left), y(rect.top), rect.width * scale, rect.height * scale, "F");
    }
    for (const side of ["Top", "Right", "Bottom", "Left"] as const) {
      const width = parseFloat(style[`border${side}Width`]);
      const color = rgb(style[`border${side}Color`]);
      if (!width || !color || style[`border${side}Style`] === "none") continue;
      pdf.setDrawColor(...color);
      pdf.setLineWidth(width * scale);
      const horizontal = side === "Top" || side === "Bottom";
      const left = side === "Right" ? rect.right : rect.left;
      const top = side === "Bottom" ? rect.bottom : rect.top;
      pdf.line(x(left), y(top), x(horizontal ? rect.right : left), y(horizontal ? top : rect.bottom));
    }
    if (element.tagName === "IMG") {
      const image = element as HTMLImageElement;
      const ratio = Math.min(rect.width / image.naturalWidth, rect.height / image.naturalHeight);
      const width = image.naturalWidth * ratio, height = image.naturalHeight * ratio;
      pdf.addImage(image.src, "PNG", x(rect.left + (rect.width - width) / 2),
        y(rect.top + (rect.height - height) / 2), width * scale, height * scale);
    }
  }
  const walker = doc.createTreeWalker(page, 4 /* SHOW_TEXT */);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim()) continue;
    const parent = node.parentElement!;
    const style = view.getComputedStyle(parent);
    const range = doc.createRange();
    // Range measures the browser's actual wrapped lines, including bilingual cells.
    const lines: { text: string; left: number; right: number; top: number; height: number }[] = [];
    for (let i = 0; i < node.textContent.length; i++) {
      range.setStart(node, i); range.setEnd(node, i + 1);
      const rect = range.getBoundingClientRect();
      if (!rect.height || !rect.width) continue; // collapsed HTML whitespace
      const previous = lines[lines.length - 1];
      if (previous && Math.abs(previous.top - rect.top) < 1) {
        previous.text += node.textContent[i];
        previous.left = Math.min(previous.left, rect.left);
        previous.right = Math.max(previous.right, rect.right);
      } else lines.push({ text: node.textContent[i], left: rect.left, right: rect.right, top: rect.top, height: rect.height });
    }
    pdf.setFont("Payroll", Number(style.fontWeight) >= 600 ? "bold" : "normal");
    pdf.setFontSize(parseFloat(style.fontSize) * scale);
    pdf.setTextColor(...(rgb(style.color) ?? [38, 58, 55]));
    for (const line of lines) {
      const text = line.text.replace(/\s+/g, " ");
      const rtl = style.direction === "rtl";
      const direction = rtl ? "rtl" : "ltr";
      // PDF content streams use visual order. Extraction engines apply Unicode
      // bidi to this Unicode replacement, recovering logical searchable Arabic.
      write(actualText(visualOrder(text, direction)));
      const shaped = visualOrder(pdf.processArabic(text), direction);
      pdf.text(shaped, x(rtl ? line.right : line.left), y(line.top + line.height * .79), {
        align: rtl ? "right" : "left",
        isInputVisual: true, isOutputVisual: true, isInputRtl: false, isOutputRtl: false,
        // Browser has already wrapped this line. Match its width without clipping.
        horizontalScale: (line.right - line.left) * scale / pdf.getTextWidth(shaped),
      });
      write("EMC");
    }
  }
}
