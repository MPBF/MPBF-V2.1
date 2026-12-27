import i18n from "../../i18n";
import { BAG_LABELS, RESIN_LABELS, hasHandleCut, weigh, type Design, type StudioConfig } from "../../../../shared/studio";
import { api } from "../../lib/app-api";
import { loadReportBranding } from "../../lib/report-branding";
import { flatDiagram, num, pick, renderPrint, tx } from "./util";

const escape = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The artwork on its film colour, limited to the face itself. */
function onFilm(canvas: HTMLCanvasElement, color: string) {
  const context = canvas.getContext("2d")!;
  context.globalCompositeOperation = "destination-over";
  context.fillStyle = color;
  context.fillRect(0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
}

/** Fixed A4 proof template for one saved version. */
export async function printProof(proof: {
  design: Design; config: StudioConfig; name: string; customer: string; project: number; version: number; snapshot: string | null; approval: string; grams: number;
}) {
  const popup = window.open("", "_blank");
  if (!popup) throw new Error(tx("اسمح بالنوافذ المنبثقة للطباعة.", "Allow pop-ups to print."));
  popup.opener = null;
  try {
    const d = proof.design, language = i18n.language === "en" ? "en" : "ar";
    const [brand, profile] = await Promise.all([loadReportBranding(language), api("/company-profile").catch(() => null)]);
    const weight = weigh(d, proof.config);
    const faces = await Promise.all((["front", "back"] as const).map(async side =>
      d[side].length ? onFilm(await renderPrint(d, d[side], d.whiteBase, 900), d.color) : ""));
    const rows: [string, string][] = [
      [tx("العميل", "Customer"), proof.customer || "—"],
      [tx("النوع", "Type"), pick(BAG_LABELS[d.type])], [tx("الخامة", "Material"), pick(RESIN_LABELS[d.resin])],
      [tx("العرض × الطول (سم)", "Width × length (cm)"), `${d.width} × ${d.length}`],
      [tx("الثنيات: يمين / يسار / أسفل (سم)", "Gussets: right / left / bottom (cm)"), `${d.gussetRight} / ${d.gussetLeft} / ${d.gussetBottom}`],
      [tx("سماكة الطبقة (ميكرون)", "Layer thickness (µm)"), String(d.thickness)],
      ...(hasHandleCut(d.type) ? [[tx("الفتحة: عرض × عمق (سم)", "Cut-out: width × depth (cm)"), `${d.cutWidth} × ${d.cutDepth}`] as [string, string]] : []),
      [tx("لون الخامة", "Film colour"), d.color],
      [tx("الطباعة", "Printing"), [d.front.length && tx("أمامي", "front"), d.back.length && tx("خلفي", "back")].filter(Boolean).join(" + ") || tx("بدون", "None")],
      [tx("وزن الكيس الصافي (جم)", "Net bag weight (g)"), num(proof.grams)],
      [tx("الكثافة المفترضة", "Assumed density"), `${weight.density} g/cm³`],
      [tx("الإصدار", "Version"), `#${proof.project} / ${proof.version}`], [tx("الاعتماد", "Approval"), proof.approval],
    ];
    popup.document.open();
    popup.document.write(`<!doctype html><html lang="${language}" dir="${language === "en" ? "ltr" : "rtl"}"><head><meta charset="utf-8"><title>${escape(proof.name)}</title><style>
@page{size:A4 portrait;margin:10mm}*{box-sizing:border-box}body{margin:0;font:11px Arial,sans-serif;color:#14241f}
header{display:flex;gap:12px;align-items:center;border-bottom:2px solid #28644e;padding-bottom:6px}header img{width:56px;height:56px;object-fit:contain}
header b{display:block;font-size:14px}h1{font-size:15px;margin:8px 0}table{width:100%;border-collapse:collapse}td{border:1px solid #bbb;padding:3px 6px}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px}figure{margin:0;border:1px solid #bbb;padding:4px;text-align:center;break-inside:avoid;height:75mm;display:flex;flex-direction:column}
figure>div,figure>img{flex:1;min-height:0;width:100%;object-fit:contain}footer{margin-top:8px;font-size:9px;color:#555}
</style></head><body><header><img src="${brand.logoSrc}" alt=""><div><b>${escape(brand.companyNameAr)}</b><span>${escape(brand.companyNameEn)}</span><br>
<small>${[profile?.address, profile?.phone, profile?.email].filter(Boolean).map(escape).join(" · ")}</small></div></header>
<h1>${tx("بروفة تصميم", "Design proof")}: ${escape(proof.name)}</h1>
<table>${rows.map(([label, value]) => `<tr><td><b>${escape(label)}</b></td><td><bdi>${escape(value)}</bdi></td></tr>`).join("")}</table>
<div class="grid">${proof.snapshot ? `<figure><img src="${escape(proof.snapshot)}" alt=""><figcaption>${tx("المجسم", "3D view")}</figcaption></figure>` : ""}
<figure><div>${flatDiagram(d)}</div><figcaption>${tx("المخطط المسطح (سم)", "Flat diagram (cm)")}</figcaption></figure>
${faces.map((src, i) => src ? `<figure><img src="${src}" alt=""><figcaption>${i ? tx("الوجه الخلفي", "Back") : tx("الوجه الأمامي", "Front")}</figcaption></figure>` : "").join("")}</div>
<footer>${tx("معاينة تقريبية: لا تضمن تطابق اللون أو الملمس، وليست ملف طباعة فلكسو. الوزن لا يشمل الحبر والإضافات والهدر.",
      "Approximate preview: colour and texture are not guaranteed and this is not a flexo file. Weight excludes ink, additives and waste.")}</footer></body></html>`);
    popup.document.close();
    await Promise.all([...popup.document.images].map(image => image.decode().catch(() => {})));
    popup.focus();
    popup.print();
  } catch (error) {
    popup.close();
    throw error;
  }
}
