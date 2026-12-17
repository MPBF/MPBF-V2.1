import JsBarcode from "jsbarcode";
import QRCode from "qrcode";
import { Barcode, Download, Printer, QrCode, Wand2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { computeEan13CheckDigit, tx } from "./tools-physics";
import { printBarcodeLabels, type LabelPreset } from "./tools-print";

type BarcodeFormat = "CODE128" | "EAN13" | "EAN8" | "UPC" | "CODE39" | "ITF14" | "CODABAR" | "QR";
type BatchMode = "single" | "sequence" | "list";

function validateCode(format: BarcodeFormat, raw: string): { valid: boolean; normalized: string; hint?: string } {
  const value = raw.trim();
  if (!value) return { valid: false, normalized: "", hint: tx("أدخل قيمة للباركود.", "Enter a barcode value.") };
  if (format === "QR" || format === "CODE128") return { valid: true, normalized: value };
  if (format === "EAN13") {
    if (/^\d{12}$/.test(value)) {
      return { valid: true, normalized: value + computeEan13CheckDigit(value), hint: tx("تم احتساب رقم التحقق الـ 13 تلقائياً.", "Auto-calculated 13th check digit.") };
    }
    if (/^\d{13}$/.test(value)) return { valid: true, normalized: value };
    return { valid: false, normalized: value, hint: tx("EAN-13 يتطلب 12 أو 13 رقماً.", "EAN-13 requires 12 or 13 digits.") };
  }
  if (format === "EAN8") {
    return /^\d{7,8}$/.test(value) ? { valid: true, normalized: value } : { valid: false, normalized: value, hint: tx("EAN-8 يتطلب 7 أو 8 أرقام.", "EAN-8 requires 7 or 8 digits.") };
  }
  if (format === "UPC") {
    return /^\d{11,12}$/.test(value) ? { valid: true, normalized: value } : { valid: false, normalized: value, hint: tx("UPC-A يتطلب 11 أو 12 رقماً.", "UPC-A requires 11 or 12 digits.") };
  }
  if (format === "ITF14") {
    return /^\d{13,14}$/.test(value) ? { valid: true, normalized: value } : { valid: false, normalized: value, hint: tx("ITF-14 يتطلب 13 أو 14 رقماً.", "ITF-14 requires 13 or 14 digits.") };
  }
  if (format === "CODE39") {
    return /^[0-9A-Z\-.\s$/+%]+$/.test(value.toUpperCase())
      ? { valid: true, normalized: value.toUpperCase() }
      : { valid: false, normalized: value, hint: tx("CODE39 يقبل أحرف إنجليزية كبيرة وأرقام فقط.", "CODE39 accepts uppercase letters and digits.") };
  }
  return { valid: true, normalized: value };
}

export default function BarcodeStudioTool() {
  const [format, setFormat] = useState<BarcodeFormat>("CODE128");
  const [mode, setMode] = useState<BatchMode>("single");
  const [value, setValue] = useState("MPBF-2026-1001");
  const [seqPrefix, setSeqPrefix] = useState("MPBF-");
  const [seqStart, setSeqStart] = useState(1001);
  const [seqCount, setSeqCount] = useState(6);
  const [listInput, setListInput] = useState("MPBF-1001\nMPBF-1002\nMPBF-1003");

  // Label designer fields
  const [labelTitle, setLabelTitle] = useState(tx("رول فيلم HDPE عالي الكثافة", "HDPE Film Roll"));
  const [labelSubtitle, setLabelSubtitle] = useState(tx("30×50 سم · 25 ميكرون", "30×50 cm · 25 µm"));
  const [labelMeta, setLabelMeta] = useState(tx("الوزن: 25 كجم · دفعة #2026", "Weight: 25 kg · Batch #2026"));
  const [includeBranding, setIncludeBranding] = useState(true);
  const [printPreset, setPrintPreset] = useState<LabelPreset>("a4_3x8");

  // Visual options
  const [barWidth, setBarWidth] = useState(2);
  const [barHeight, setBarHeight] = useState(68);
  const [showText, setShowText] = useState(true);
  const [fgColor, setFgColor] = useState("#111111");
  const [bgColor, setBgColor] = useState("#FFFFFF");

  const svgRef = useRef<SVGSVGElement | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [renderError, setRenderError] = useState("");

  const codesToGenerate = useMemo(() => {
    if (mode === "single") return [value];
    if (mode === "sequence") {
      const count = Math.max(1, Math.min(60, seqCount));
      return Array.from({ length: count }, (_, i) => `${seqPrefix}${seqStart + i}`);
    }
    return listInput
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 60);
  }, [mode, value, seqPrefix, seqStart, seqCount, listInput]);

  const previewValidation = useMemo(() => validateCode(format, codesToGenerate[0] || ""), [format, codesToGenerate]);

  useEffect(() => {
    setRenderError("");
    if (!previewValidation.valid) {
      setQrDataUrl("");
      return;
    }
    if (format === "QR") {
      void QRCode.toDataURL(previewValidation.normalized, {
        width: 220,
        margin: 1,
        color: { dark: fgColor, light: bgColor },
      })
        .then(setQrDataUrl)
        .catch((e) => setRenderError((e as Error).message));
    } else if (svgRef.current) {
      try {
        JsBarcode(svgRef.current, previewValidation.normalized, {
          format,
          width: barWidth,
          height: barHeight,
          displayValue: showText,
          lineColor: fgColor,
          background: bgColor,
          margin: 8,
          fontSize: 13,
        });
      } catch (e) {
        setRenderError((e as Error).message);
      }
    }
  }, [format, previewValidation, barWidth, barHeight, showText, fgColor, bgColor]);

  const downloadSvg = () => {
    if (format === "QR" || !svgRef.current) return;
    const xml = new XMLSerializer().serializeToString(svgRef.current);
    const blob = new Blob([xml], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${previewValidation.normalized || "barcode"}.svg`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const downloadPng = () => {
    if (format === "QR" && qrDataUrl) {
      const a = document.createElement("a");
      a.href = qrDataUrl;
      a.download = `${previewValidation.normalized || "qrcode"}.png`;
      a.click();
      return;
    }
    if (!svgRef.current) return;
    const xml = new XMLSerializer().serializeToString(svgRef.current);
    const img = new Image();
    const svgBlob = new Blob([xml], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(svgBlob);
    img.onload = () => {
      const scale = 3; // Crisp 300 DPI export
      const canvas = document.createElement("canvas");
      canvas.width = img.width * scale;
      canvas.height = img.height * scale;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.fillStyle = bgColor;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.scale(scale, scale);
        ctx.drawImage(img, 0, 0);
        const a = document.createElement("a");
        a.href = canvas.toDataURL("image/png");
        a.download = `${previewValidation.normalized || "barcode"}.png`;
        a.click();
      }
      URL.revokeObjectURL(url);
    };
    img.src = url;
  };

  const handlePrintLabels = async () => {
    const renderedLabels: { code: string; title?: string; subtitle?: string; meta?: string; svgOrImgHtml: string }[] = [];
    for (const raw of codesToGenerate) {
      const v = validateCode(format, raw);
      if (!v.valid) continue;
      if (format === "QR") {
        const dataUrl = await QRCode.toDataURL(v.normalized, {
          width: 180,
          margin: 1,
          color: { dark: fgColor, light: bgColor },
        });
        renderedLabels.push({
          code: v.normalized,
          title: labelTitle || undefined,
          subtitle: labelSubtitle || undefined,
          meta: labelMeta || v.normalized,
          svgOrImgHtml: `<img src="${dataUrl}" alt="${v.normalized}" style="width:120px;height:120px" />`,
        });
      } else {
        const tempSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        try {
          JsBarcode(tempSvg, v.normalized, {
            format,
            width: barWidth,
            height: barHeight,
            displayValue: showText,
            lineColor: fgColor,
            background: bgColor,
            margin: 4,
            fontSize: 12,
          });
          renderedLabels.push({
            code: v.normalized,
            title: labelTitle || undefined,
            subtitle: labelSubtitle || undefined,
            meta: labelMeta || undefined,
            svgOrImgHtml: new XMLSerializer().serializeToString(tempSvg),
          });
        } catch { /* skip invalid code in batch */ }
      }
    }
    if (!renderedLabels.length) return;
    await printBarcodeLabels({
      preset: printPreset,
      includeBranding,
      labels: renderedLabels,
    });
  };

  return (
    <div style={{ display: "grid", gap: 18 }}>
      <div className="notify-panel-head" style={{ paddingInline: 0 }}>
        <div>
          <h3 style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
            {format === "QR" ? <QrCode size={16} /> : <Barcode size={16} />}
            {tx("استوديو الباركود وـ QR والملصقات الاحترافي", "Professional Barcode, QR & Label Studio")}
          </h3>
          <small className="cell-sub">
            {tx("يدعم 1D (CODE128, EAN-13, UPC, ITF-14...) و2D QR والتوليد التسلسلي والطباعة على Zebra 4×6 أو ورق A4 بشعار المصنع.", "Supports 1D & 2D QR codes, sequential batches, SVG/PNG export, and Zebra/A4 factory-branded printing.")}
          </small>
        </div>
        <div className="notify-toolbar">
          {format !== "QR" && (
            <button type="button" className="btn btn-muted" disabled={!previewValidation.valid} onClick={downloadSvg} title={tx("تحميل SVG", "Download SVG")}>
              <Download size={14} />SVG
            </button>
          )}
          <button type="button" className="btn btn-muted" disabled={!previewValidation.valid} onClick={downloadPng} title={tx("تحميل PNG عالي الدقة", "Download HD PNG")}>
            <Download size={14} />PNG
          </button>
          <button type="button" className="btn btn-primary" disabled={!previewValidation.valid} onClick={() => void handlePrintLabels()}>
            <Printer size={15} />
            {tx(`طباعة (${codesToGenerate.length})`, `Print (${codesToGenerate.length})`)}
          </button>
        </div>
      </div>

      <div className="tools-grid">
        {/* Left: Controls */}
        <div style={{ display: "grid", gap: 12 }}>
          <div className="tools-grid">
            <div className="field">
              <label>{tx("نوع الباركود", "Format")}</label>
              <select value={format} onChange={(e) => setFormat(e.target.value as BarcodeFormat)}>
                <option value="CODE128">CODE 128 ({tx("الأكثر شيوعاً", "Standard")})</option>
                <option value="QR">QR Code (2D)</option>
                <option value="EAN13">EAN-13 ({tx("تجزئة + تحقق تلقائي", "Retail + Auto Check")})</option>
                <option value="EAN8">EAN-8</option>
                <option value="UPC">UPC-A</option>
                <option value="CODE39">CODE 39 ({tx("صناعي", "Industrial")})</option>
                <option value="ITF14">ITF-14 ({tx("كراتين وشحن", "Cartons / Shipping")})</option>
                <option value="CODABAR">CODABAR</option>
              </select>
            </div>
            <div className="field">
              <label>{tx("وضع التوليد", "Generation Mode")}</label>
              <select value={mode} onChange={(e) => setMode(e.target.value as BatchMode)}>
                <option value="single">{tx("ملصق واحد", "Single Label")}</option>
                <option value="sequence">{tx("سلسلة أرقام متسلسلة", "Sequential Batch")}</option>
                <option value="list">{tx("قائمة متعددة (سطر لكل كود)", "Multi-line List")}</option>
              </select>
            </div>
          </div>

          {mode === "single" && (
            <div className="field">
              <label>{tx("قيمة الكود", "Code Value")}</label>
              <div style={{ display: "flex", gap: 6 }}>
                <input dir="ltr" value={value} onChange={(e) => setValue(e.target.value)} style={{ flex: 1 }} />
                {format === "EAN13" && (
                  <button
                    type="button"
                    className="btn btn-muted"
                    title={tx("توليد EAN-13 تجريبي", "Generate sample EAN-13")}
                    onClick={() => {
                      const d12 = "628100" + String(Math.floor(100000 + Math.random() * 899999));
                      setValue(d12 + computeEan13CheckDigit(d12));
                    }}
                  >
                    <Wand2 size={14} />
                  </button>
                )}
              </div>
              {previewValidation.hint && <small className="cell-sub">{previewValidation.hint}</small>}
            </div>
          )}

          {mode === "sequence" && (
            <div className="tools-grid-3">
              <div className="field"><label>{tx("البادئة", "Prefix")}</label><input dir="ltr" value={seqPrefix} onChange={(e) => setSeqPrefix(e.target.value)} /></div>
              <div className="field"><label>{tx("رقم البداية", "Start #")}</label><input type="number" value={seqStart} onChange={(e) => setSeqStart(Number(e.target.value))} /></div>
              <div className="field"><label>{tx("العدد (حتى 60)", "Count (max 60)")}</label><input type="number" min={1} max={60} value={seqCount} onChange={(e) => setSeqCount(Number(e.target.value))} /></div>
            </div>
          )}

          {mode === "list" && (
            <div className="field">
              <label>{tx("قائمة الأكواد (كود في كل سطر)", "Codes List (one per line)")}</label>
              <textarea rows={4} dir="ltr" value={listInput} onChange={(e) => setListInput(e.target.value)} />
            </div>
          )}

          <div className="tools-grid">
            <div className="field"><label>{tx("عنوان الملصق (الصنف)", "Label Title")}</label><input value={labelTitle} onChange={(e) => setLabelTitle(e.target.value)} /></div>
            <div className="field"><label>{tx("سطر فرعي (المقاس/العميل)", "Subtitle")}</label><input value={labelSubtitle} onChange={(e) => setLabelSubtitle(e.target.value)} /></div>
            <div className="field"><label>{tx("تفاصيل سفلية (الوزن/الدفعة)", "Bottom Meta")}</label><input value={labelMeta} onChange={(e) => setLabelMeta(e.target.value)} /></div>
            <div className="field">
              <label>{tx("مقاس قالب الطباعة", "Print Layout Preset")}</label>
              <select value={printPreset} onChange={(e) => setPrintPreset(e.target.value as LabelPreset)}>
                <option value="zebra_4x6">{tx("Zebra 4×6 بوصة (رولات المصنع)", "Zebra 4×6 in Portrait")}</option>
                <option value="thermal_100x50">{tx("حراري 100×50 مم", "Thermal 100×50 mm")}</option>
                <option value="thermal_50x30">{tx("حراري صغير 50×30 مم", "Thermal 50×30 mm")}</option>
                <option value="a4_3x8">{tx("ورق A4 — 24 ملصق (3×8)", "A4 Sheet — 24 Labels (3×8)")}</option>
                <option value="a4_2x5">{tx("ورق A4 — 10 ملصقات (2×5)", "A4 Sheet — 10 Labels (2×5)")}</option>
              </select>
            </div>
          </div>

          <div className="tools-grid-3">
            {format !== "QR" && (
              <>
                <div className="field">
                  <label>{tx("عرض الخط", "Bar Width")}</label>
                  <select value={barWidth} onChange={(e) => setBarWidth(Number(e.target.value))}>
                    <option value={1.5}>1.5</option><option value={2}>2.0</option><option value={2.5}>2.5</option><option value={3}>3.0</option>
                  </select>
                </div>
                <div className="field">
                  <label>{tx("الارتفاع", "Height")}</label>
                  <select value={barHeight} onChange={(e) => setBarHeight(Number(e.target.value))}>
                    <option value={48}>48px</option><option value={68}>68px</option><option value={90}>90px</option><option value={120}>120px</option>
                  </select>
                </div>
              </>
            )}
            <div className="field">
              <label>{tx("الألوان", "Colors")}</label>
              <div style={{ display: "flex", gap: 6 }}>
                <input type="color" value={fgColor} onChange={(e) => setFgColor(e.target.value)} title={tx("لون الكود", "Code color")} />
                <input type="color" value={bgColor} onChange={(e) => setBgColor(e.target.value)} title={tx("لون الخلفية", "Background")} />
              </div>
            </div>
          </div>

          <div className="notify-toolbar">
            <label className="check-row"><input type="checkbox" checked={includeBranding} onChange={(e) => setIncludeBranding(e.target.checked)} />{tx("تضمين شعار واسم المصنع", "Include factory logo & name")}</label>
            {format !== "QR" && (
              <label className="check-row"><input type="checkbox" checked={showText} onChange={(e) => setShowText(e.target.checked)} />{tx("إظهار النص أسفل الخطوط", "Show readable text")}</label>
            )}
          </div>
        </div>

        {/* Right: Live Label Preview */}
        <div className="tools-barcode-stage">
          <div className="tools-label-preview" style={{ background: bgColor }}>
            {includeBranding && <small style={{ display: "block", fontWeight: 700, color: "#28594d", marginBottom: 4 }}>{tx("شعار واسم المصنع (تلقائي عند الطباعة)", "Factory Logo & Name (auto on print)")}</small>}
            {labelTitle && <div style={{ fontWeight: 800, fontSize: 13 }}>{labelTitle}</div>}
            {labelSubtitle && <div style={{ fontSize: 11, color: "#555", marginBottom: 6 }}>{labelSubtitle}</div>}
            {renderError ? (
              <div className="error">{renderError}</div>
            ) : !previewValidation.valid ? (
              <div className="notify-note warning">{previewValidation.hint}</div>
            ) : format === "QR" ? (
              qrDataUrl ? <img src={qrDataUrl} alt={previewValidation.normalized} style={{ width: 170, height: 170 }} /> : null
            ) : (
              <svg ref={svgRef} style={{ maxWidth: "100%", height: "auto" }} />
            )}
            {labelMeta && <div style={{ fontSize: 11, color: "#333", marginTop: 6 }}>{labelMeta}</div>}
          </div>
          {codesToGenerate.length > 1 && (
            <small className="cell-sub" style={{ marginTop: 10 }}>
              {tx(`المعاينة لأول ملصق — سيُطبع ${codesToGenerate.length} ملصقاً متسلسلاً.`, `Previewing first label — ${codesToGenerate.length} labels will print.`)}
            </small>
          )}
        </div>
      </div>
    </div>
  );
}
