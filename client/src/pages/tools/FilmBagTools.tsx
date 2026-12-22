import { Calculator, Layers, Printer, Ruler, Save, Search, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../../lib/app-api";
import {
  BAG_TYPE_OPTIONS,
  bagTypeLabel,
  bagTypeUsesGusset,
  computeBagWeight,
  fmtNum,
  isRollType,
  MATERIAL_DENSITIES,
  migrateLegacyBagType,
  tx,
  type BagType,
  type SharedBagContext,
} from "./tools-physics";
import { printToolReport } from "./tools-print";
import BagModelPreview from "./BagModelPreview";

export type FilmToolId = "bag-weight" | "roll" | "thickness";

type BagWeightRecord = {
  id: number;
  bag_type: string;
  width_cm: string;
  length_cm: string;
  side_gusset_cm: string;
  thickness_micron: string;
  layers: number;
  density: string;
  grams_per_bag: string;
  bags_per_kg: string;
  area_m2: string;
  notes?: string | null;
  created_at: string;
};

type Props = {
  activeTool: FilmToolId;
  onShareBag: (ctx: SharedBagContext) => void;
};

export default function FilmBagTools({ activeTool, onShareBag }: Props) {
  // ---- 1. Bag Weight Calculator ----
  const [bagType, setBagType] = useState<BagType>("hanger");
  const [widthCm, setWidthCm] = useState(30);
  const [lengthCm, setLengthCm] = useState(50);
  const [gussetCm, setGussetCm] = useState(14);
  const [thicknessMicron, setThicknessMicron] = useState(25);
  const [materialId, setMaterialId] = useState<string>("hdpe");
  const [density, setDensity] = useState(0.955);
  const [notes, setNotes] = useState("");
  const [records, setRecords] = useState<BagWeightRecord[]>([]);
  const [saving, setSaving] = useState(false);
  const [recSearch, setRecSearch] = useState("");
  const [recTypeFilter, setRecTypeFilter] = useState("all");
  const [selectedRecs, setSelectedRecs] = useState<number[]>([]);
  const [statusMsg, setStatusMsg] = useState("");

  const calc = useMemo(
    () =>
      computeBagWeight({
        bagType,
        widthCm,
        lengthCm,
        sideGussetCm: gussetCm,
        thicknessMicron,
        density,
      }),
    [bagType, widthCm, lengthCm, gussetCm, thicknessMicron, density],
  );

  useEffect(() => {
    onShareBag({
      gramsPerBag: calc.sharedGramsForCost,
      areaM2: calc.areaM2,
      widthCm,
      lengthCm: calc.isRoll ? 100 : lengthCm,
      thicknessMicron,
      bagType,
    });
  }, [calc.sharedGramsForCost, calc.areaM2, calc.isRoll, widthCm, lengthCm, thicknessMicron, bagType, onShareBag]);

  const loadRecords = useCallback(async () => {
    try {
      const rows = await api("/bag-weight-records");
      setRecords(Array.isArray(rows) ? rows : []);
    } catch { /* silent */ }
  }, []);

  useEffect(() => {
    if (activeTool === "bag-weight") void loadRecords();
  }, [activeTool, loadRecords]);

  const handleBagTypeChange = (next: BagType) => {
    setBagType(next);
    if (next === "trash") {
      setMaterialId("trash_caco3");
      setDensity(1.15);
    } else if (materialId === "trash_caco3") {
      setMaterialId("hdpe");
      setDensity(0.955);
    }
  };

  const handleMaterialChange = (id: string) => {
    setMaterialId(id);
    const found = MATERIAL_DENSITIES.find((m) => m.id === id);
    if (found) setDensity(found.density);
  };

  const saveRecord = async () => {
    if (calc.gramsPerUnit <= 0) return;
    setSaving(true);
    setStatusMsg("");
    try {
      await api("/bag-weight-records", {
        method: "POST",
        body: JSON.stringify({
          bag_type: bagType,
          width_cm: widthCm,
          length_cm: calc.isRoll ? 100 : lengthCm,
          side_gusset_cm: bagTypeUsesGusset(bagType) ? gussetCm : 0,
          thickness_micron: thicknessMicron,
          layers: calc.layers,
          density,
          grams_per_bag: Number(calc.gramsPerUnit.toFixed(4)),
          bags_per_kg: Number(calc.unitsPerKg.toFixed(2)),
          area_m2: Number(calc.areaM2.toFixed(4)),
          notes: notes.trim() || null,
        }),
      });
      setNotes("");
      setStatusMsg(tx("تم حفظ الحساب في السجل.", "Calculation saved to history."));
      await loadRecords();
    } catch (e) {
      setStatusMsg((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const deleteRecord = async (id: number) => {
    try {
      await api(`/bag-weight-records/${id}`, { method: "DELETE" });
      setSelectedRecs((prev) => prev.filter((x) => x !== id));
      await loadRecords();
    } catch { /* ignore */ }
  };

  const filteredRecords = useMemo(() => {
    const q = recSearch.trim().toLowerCase();
    return records.filter((r) => {
      const normType = migrateLegacyBagType(r.bag_type);
      if (recTypeFilter !== "all" && normType !== recTypeFilter) return false;
      if (!q) return true;
      return (
        bagTypeLabel(normType).toLowerCase().includes(q) ||
        String(r.width_cm).includes(q) ||
        String(r.length_cm).includes(q) ||
        (r.notes || "").toLowerCase().includes(q)
      );
    });
  }, [records, recSearch, recTypeFilter]);

  const printBagCalculation = () =>
    printToolReport({
      title: tx("تقرير حساب وزن الكيس / الرول", "Bag / Roll Weight Specification"),
      subtitle: bagTypeLabel(bagType),
      metrics: [
        { label: calc.isRoll ? tx("الوزن / متر", "Weight / m") : tx("وزن الكيس", "Bag Weight"), value: `${fmtNum(calc.gramsPerUnit, 3)} ${tx("جم", "g")}`, highlight: true },
        { label: calc.isRoll ? tx("الأمتار / كجم", "Meters / kg") : tx("الأكياس / كجم", "Bags / kg"), value: fmtNum(calc.unitsPerKg, 1) },
        { label: tx("المساحة الصافية", "Net Area"), value: `${fmtNum(calc.areaM2, 4)} m²` },
        { label: tx("عدد الطبقات", "Layers"), value: String(calc.layers) },
      ],
      sections: [
        {
          heading: tx("المدخلات الفيزيائية", "Physical Parameters"),
          rows: [
            [tx("نوع المنتج", "Product Type"), bagTypeLabel(bagType)],
            [tx("العرض", "Width"), `${widthCm} cm`],
            [tx("الطول", "Length"), calc.isRoll ? tx("100 سم (لكل متر طولي)", "100 cm (per linear meter)") : `${lengthCm} cm`],
            [tx("الدخلة الجانبية", "Side Gusset"), bagTypeUsesGusset(bagType) ? `${gussetCm} cm` : "—"],
            [tx("ارتفاع العلاقي التلقائي", "Auto Hanger Height"), bagType === "hanger" ? `${calc.hangerHeightCm} cm` : "—"],
            [tx("السماكة", "Thickness"), `${thicknessMicron} µm`],
            [tx("الكثافة", "Density"), `${density} g/cm³`],
          ],
        },
      ],
      notes: notes || undefined,
    });

  const printHistoryTable = () => {
    const rows = (selectedRecs.length ? filteredRecords.filter((r) => selectedRecs.includes(r.id)) : filteredRecords).map((r) => {
      const nt = migrateLegacyBagType(r.bag_type);
      const roll = isRollType(nt);
      return [
        bagTypeLabel(nt),
        `${r.width_cm}×${r.length_cm}${Number(r.side_gusset_cm) > 0 ? `+${r.side_gusset_cm}` : ""} cm`,
        `${r.thickness_micron} µm`,
        String(r.density),
        `${fmtNum(Number(r.grams_per_bag), 3)} ${roll ? "g/m" : "g"}`,
        `${fmtNum(Number(r.bags_per_kg), 1)} ${roll ? "m/kg" : "pcs/kg"}`,
        r.notes || "—",
      ];
    });
    return printToolReport({
      title: tx("سجل حسابات وزن الأكياس", "Bag Weight Records"),
      table: {
        headers: [tx("النوع", "Type"), tx("المقاس", "Size"), tx("السماكة", "Thickness"), tx("الكثافة", "Density"), tx("الوزن", "Weight"), tx("العدد/كجم", "Per kg"), tx("ملاحظة", "Note")],
        rows,
      },
    });
  };

  // ---- 2. Roll Calculator ----
  const [rollWidthCm, setRollWidthCm] = useState(50);
  const [rollThicknessU, setRollThicknessU] = useState(30);
  const [rollLayers, setRollLayers] = useState(2);
  const [rollDensity, setRollDensity] = useState(0.955);
  const [rollWeightKg, setRollWeightKg] = useState(25);
  const [coreDiaMm, setCoreDiaMm] = useState(76);
  const [orderQtyKg, setOrderQtyKg] = useState(500);

  const rollCalc = useMemo(() => {
    const gramsPerMeter = rollWidthCm * 100 * rollLayers * (rollThicknessU / 10000) * rollDensity;
    const lengthMeters = gramsPerMeter > 0 ? (rollWeightKg * 1000) / gramsPerMeter : 0;
    const rollsNeeded = rollWeightKg > 0 ? Math.ceil(orderQtyKg / rollWeightKg) : 0;
    // Outer diameter estimate: D_out = sqrt(D_core^2 + (4 * L_mm * t_total_mm) / pi)
    const tTotalMm = (rollThicknessU / 1000) * rollLayers;
    const outerDiaMm = Math.sqrt(coreDiaMm * coreDiaMm + (4 * (lengthMeters * 1000) * tTotalMm) / Math.PI);
    return { gramsPerMeter, lengthMeters, rollsNeeded, outerDiaMm };
  }, [rollWidthCm, rollThicknessU, rollLayers, rollDensity, rollWeightKg, coreDiaMm, orderQtyKg]);

  // ---- 3. Thickness Converter ----
  const [thickVal, setThickVal] = useState(25);
  const [thickUnit, setThickUnit] = useState<"micron" | "mm" | "gauge" | "mil" | "gsm">("micron");
  const [thickDensity, setThickDensity] = useState(0.955);

  const thickConv = useMemo(() => {
    let micron = thickVal;
    if (thickUnit === "mm") micron = thickVal * 1000;
    else if (thickUnit === "mil") micron = thickVal * 25.4;
    else if (thickUnit === "gauge") micron = thickVal * 0.254;
    else if (thickUnit === "gsm") micron = thickDensity > 0 ? thickVal / thickDensity : 0;
    return {
      micron,
      mm: micron / 1000,
      mil: micron / 25.4,
      gauge: micron / 0.254,
      gsm: micron * thickDensity,
    };
  }, [thickVal, thickUnit, thickDensity]);

  if (activeTool === "roll") {
    return (
      <div style={{ display: "grid", gap: 16 }}>
        <div className="notify-panel-head" style={{ paddingInline: 0 }}>
          <div>
            <h3 style={{ display: "inline-flex", alignItems: "center", gap: 7 }}><Layers size={16} />{tx("حاسبة الرول (الطول، الوزن، القطر الخارجي)", "Roll Calculator (Length, Weight & Outer Diameter)")}</h3>
            <small className="cell-sub">{tx("احسب طول الرول بالمتر وعدد الرولات المطلوبة والقطر الخارجي المتوقع.", "Compute linear meters, roll count for an order, and estimated outer diameter.")}</small>
          </div>
          <button
            type="button"
            className="btn btn-muted"
            onClick={() =>
              void printToolReport({
                title: tx("تقرير حساب الرول", "Film Roll Calculation"),
                metrics: [
                  { label: tx("طول الرول", "Roll Length"), value: `${fmtNum(rollCalc.lengthMeters, 1)} m`, highlight: true },
                  { label: tx("الوزن / متر", "Weight / m"), value: `${fmtNum(rollCalc.gramsPerMeter, 2)} g/m` },
                  { label: tx("القطر الخارجي", "Outer Diameter"), value: `${fmtNum(rollCalc.outerDiaMm, 1)} mm` },
                  { label: tx("عدد الرولات للطلبية", "Rolls Needed"), value: String(rollCalc.rollsNeeded) },
                ],
                sections: [
                  {
                    heading: tx("مواصفات الرول", "Roll Parameters"),
                    rows: [
                      [tx("عرض الرول", "Roll Width"), `${rollWidthCm} cm`],
                      [tx("السماكة", "Thickness"), `${rollThicknessU} µm`],
                      [tx("عدد الطبقات", "Layers"), String(rollLayers)],
                      [tx("الكثافة", "Density"), `${rollDensity} g/cm³`],
                      [tx("وزن الرول المستهدف", "Target Roll Weight"), `${rollWeightKg} kg`],
                      [tx("قطر الكور الداخلي", "Core Inner Diameter"), `${coreDiaMm} mm`],
                      [tx("كمية الطلبية", "Order Quantity"), `${orderQtyKg} kg`],
                    ],
                  },
                ],
              })
            }
          >
            <Printer size={15} />
            {tx("طباعة A4", "Print A4")}
          </button>
        </div>

        <div className="tools-metrics">
          <div className="tools-metric highlight"><span>{tx("طول الرول", "Roll Length")}</span><strong>{fmtNum(rollCalc.lengthMeters, 1)} {tx("م", "m")}</strong></div>
          <div className="tools-metric"><span>{tx("الوزن لكل متر", "Grams / Meter")}</span><strong>{fmtNum(rollCalc.gramsPerMeter, 2)} g/m</strong></div>
          <div className="tools-metric"><span>{tx("القطر الخارجي التقريبي", "Est. Outer Diameter")}</span><strong>{fmtNum(rollCalc.outerDiaMm, 1)} mm</strong></div>
          <div className="tools-metric"><span>{tx("عدد الرولات للطلبية", "Rolls for Order")}</span><strong>{rollCalc.rollsNeeded}</strong></div>
        </div>

        <div className="tools-grid-3">
          <div className="field"><label>{tx("عرض الرول (سم)", "Width (cm)")}</label><input type="number" step="0.5" min="1" value={rollWidthCm} onChange={(e) => setRollWidthCm(Number(e.target.value))} /></div>
          <div className="field"><label>{tx("السماكة (ميكرون)", "Thickness (µm)")}</label><input type="number" step="1" min="5" value={rollThicknessU} onChange={(e) => setRollThicknessU(Number(e.target.value))} /></div>
          <div className="field">
            <label>{tx("نوع اللف (الطبقات)", "Winding Layers")}</label>
            <select value={rollLayers} onChange={(e) => setRollLayers(Number(e.target.value))}>
              <option value={2}>{tx("أنبوب (طبقتان)", "Tube (2 layers)")}</option>
              <option value={1}>{tx("شريحة مفتوحة (طبقة واحدة)", "Flat Sheet (1 layer)")}</option>
            </select>
          </div>
          <div className="field">
            <label>{tx("المادة / الكثافة", "Material / Density")}</label>
            <select value={String(rollDensity)} onChange={(e) => setRollDensity(Number(e.target.value))}>
              {MATERIAL_DENSITIES.map((m) => <option key={m.id} value={String(m.density)}>{tx(m.labelAr, m.labelEn)}</option>)}
            </select>
          </div>
          <div className="field"><label>{tx("وزن الرول (كجم)", "Roll Weight (kg)")}</label><input type="number" step="0.5" min="0.5" value={rollWeightKg} onChange={(e) => setRollWeightKg(Number(e.target.value))} /></div>
          <div className="field">
            <label>{tx("قطر الكور الداخلي", "Core Inner Diameter")}</label>
            <select value={coreDiaMm} onChange={(e) => setCoreDiaMm(Number(e.target.value))}>
              <option value={38}>38 mm (1.5")</option>
              <option value={50}>50 mm (2")</option>
              <option value={76}>76 mm (3")</option>
              <option value={152}>152 mm (6")</option>
            </select>
          </div>
          <div className="field"><label>{tx("إجمالي كمية الطلبية (كجم)", "Total Order Qty (kg)")}</label><input type="number" step="10" min="1" value={orderQtyKg} onChange={(e) => setOrderQtyKg(Number(e.target.value))} /></div>
        </div>
      </div>
    );
  }

  if (activeTool === "thickness") {
    const refMicrons = [10, 15, 20, 25, 30, 40, 50, 60, 80, 100, 120, 150];
    return (
      <div style={{ display: "grid", gap: 16 }}>
        <div className="notify-panel-head" style={{ paddingInline: 0 }}>
          <div>
            <h3 style={{ display: "inline-flex", alignItems: "center", gap: 7 }}><Ruler size={16} />{tx("محول السماكة والوزن النوعي (Micron / mm / Gauge / Mil / GSM)", "Thickness & GSM Converter")}</h3>
            <small className="cell-sub">{tx("تحويل فوري بين وحدات سماكة البلاستيك مع جدول مرجعي جاهز للطباعة.", "Instant conversion across plastic film thickness units with printable reference chart.")}</small>
          </div>
          <button
            type="button"
            className="btn btn-muted"
            onClick={() =>
              void printToolReport({
                title: tx("جدول تحويل السماكة", "Film Thickness Conversion Chart"),
                subtitle: `${tx("الكثافة المرجعية", "Reference Density")}: ${thickDensity} g/cm³`,
                metrics: [
                  { label: "Micron (µm)", value: fmtNum(thickConv.micron, 2), highlight: true },
                  { label: "Millimeter (mm)", value: fmtNum(thickConv.mm, 4) },
                  { label: "Gauge", value: fmtNum(thickConv.gauge, 1) },
                  { label: "GSM (g/m²)", value: fmtNum(thickConv.gsm, 2) },
                ],
                table: {
                  headers: ["µm", "mm", "Mil", "Gauge", "GSM (g/m²)"],
                  rows: refMicrons.map((u) => [
                    String(u),
                    (u / 1000).toFixed(3),
                    (u / 25.4).toFixed(2),
                    (u / 0.254).toFixed(0),
                    (u * thickDensity).toFixed(2),
                  ]),
                },
              })
            }
          >
            <Printer size={15} />
            {tx("طباعة الجدول", "Print Chart")}
          </button>
        </div>

        <div className="tools-grid-3">
          <div className="field"><label>{tx("القيمة", "Value")}</label><input type="number" step="any" min="0" value={thickVal} onChange={(e) => setThickVal(Number(e.target.value))} /></div>
          <div className="field">
            <label>{tx("الوحدة المدخلة", "Input Unit")}</label>
            <select value={thickUnit} onChange={(e) => setThickUnit(e.target.value as typeof thickUnit)}>
              <option value="micron">{tx("ميكرون (µm)", "Micron (µm)")}</option>
              <option value="mm">{tx("مليمتر (mm)", "Millimeter (mm)")}</option>
              <option value="gauge">{tx("غيج (Gauge)", "Gauge")}</option>
              <option value="mil">{tx("ميل (Mil / Thou)", "Mil (Thou)")}</option>
              <option value="gsm">{tx("جرام/م² (GSM)", "GSM (g/m²)")}</option>
            </select>
          </div>
          <div className="field">
            <label>{tx("المادة لحساب GSM", "Material for GSM")}</label>
            <select value={String(thickDensity)} onChange={(e) => setThickDensity(Number(e.target.value))}>
              {MATERIAL_DENSITIES.map((m) => <option key={m.id} value={String(m.density)}>{tx(m.labelAr, m.labelEn)}</option>)}
            </select>
          </div>
        </div>

        <div className="tools-metrics" style={{ gridTemplateColumns: "repeat(5, minmax(0, 1fr))" }}>
          <div className="tools-metric highlight"><span>Micron (µm)</span><strong>{fmtNum(thickConv.micron, 2)}</strong></div>
          <div className="tools-metric"><span>Millimeter (mm)</span><strong>{fmtNum(thickConv.mm, 4)}</strong></div>
          <div className="tools-metric"><span>Gauge</span><strong>{fmtNum(thickConv.gauge, 1)}</strong></div>
          <div className="tools-metric"><span>Mil (Thou)</span><strong>{fmtNum(thickConv.mil, 2)}</strong></div>
          <div className="tools-metric"><span>GSM (g/m²)</span><strong>{fmtNum(thickConv.gsm, 2)}</strong></div>
        </div>

        <div className="notify-table-wrap">
          <table className="notify-data-table">
            <thead><tr><th>µm</th><th>mm</th><th>Mil</th><th>Gauge</th><th>GSM (g/m²)</th></tr></thead>
            <tbody>
              {refMicrons.map((u) => (
                <tr key={u}>
                  <td><strong>{u} µm</strong></td>
                  <td>{(u / 1000).toFixed(3)}</td>
                  <td>{(u / 25.4).toFixed(2)}</td>
                  <td>{(u / 0.254).toFixed(0)}</td>
                  <td>{(u * thickDensity).toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  // Default: Bag Weight Calculator
  return (
    <div style={{ display: "grid", gap: 18 }}>
      <div className="notify-panel-head" style={{ paddingInline: 0 }}>
        <div>
          <h3 style={{ display: "inline-flex", alignItems: "center", gap: 7 }}><Calculator size={16} />{tx("حاسبة وزن الكيس والرول (6 أنواع معتمدة)", "Bag & Roll Weight Calculator (6 Certified Types)")}</h3>
          <small className="cell-sub">{tx("تشارك الوزن والأبعاد تلقائياً مع حاسبات التكلفة واستهلاك الحبر.", "Automatically shares weight & dimensions with Cost and Ink calculators.")}</small>
        </div>
        <div className="notify-toolbar">
          <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void saveRecord()}>
            <Save size={15} />
            {saving ? tx("جارٍ الحفظ…", "Saving…") : tx("حفظ في السجل", "Save Record")}
          </button>
          <button type="button" className="btn btn-muted" onClick={() => void printBagCalculation()}>
            <Printer size={15} />
            {tx("طباعة النتيجة", "Print Result")}
          </button>
        </div>
      </div>

      {statusMsg && <div className="notify-inline-success">{statusMsg}</div>}

      <div className="tools-metrics">
        <div className="tools-metric highlight">
          <span>{calc.isRoll ? tx("الوزن لكل متر طولي", "Weight / Linear Meter") : tx("وزن الكيس الواحد", "Weight per Bag")}</span>
          <strong>{fmtNum(calc.gramsPerUnit, 3)} {calc.isRoll ? "g/m" : tx("جم", "g")}</strong>
        </div>
        <div className="tools-metric">
          <span>{calc.isRoll ? tx("عدد الأمتار / كجم", "Meters per kg") : tx("عدد الأكياس / كجم", "Bags per kg")}</span>
          <strong>{fmtNum(calc.unitsPerKg, 1)}</strong>
        </div>
        <div className="tools-metric">
          <span>{tx("المساحة الصافية", "Net Film Area")}</span>
          <strong>{fmtNum(calc.areaM2, 4)} m²</strong>
        </div>
        <div className="tools-metric">
          <span>{tx("الطبقات / ارتفاع العلاقي", "Layers / Hanger")}</span>
          <strong>{calc.layers} {bagType === "hanger" ? `· +${calc.hangerHeightCm}cm` : ""}</strong>
        </div>
      </div>

      <div className="tools-bag-layout">
        <div className="tools-grid-3">
          <div className="field">
            <label>{tx("نوع المنتج", "Product Type")}</label>
            <select value={bagType} onChange={(e) => handleBagTypeChange(e.target.value as BagType)}>
              {BAG_TYPE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{tx(o.labelAr, o.labelEn)}</option>)}
            </select>
          </div>
          <div className="field">
            <label>{tx("المادة الخام", "Raw Material")}</label>
            <select value={materialId} onChange={(e) => handleMaterialChange(e.target.value)}>
              {MATERIAL_DENSITIES.map((m) => <option key={m.id} value={m.id}>{tx(m.labelAr, m.labelEn)}</option>)}
            </select>
          </div>
          <div className="field">
            <label>{tx("الكثافة (g/cm³)", "Density (g/cm³)")}</label>
            <input type="number" step="0.005" min="0.5" max="2.5" value={density} onChange={(e) => setDensity(Number(e.target.value))} />
          </div>
          <div className="field">
            <label>{tx("العرض (سم)", "Width (cm)")}</label>
            <input type="number" step="0.5" min="1" value={widthCm} onChange={(e) => setWidthCm(Number(e.target.value))} />
          </div>
          {!calc.isRoll && (
            <div className="field">
              <label>{tx("الطول (سم)", "Length (cm)")}</label>
              <input type="number" step="0.5" min="1" value={lengthCm} onChange={(e) => setLengthCm(Number(e.target.value))} />
            </div>
          )}
          {bagTypeUsesGusset(bagType) && (
            <div className="field">
              <label>{tx("الدخلة الجانبية (سم)", "Side Gusset (cm)")}</label>
              <input type="number" step="0.5" min="0" value={gussetCm} onChange={(e) => setGussetCm(Number(e.target.value))} />
            </div>
          )}
          <div className="field">
            <label>{tx("السماكة (ميكرون)", "Thickness (µm)")}</label>
            <input type="number" step="1" min="5" value={thicknessMicron} onChange={(e) => setThicknessMicron(Number(e.target.value))} />
          </div>
          <div className="field">
            <label>{tx("ملاحظة اختيارية للحفظ", "Optional Note")}</label>
            <input maxLength={200} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={tx("اسم العميل أو الصنف…", "Customer or item…")} />
          </div>
        </div>

        <BagModelPreview
          bagType={bagType}
          widthCm={widthCm}
          lengthCm={lengthCm}
          gussetCm={gussetCm}
          thicknessMicron={thicknessMicron}
          layers={calc.layers}
          hangerHeightCm={calc.hangerHeightCm}
        />
      </div>

      {/* Saved History Table with Search, Filter, Selection & A4 Factory-Branded Print */}
      <div>
        <div className="notify-panel-head" style={{ paddingInline: 0 }}>
          <h4>{tx(`السجل المحفوظ (${filteredRecords.length})`, `Saved History (${filteredRecords.length})`)}</h4>
          <button type="button" className="btn btn-muted" onClick={() => void printHistoryTable()}>
            <Printer size={14} />
            {selectedRecs.length ? `${tx("طباعة المحدد", "Print selected")} (${selectedRecs.length})` : tx("طباعة السجل", "Print history")}
          </button>
        </div>
        <div className="notify-toolbar" style={{ margin: "10px 0" }}>
          <div className="field" style={{ flex: "1 1 200px" }}>
            <input type="search" placeholder={tx("بحث بالمقاس أو الملاحظة…", "Search size or note…")} value={recSearch} onChange={(e) => setRecSearch(e.target.value)} />
          </div>
          <div className="field">
            <select value={recTypeFilter} onChange={(e) => setRecTypeFilter(e.target.value)}>
              <option value="all">{tx("كل الأنواع", "All types")}</option>
              {BAG_TYPE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{tx(o.labelAr, o.labelEn)}</option>)}
            </select>
          </div>
          <span className="notify-count-badge"><Search size={13} style={{ verticalAlign: "middle", marginInlineEnd: 4 }} />{filteredRecords.length}</span>
        </div>
        <div className="notify-table-wrap">
          <table className="notify-data-table">
            <thead>
              <tr>
                <th style={{ width: 32 }}>
                  <input
                    type="checkbox"
                    checked={filteredRecords.length > 0 && filteredRecords.every((r) => selectedRecs.includes(r.id))}
                    onChange={() =>
                      setSelectedRecs(filteredRecords.every((r) => selectedRecs.includes(r.id)) ? [] : filteredRecords.map((r) => r.id))
                    }
                  />
                </th>
                <th>{tx("النوع", "Type")}</th>
                <th>{tx("المقاس", "Dimensions")}</th>
                <th>{tx("السماكة / الكثافة", "Thickness / Density")}</th>
                <th>{tx("الوزن", "Weight")}</th>
                <th>{tx("العدد / كجم", "Per kg")}</th>
                <th style={{ width: 52 }} />
              </tr>
            </thead>
            <tbody>
              {filteredRecords.map((r) => {
                const nt = migrateLegacyBagType(r.bag_type);
                const roll = isRollType(nt);
                return (
                  <tr key={r.id}>
                    <td>
                      <input
                        type="checkbox"
                        checked={selectedRecs.includes(r.id)}
                        onChange={() => setSelectedRecs((prev) => (prev.includes(r.id) ? prev.filter((x) => x !== r.id) : [...prev, r.id]))}
                      />
                    </td>
                    <td><strong>{bagTypeLabel(nt)}</strong>{r.notes && <small className="cell-sub">{r.notes}</small>}</td>
                    <td>{r.width_cm}×{r.length_cm}{Number(r.side_gusset_cm) > 0 ? `+${r.side_gusset_cm}` : ""} cm</td>
                    <td>{r.thickness_micron} µm · {r.density}</td>
                    <td><strong>{fmtNum(Number(r.grams_per_bag), 3)} {roll ? "g/m" : "g"}</strong></td>
                    <td>{fmtNum(Number(r.bags_per_kg), 1)} {roll ? "m/kg" : "pcs/kg"}</td>
                    <td>
                      <button type="button" className="btn btn-danger" title={tx("حذف", "Delete")} aria-label={tx("حذف", "Delete")} onClick={() => void deleteRecord(r.id)}>
                        <Trash2 size={13} />
                      </button>
                    </td>
                  </tr>
                );
              })}
              {!filteredRecords.length && (
                <tr><td colSpan={7} className="notify-empty">{tx("لا توجد حسابات محفوظة بعد.", "No saved calculations yet.")}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
