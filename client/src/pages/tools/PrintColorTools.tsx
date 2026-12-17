import { Check, Copy, Droplets, Palette, Plus, Printer, Trash2, Upload } from "lucide-react";
import { useMemo, useState } from "react";
import { extractColors, type ExtractedColor } from "./image-colors";
import { cmykToRgb, fmtNum, hexToRgb, rgbToCmyk, rgbToHex, tx, type SharedBagContext } from "./tools-physics";
import { printToolReport } from "./tools-print";

export type PrintToolId = "colors" | "color-mix" | "ink-usage";

type Props = {
  activeTool: PrintToolId;
  sharedBag: SharedBagContext | null;
};

export default function PrintColorTools({ activeTool, sharedBag }: Props) {
  // ---- 1. Image Color Extractor (CIELAB k-means) ----
  const [imageUrl, setImageUrl] = useState("");
  const [maxColors, setMaxColors] = useState(6);
  const [ignoreWhite, setIgnoreWhite] = useState(true);
  const [extracted, setExtracted] = useState<ExtractedColor[]>([]);
  const [extracting, setExtracting] = useState(false);
  const [copiedHex, setCopiedHex] = useState("");

  const handleImageFile = async (file: File | undefined) => {
    if (!file) return;
    setExtracting(true);
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = String(reader.result || "");
      setImageUrl(dataUrl);
      try {
        const res = await extractColors(dataUrl, maxColors, { ignoreWhite });
        setExtracted(res);
      } catch {
        setExtracted([]);
      } finally {
        setExtracting(false);
      }
    };
    reader.readAsDataURL(file);
  };

  const reExtract = async (nextMax: number, nextIgnore: boolean) => {
    setMaxColors(nextMax);
    setIgnoreWhite(nextIgnore);
    if (!imageUrl) return;
    setExtracting(true);
    try {
      setExtracted(await extractColors(imageUrl, nextMax, { ignoreWhite: nextIgnore }));
    } finally {
      setExtracting(false);
    }
  };

  const copyHex = async (hex: string) => {
    try {
      await navigator.clipboard.writeText(hex);
      setCopiedHex(hex);
      setTimeout(() => setCopiedHex(""), 1400);
    } catch { /* ignore */ }
  };

  // ---- 2. Color Mix Studio (HEX/RGB/CMYK + Multi-Ink Recipe) ----
  const [baseHex, setBaseHex] = useState("#1E6B52");
  const baseRgb = useMemo(() => hexToRgb(baseHex), [baseHex]);
  const baseCmyk = useMemo(() => rgbToCmyk(baseRgb.r, baseRgb.g, baseRgb.b), [baseRgb]);
  const [batchKg, setBatchKg] = useState(10);
  const [inkRecipe, setInkRecipe] = useState([
    { name: "Cyan", hex: "#009FE3", parts: 45 },
    { name: "Yellow", hex: "#FFED00", parts: 35 },
    { name: "Black", hex: "#1D1D1B", parts: 20 },
  ]);

  const mixedResult = useMemo(() => {
    const totalParts = inkRecipe.reduce((s, r) => s + Math.max(0, r.parts), 0) || 1;
    let r = 0, g = 0, b = 0;
    for (const row of inkRecipe) {
      const rgb = hexToRgb(row.hex);
      const w = Math.max(0, row.parts) / totalParts;
      r += rgb.r * w;
      g += rgb.g * w;
      b += rgb.b * w;
    }
    const hex = rgbToHex(r, g, b);
    return {
      hex,
      cmyk: rgbToCmyk(r, g, b),
      totalParts,
      rows: inkRecipe.map((row) => ({
        ...row,
        pct: (Math.max(0, row.parts) / totalParts) * 100,
        kg: (Math.max(0, row.parts) / totalParts) * batchKg,
      })),
    };
  }, [inkRecipe, batchKg]);

  // ---- 3. Ink Usage Calculator ----
  const [bagAreaM2, setBagAreaM2] = useState(sharedBag?.areaM2 ? Number((sharedBag.areaM2 / 2).toFixed(4)) : 0.15);
  const [printFaces, setPrintFaces] = useState(2);
  const [coveragePct, setCoveragePct] = useState(35);
  const [inkGsm, setInkGsm] = useState(2.2); // Flexo default
  const [orderBags, setOrderBags] = useState(50000);
  const [inkPricePerKg, setInkPricePerKg] = useState(28);
  const [wastePct, setWastePct] = useState(12);

  const inkCalc = useMemo(() => {
    const printedAreaPerBagM2 = bagAreaM2 * printFaces * (coveragePct / 100);
    const totalPrintedM2 = printedAreaPerBagM2 * orderBags;
    const netInkKg = (totalPrintedM2 * inkGsm) / 1000;
    const grossInkKg = netInkKg * (1 + wastePct / 100);
    const totalCost = grossInkKg * inkPricePerKg;
    return { printedAreaPerBagM2, totalPrintedM2, netInkKg, grossInkKg, totalCost };
  }, [bagAreaM2, printFaces, coveragePct, inkGsm, orderBags, inkPricePerKg, wastePct]);

  if (activeTool === "color-mix") {
    return (
      <div style={{ display: "grid", gap: 18 }}>
        <div className="notify-panel-head" style={{ paddingInline: 0 }}>
          <div>
            <h3 style={{ display: "inline-flex", alignItems: "center", gap: 7 }}><Palette size={16} />{tx("محول وخلط الألوان (HEX / RGB / CMYK + خلطة الحبر)", "Color Converter & Ink Recipe Mixer")}</h3>
            <small className="cell-sub">{tx("حوّل بين أنظمة الألوان واحسب أوزان خلط الأحبار بالكيلوجرام.", "Convert HEX/RGB/CMYK and compute batch ink weights in kilograms.")}</small>
          </div>
          <button
            type="button"
            className="btn btn-muted"
            onClick={() =>
              void printToolReport({
                title: tx("بطاقة خلطة ألوان الحبر", "Ink Color Mixing Recipe"),
                subtitle: `${tx("اللون الناتج", "Resulting Color")}: ${mixedResult.hex} (C${mixedResult.cmyk.c} M${mixedResult.cmyk.m} Y${mixedResult.cmyk.y} K${mixedResult.cmyk.k})`,
                swatches: [
                  { hex: mixedResult.hex, label: tx("اللون الناتج", "Mixed Color"), detail: `${mixedResult.hex} · ${batchKg} kg` },
                  ...mixedResult.rows.map((r) => ({ hex: r.hex, label: r.name, detail: `${fmtNum(r.pct, 1)}% · ${fmtNum(r.kg, 2)} kg` })),
                ],
                table: {
                  headers: [tx("الحبر", "Ink"), "HEX", tx("الأجزاء", "Parts"), tx("النسبة %", "Ratio %"), tx("الوزن المطلوب (كجم)", "Required Weight (kg)")],
                  rows: mixedResult.rows.map((r) => [r.name, r.hex, String(r.parts), `${fmtNum(r.pct, 1)}%`, `${fmtNum(r.kg, 3)} kg`]),
                },
              })
            }
          >
            <Printer size={15} />
            {tx("طباعة الخلطة", "Print Recipe")}
          </button>
        </div>

        {/* CMYK / HEX quick converter */}
        <div className="integration-record">
          <div className="tools-grid-3">
            <div className="field">
              <label>{tx("اختيار لون / HEX", "Color / HEX")}</label>
              <div style={{ display: "flex", gap: 8 }}>
                <input type="color" value={baseHex} onChange={(e) => setBaseHex(e.target.value.toUpperCase())} style={{ width: 46, padding: 2 }} />
                <input value={baseHex} onChange={(e) => setBaseHex(e.target.value.toUpperCase())} dir="ltr" />
              </div>
            </div>
            <div className="field">
              <label>RGB</label>
              <input readOnly dir="ltr" value={`rgb(${baseRgb.r}, ${baseRgb.g}, ${baseRgb.b})`} />
            </div>
            <div className="field">
              <label>CMYK (%)</label>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 4 }}>
                {(["c", "m", "y", "k"] as const).map((ch) => (
                  <input
                    key={ch}
                    type="number"
                    min={0}
                    max={100}
                    title={ch.toUpperCase()}
                    value={baseCmyk[ch]}
                    onChange={(e) => {
                      const next = { ...baseCmyk, [ch]: Math.max(0, Math.min(100, Number(e.target.value))) };
                      const rgb = cmykToRgb(next.c, next.m, next.y, next.k);
                      setBaseHex(rgbToHex(rgb.r, rgb.g, rgb.b));
                    }}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Multi-ink recipe mixer */}
        <div className="integration-record">
          <div className="notify-panel-head" style={{ paddingInline: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span className="tools-swatch-dot" style={{ background: mixedResult.hex }} />
              <div>
                <strong>{tx("اللون الناتج عن الخلطة", "Mixed Ink Result")}: <code dir="ltr">{mixedResult.hex}</code></strong>
                <small className="cell-sub" style={{ display: "block" }}>CMYK: {mixedResult.cmyk.c}% / {mixedResult.cmyk.m}% / {mixedResult.cmyk.y}% / {mixedResult.cmyk.k}%</small>
              </div>
            </div>
            <div className="notify-toolbar">
              <div className="field">
                <input type="number" step="0.5" min="0.5" value={batchKg} onChange={(e) => setBatchKg(Number(e.target.value))} title={tx("وزن الدفعة (كجم)", "Batch weight (kg)")} style={{ width: 100 }} />
              </div>
              <button type="button" className="btn btn-primary" onClick={() => setInkRecipe((prev) => [...prev, { name: tx("حبر إضافي", "Extra Ink"), hex: "#D62828", parts: 10 }])}>
                <Plus size={14} />{tx("إضافة حبر", "Add Ink")}
              </button>
            </div>
          </div>

          <div className="notify-table-wrap">
            <table className="notify-data-table">
              <thead><tr><th>{tx("اللون", "Color")}</th><th>{tx("اسم الحبر", "Ink Name")}</th><th>{tx("الأجزاء", "Parts")}</th><th>{tx("النسبة", "Ratio")}</th><th>{tx("الوزن (كجم)", "Weight (kg)")}</th><th style={{ width: 46 }} /></tr></thead>
              <tbody>
                {mixedResult.rows.map((row, idx) => (
                  <tr key={idx}>
                    <td><input type="color" value={row.hex} onChange={(e) => setInkRecipe((p) => p.map((x, i) => i === idx ? { ...x, hex: e.target.value.toUpperCase() } : x))} /></td>
                    <td><input value={row.name} onChange={(e) => setInkRecipe((p) => p.map((x, i) => i === idx ? { ...x, name: e.target.value } : x))} /></td>
                    <td><input type="number" min="0" step="1" value={row.parts} onChange={(e) => setInkRecipe((p) => p.map((x, i) => i === idx ? { ...x, parts: Number(e.target.value) } : x))} style={{ width: 80 }} /></td>
                    <td><strong>{fmtNum(row.pct, 1)}%</strong></td>
                    <td><strong>{fmtNum(row.kg, 3)} kg</strong></td>
                    <td>
                      <button type="button" className="btn btn-danger" aria-label={tx("حذف", "Delete")} onClick={() => setInkRecipe((p) => p.filter((_, i) => i !== idx))}><Trash2 size={13} /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  if (activeTool === "ink-usage") {
    return (
      <div style={{ display: "grid", gap: 16 }}>
        <div className="notify-panel-head" style={{ paddingInline: 0 }}>
          <div>
            <h3 style={{ display: "inline-flex", alignItems: "center", gap: 7 }}><Droplets size={16} />{tx("حاسبة استهلاك وتكلفة الحبر", "Ink Consumption & Cost Calculator")}</h3>
            <small className="cell-sub">{tx("تقدير كمية الحبر بالكيلوجرام والتكلفة الإجمالية للطلبية بناءً على مساحة الطباعة ونسبة التغطية.", "Estimate total ink kg and cost from print area, coverage %, and transfer rate.")}</small>
          </div>
          <button
            type="button"
            className="btn btn-muted"
            onClick={() =>
              void printToolReport({
                title: tx("تقدير استهلاك الحبر", "Ink Consumption Estimate"),
                metrics: [
                  { label: tx("الحبر الصافي", "Net Ink"), value: `${fmtNum(inkCalc.netInkKg, 2)} kg` },
                  { label: tx("الحبر الإجمالي (+هالك)", "Gross Ink (+Waste)"), value: `${fmtNum(inkCalc.grossInkKg, 2)} kg`, highlight: true },
                  { label: tx("المساحة المطبوعة", "Total Printed Area"), value: `${fmtNum(inkCalc.totalPrintedM2, 1)} m²` },
                  { label: tx("تكلفة الحبر", "Estimated Ink Cost"), value: `${fmtNum(inkCalc.totalCost, 2)} SAR` },
                ],
                sections: [
                  {
                    heading: tx("معطيات الطباعة", "Printing Parameters"),
                    rows: [
                      [tx("مساحة وجه الكيس", "Single Face Area"), `${bagAreaM2} m²`],
                      [tx("عدد أوجه الطباعة", "Printed Faces"), String(printFaces)],
                      [tx("نسبة تغطية الحبر", "Ink Coverage"), `${coveragePct}%`],
                      [tx("معدل نقل الحبر", "Ink Transfer GSM"), `${inkGsm} g/m²`],
                      [tx("عدد الأكياس", "Order Bags"), fmtNum(orderBags, 0)],
                      [tx("نسبة الهالك والتجهيز", "Setup/Waste %"), `${wastePct}%`],
                      [tx("سعر كيلو الحبر", "Ink Price / kg"), `${inkPricePerKg} SAR`],
                    ],
                  },
                ],
              })
            }
          >
            <Printer size={15} />{tx("طباعة التقدير", "Print Estimate")}
          </button>
        </div>

        <div className="tools-metrics">
          <div className="tools-metric highlight"><span>{tx("الحبر المطلوب (+الهالك)", "Total Ink Required")}</span><strong>{fmtNum(inkCalc.grossInkKg, 2)} kg</strong></div>
          <div className="tools-metric"><span>{tx("الحبر الصافي", "Net Ink")}</span><strong>{fmtNum(inkCalc.netInkKg, 2)} kg</strong></div>
          <div className="tools-metric"><span>{tx("إجمالي المساحة المطبوعة", "Total Printed Area")}</span><strong>{fmtNum(inkCalc.totalPrintedM2, 0)} m²</strong></div>
          <div className="tools-metric"><span>{tx("تكلفة الحبر المقدّرة", "Est. Ink Cost")}</span><strong>{fmtNum(inkCalc.totalCost, 2)} {tx("ر.س", "SAR")}</strong></div>
        </div>

        <div className="tools-grid-3">
          <div className="field"><label>{tx("مساحة وجه الكيس (م²)", "Single Face Area (m²)")}</label><input type="number" step="0.005" min="0.001" value={bagAreaM2} onChange={(e) => setBagAreaM2(Number(e.target.value))} /></div>
          <div className="field">
            <label>{tx("أوجه الطباعة", "Printed Faces")}</label>
            <select value={printFaces} onChange={(e) => setPrintFaces(Number(e.target.value))}>
              <option value={1}>{tx("وجه واحد", "1 Face")}</option>
              <option value={2}>{tx("وجهان", "2 Faces")}</option>
            </select>
          </div>
          <div className="field"><label>{tx("نسبة التغطية (%)", "Coverage (%)")}</label><input type="number" min="1" max="100" value={coveragePct} onChange={(e) => setCoveragePct(Number(e.target.value))} /></div>
          <div className="field">
            <label>{tx("نوع الطباعة (معدل النقل)", "Print Method (GSM)")}</label>
            <select value={String(inkGsm)} onChange={(e) => setInkGsm(Number(e.target.value))}>
              <option value="1.8">{tx("فلكسو خفيف (1.8 g/m²)", "Light Flexo (1.8 g/m²)")}</option>
              <option value="2.2">{tx("فلكسو قياسي (2.2 g/m²)", "Standard Flexo (2.2 g/m²)")}</option>
              <option value="3.0">{tx("فلكسو ثقيل / أبيض أساس (3.0 g/m²)", "Heavy Flexo / White Base (3.0 g/m²)")}</option>
              <option value="3.8">{tx("روتوغرافيور (3.8 g/m²)", "Rotogravure (3.8 g/m²)")}</option>
            </select>
          </div>
          <div className="field"><label>{tx("عدد الأكياس بالطلبية", "Order Quantity (bags)")}</label><input type="number" step="1000" min="100" value={orderBags} onChange={(e) => setOrderBags(Number(e.target.value))} /></div>
          <div className="field"><label>{tx("نسبة الهالك (%)", "Waste / Setup (%)")}</label><input type="number" min="0" max="50" value={wastePct} onChange={(e) => setWastePct(Number(e.target.value))} /></div>
          <div className="field"><label>{tx("سعر كيلو الحبر (ر.س)", "Ink Price (SAR/kg)")}</label><input type="number" step="0.5" min="0" value={inkPricePerKg} onChange={(e) => setInkPricePerKg(Number(e.target.value))} /></div>
        </div>
      </div>
    );
  }

  // Default: Image Color Extractor
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className="notify-panel-head" style={{ paddingInline: 0 }}>
        <div>
          <h3 style={{ display: "inline-flex", alignItems: "center", gap: 7 }}><Palette size={16} />{tx("استخراج ألوان الطباعة من تصميم الكيس (CIELAB)", "Artwork Ink Color Extractor (CIELAB)")}</h3>
          <small className="cell-sub">{tx("تجميع إدراكي في فضاء CIELAB مع تجاهل خلفية الكيس البيضاء تلقائياً والاحتفاظ بالأسود كحبر طباعة.", "Perceptual CIELAB clustering ignoring white bag background by default while preserving black ink.")}</small>
        </div>
        {extracted.length > 0 && (
          <button
            type="button"
            className="btn btn-muted"
            onClick={() =>
              void printToolReport({
                title: tx("بطاقة ألوان التصميم المستخرجة", "Extracted Artwork Ink Palette"),
                swatches: extracted.map((c) => {
                  const rgb = hexToRgb(c.hex);
                  const cmyk = rgbToCmyk(rgb.r, rgb.g, rgb.b);
                  return {
                    hex: c.hex,
                    label: `${c.hex} (${fmtNum(c.percentage, 1)}%)`,
                    detail: `CMYK ${cmyk.c}/${cmyk.m}/${cmyk.y}/${cmyk.k}`,
                  };
                }),
              })
            }
          >
            <Printer size={15} />{tx("طباعة الألوان", "Print Palette")}
          </button>
        )}
      </div>

      <div className="notify-toolbar">
        <label className="btn btn-primary" style={{ cursor: "pointer" }}>
          <Upload size={15} />
          {tx("رفع صورة التصميم", "Upload Artwork")}
          <input type="file" accept="image/*" hidden onChange={(e) => void handleImageFile(e.target.files?.[0])} />
        </label>
        <div className="field">
          <select value={maxColors} onChange={(e) => void reExtract(Number(e.target.value), ignoreWhite)} aria-label={tx("عدد الألوان", "Max colors")}>
            {[3, 4, 5, 6, 8, 10].map((n) => <option key={n} value={n}>{n} {tx("ألوان", "colors")}</option>)}
          </select>
        </div>
        <label className="check-row">
          <input type="checkbox" checked={ignoreWhite} onChange={(e) => void reExtract(maxColors, e.target.checked)} />
          {tx("تجاهل الخلفية البيضاء", "Ignore white background")}
        </label>
      </div>

      {imageUrl && (
        <div style={{ display: "grid", gridTemplateColumns: "minmax(180px, 260px) 1fr", gap: 16, alignItems: "start" }}>
          <img src={imageUrl} alt="Artwork" style={{ width: "100%", borderRadius: 8, border: "1px solid var(--tp-line)", background: "#fff" }} />
          <div>
            {extracting ? (
              <div className="notify-note">{tx("جارٍ تحليل الألوان…", "Analyzing artwork colors…")}</div>
            ) : (
              <div className="tools-swatch-grid">
                {extracted.map((c) => {
                  const rgb = hexToRgb(c.hex);
                  const cmyk = rgbToCmyk(rgb.r, rgb.g, rgb.b);
                  return (
                    <div className="tools-swatch-card" key={c.hex}>
                      <span className="tools-swatch-dot" style={{ background: c.hex }} />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <strong dir="ltr">{c.hex} · {fmtNum(c.percentage, 1)}%</strong>
                        <small className="cell-sub" style={{ display: "block" }}>CMYK {cmyk.c}/{cmyk.m}/{cmyk.y}/{cmyk.k}</small>
                      </div>
                      <button type="button" className="btn btn-plain" title={tx("نسخ HEX", "Copy HEX")} onClick={() => void copyHex(c.hex)}>
                        {copiedHex === c.hex ? <Check size={14} /> : <Copy size={14} />}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
