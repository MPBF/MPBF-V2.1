import { Clock, DollarSign, Edit3, FlaskConical, Plus, Printer, Search, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { api } from "../../lib/app-api";
import { fmtNum, tx, type SharedBagContext } from "./tools-physics";
import { printToolReport } from "./tools-print";

export type CostToolId = "order-cost" | "order-cost-advanced" | "job-time" | "blends";

type MachineRow = { id: string; name: string; name_ar?: string | null; type?: string | null };
type BlendItem = { id?: number; screw: "A" | "B"; material_type: string; quantity: number; percentage?: number | null };
type ExperimentalBlend = {
  id: number;
  blend_number: string;
  machine_id: string;
  machine_name?: string | null;
  machine_name_ar?: string | null;
  screw_type: "A" | "AB" | "ABA";
  notes?: string | null;
  motor_speed_a?: string | null;
  heater1_a?: string | null;
  heater2_a?: string | null;
  heater3_a?: string | null;
  motor_speed_b?: string | null;
  heater1_b?: string | null;
  heater2_b?: string | null;
  heater3_b?: string | null;
  heater_filter?: string | null;
  heater_mold?: string | null;
  heater_mold_head?: string | null;
  film_size_cm?: string | null;
  thickness_u?: string | null;
  created_at: string;
  items: BlendItem[];
};

const BLEND_MATERIALS = ["HDPE", "LDPE", "LLDPE", "CaCO3", "Masterbatch", "Recycled", "Additive", "PP"] as const;

type Props = {
  activeTool: CostToolId;
  sharedBag: SharedBagContext | null;
};

export default function CostPlanningTools({ activeTool, sharedBag }: Props) {
  // ---- 1. Simplified Order Cost ----
  const [bagGrams, setBagGrams] = useState(sharedBag?.gramsPerBag || 12);
  const [orderKg, setOrderKg] = useState(500);
  const [rawPriceKg, setRawPriceKg] = useState(5.4);
  const [wastePct, setWastePct] = useState(5);
  const [conversionKg, setConversionKg] = useState(1.8);
  const [marginPct, setMarginPct] = useState(18);

  useEffect(() => {
    if (sharedBag && sharedBag.gramsPerBag > 0) {
      setBagGrams(Number(sharedBag.gramsPerBag.toFixed(3)));
    }
  }, [sharedBag]);

  const simpleCost = useMemo(() => {
    const grossKg = orderKg * (1 + wastePct / 100);
    const rawTotal = grossKg * rawPriceKg;
    const convTotal = orderKg * conversionKg;
    const totalCost = rawTotal + convTotal;
    const sellingTotal = totalCost * (1 + marginPct / 100);
    const profit = sellingTotal - totalCost;
    const costPerKg = orderKg > 0 ? totalCost / orderKg : 0;
    const sellPerKg = orderKg > 0 ? sellingTotal / orderKg : 0;
    const totalBags = bagGrams > 0 ? (orderKg * 1000) / bagGrams : 0;
    const pricePer1000 = totalBags > 0 ? (sellingTotal / totalBags) * 1000 : 0;
    return { grossKg, totalCost, sellingTotal, profit, costPerKg, sellPerKg, totalBags, pricePer1000 };
  }, [bagGrams, orderKg, rawPriceKg, wastePct, conversionKg, marginPct]);

  // ---- 2. Advanced BOM Cost ----
  const [advOrderKg, setAdvOrderKg] = useState(1000);
  const [advWastePct, setAdvWastePct] = useState(6);
  const [advMarginPct, setAdvMarginPct] = useState(20);
  const [bomRows, setBomRows] = useState([
    { material: "HDPE", pct: 70, pricePerKg: 5.2 },
    { material: "CaCO3", pct: 25, pricePerKg: 1.9 },
    { material: "Masterbatch", pct: 5, pricePerKg: 14.0 },
  ]);
  const [otherCosts, setOtherCosts] = useState([
    { label: tx("أحبار الطباعة", "Printing Inks"), amount: 450 },
    { label: tx("التعبئة والتغليف", "Packaging"), amount: 280 },
    { label: tx("الكهرباء والتشغيل", "Power & Overhead"), amount: 650 },
  ]);

  const advCalc = useMemo(() => {
    const pctSum = bomRows.reduce((s, r) => s + r.pct, 0) || 1;
    const blendedRawPerKg = bomRows.reduce((s, r) => s + (r.pct / pctSum) * r.pricePerKg, 0);
    const grossKg = advOrderKg * (1 + advWastePct / 100);
    const bomTotal = grossKg * blendedRawPerKg;
    const otherTotal = otherCosts.reduce((s, c) => s + Math.max(0, c.amount), 0);
    const totalCost = bomTotal + otherTotal;
    const sellingTotal = totalCost * (1 + advMarginPct / 100);
    const sellPerKg = advOrderKg > 0 ? sellingTotal / advOrderKg : 0;
    return { pctSum, blendedRawPerKg, grossKg, bomTotal, otherTotal, totalCost, sellingTotal, sellPerKg };
  }, [bomRows, otherCosts, advOrderKg, advWastePct, advMarginPct]);

  // ---- 3. Job Time Planner ----
  const [jobKg, setJobKg] = useState(1200);
  const [filmSpeed, setFilmSpeed] = useState(45);
  const [printSpeed, setPrintSpeed] = useState(90);
  const [cutSpeed, setCutSpeed] = useState(65);
  const [shiftHours, setShiftHours] = useState(8);
  const [efficiencyPct, setEfficiencyPct] = useState(85);
  const [setupMinutes, setSetupMinutes] = useState(45);
  const [machinesCount, setMachinesCount] = useState(1);

  const timeCalc = useMemo(() => {
    const eff = Math.max(0.1, efficiencyPct / 100);
    const mc = Math.max(1, machinesCount);
    const filmHrs = filmSpeed > 0 ? jobKg / (filmSpeed * eff * mc) : 0;
    const printHrs = printSpeed > 0 ? jobKg / (printSpeed * eff) : 0;
    const cutHrs = cutSpeed > 0 ? jobKg / (cutSpeed * eff) : 0;
    const totalHrs = filmHrs + printHrs + cutHrs + setupMinutes / 60;
    const shifts = shiftHours > 0 ? totalHrs / shiftHours : 0;
    return { filmHrs, printHrs, cutHrs, totalHrs, shifts };
  }, [jobKg, filmSpeed, printSpeed, cutSpeed, shiftHours, efficiencyPct, setupMinutes, machinesCount]);

  // ---- 4. Experimental Blends (DB CRUD) ----
  const [machines, setMachines] = useState<MachineRow[]>([]);
  const [blends, setBlends] = useState<ExperimentalBlend[]>([]);
  const [blendFormOpen, setBlendFormOpen] = useState(false);
  const [editingBlend, setEditingBlend] = useState<ExperimentalBlend | null>(null);
  const [blendSaving, setBlendSaving] = useState(false);
  const [blendSearch, setBlendSearch] = useState("");
  const [blendScrewFilter, setBlendScrewFilter] = useState("all");
  const [selectedBlends, setSelectedBlends] = useState<number[]>([]);
  const [blendNotice, setBlendNotice] = useState("");
  const [blendForm, setBlendForm] = useState({
    blend_number: "",
    machine_id: "",
    screw_type: "A" as "A" | "AB" | "ABA",
    film_size_cm: "",
    thickness_u: "",
    motor_speed_a: "",
    heater1_a: "",
    heater2_a: "",
    heater3_a: "",
    motor_speed_b: "",
    heater1_b: "",
    heater2_b: "",
    heater3_b: "",
    heater_filter: "",
    heater_mold: "",
    heater_mold_head: "",
    notes: "",
    items: [{ screw: "A" as "A" | "B", material_type: "HDPE", quantity: 25 }] as BlendItem[],
  });

  const loadBlendsData = useCallback(async () => {
    try {
      const [bRows, mRows] = await Promise.all([api("/experimental-blends"), api("/machines")]);
      setBlends(Array.isArray(bRows) ? bRows : []);
      const mList = Array.isArray(mRows) ? mRows : Array.isArray(mRows?.rows) ? mRows.rows : [];
      setMachines(mList);
    } catch { /* silent */ }
  }, []);

  useEffect(() => {
    if (activeTool === "blends") void loadBlendsData();
  }, [activeTool, loadBlendsData]);

  const openBlendForm = (row?: ExperimentalBlend) => {
    setEditingBlend(row || null);
    setBlendForm(
      row
        ? {
            blend_number: row.blend_number,
            machine_id: row.machine_id,
            screw_type: row.screw_type,
            film_size_cm: row.film_size_cm || "",
            thickness_u: row.thickness_u || "",
            motor_speed_a: row.motor_speed_a || "",
            heater1_a: row.heater1_a || "",
            heater2_a: row.heater2_a || "",
            heater3_a: row.heater3_a || "",
            motor_speed_b: row.motor_speed_b || "",
            heater1_b: row.heater1_b || "",
            heater2_b: row.heater2_b || "",
            heater3_b: row.heater3_b || "",
            heater_filter: row.heater_filter || "",
            heater_mold: row.heater_mold || "",
            heater_mold_head: row.heater_mold_head || "",
            notes: row.notes || "",
            items: row.items?.length
              ? row.items.map((i) => ({ screw: i.screw, material_type: i.material_type, quantity: Number(i.quantity) }))
              : [{ screw: "A", material_type: "HDPE", quantity: 25 }],
          }
        : {
            blend_number: `EXP-${Date.now().toString().slice(-5)}`,
            machine_id: machines[0]?.id || "",
            screw_type: "A",
            film_size_cm: "",
            thickness_u: "",
            motor_speed_a: "",
            heater1_a: "",
            heater2_a: "",
            heater3_a: "",
            motor_speed_b: "",
            heater1_b: "",
            heater2_b: "",
            heater3_b: "",
            heater_filter: "",
            heater_mold: "",
            heater_mold_head: "",
            notes: "",
            items: [{ screw: "A", material_type: "HDPE", quantity: 25 }],
          },
    );
    setBlendFormOpen(true);
  };

  const saveBlend = async (event: FormEvent) => {
    event.preventDefault();
    setBlendSaving(true);
    setBlendNotice("");
    try {
      const totalsByScrew: Record<string, number> = { A: 0, B: 0 };
      for (const it of blendForm.items) totalsByScrew[it.screw] = (totalsByScrew[it.screw] || 0) + Math.max(0, Number(it.quantity) || 0);
      const itemsWithPct = blendForm.items
        .filter((it) => Number(it.quantity) > 0)
        .map((it) => ({
          screw: it.screw,
          material_type: it.material_type,
          quantity: Number(it.quantity),
          percentage: totalsByScrew[it.screw] > 0 ? Number(((Number(it.quantity) / totalsByScrew[it.screw]) * 100).toFixed(2)) : 0,
        }));
      const payload = { ...blendForm, items: itemsWithPct };
      await api(editingBlend ? `/experimental-blends/${editingBlend.id}` : "/experimental-blends", {
        method: editingBlend ? "PUT" : "POST",
        body: JSON.stringify(payload),
      });
      setBlendFormOpen(false);
      setEditingBlend(null);
      setBlendNotice(tx("تم حفظ الخلطة التجريبية بنجاح.", "Experimental blend saved."));
      await loadBlendsData();
    } catch (e) {
      setBlendNotice((e as Error).message);
    } finally {
      setBlendSaving(false);
    }
  };

  const deleteBlend = async (row: ExperimentalBlend) => {
    if (!window.confirm(tx(`حذف الخلطة "${row.blend_number}"؟`, `Delete blend "${row.blend_number}"?`))) return;
    await api(`/experimental-blends/${row.id}`, { method: "DELETE" });
    await loadBlendsData();
  };

  const printBlendSpec = (row: ExperimentalBlend) =>
    printToolReport({
      title: `${tx("بطاقة خلطة تجريبية", "Experimental Blend Spec")} — ${row.blend_number}`,
      subtitle: `${row.machine_name_ar || row.machine_name || row.machine_id} · ${tx("نوع البراغي", "Screws")}: ${row.screw_type}`,
      sections: [
        {
          heading: tx("إعدادات الفيلم والحرارة", "Film & Temperature Settings"),
          rows: [
            [tx("عرض الفيلم / السماكة", "Film Size / Thickness"), `${row.film_size_cm || "—"} cm · ${row.thickness_u || "—"} µm`],
            [tx("سرعة وحرارات A", "Screw A Speed & Heaters"), `${row.motor_speed_a || "—"} Hz · H1:${row.heater1_a || "—"} H2:${row.heater2_a || "—"} H3:${row.heater3_a || "—"}`],
            [tx("سرعة وحرارات B", "Screw B Speed & Heaters"), `${row.motor_speed_b || "—"} Hz · H1:${row.heater1_b || "—"} H2:${row.heater2_b || "—"} H3:${row.heater3_b || "—"}`],
            [tx("الفلتر / القالب / الرأس", "Filter / Mold / Head"), `F:${row.heater_filter || "—"} · M:${row.heater_mold || "—"} · H:${row.heater_mold_head || "—"}`],
          ],
        },
      ],
      table: {
        headers: [tx("البرغي", "Screw"), tx("المادة", "Material"), tx("الكمية (كجم)", "Qty (kg)"), tx("النسبة %", "Ratio %")],
        rows: (row.items || []).map((it) => [it.screw, it.material_type, String(it.quantity), it.percentage != null ? `${it.percentage}%` : "—"]),
      },
      notes: row.notes || undefined,
    });

  const filteredBlends = useMemo(() => {
    const q = blendSearch.trim().toLowerCase();
    return blends.filter((b) => {
      if (blendScrewFilter !== "all" && b.screw_type !== blendScrewFilter) return false;
      if (!q) return true;
      return (
        b.blend_number.toLowerCase().includes(q) ||
        (b.machine_name_ar || b.machine_name || b.machine_id).toLowerCase().includes(q) ||
        (b.notes || "").toLowerCase().includes(q)
      );
    });
  }, [blends, blendSearch, blendScrewFilter]);

  if (activeTool === "order-cost") {
    return (
      <div style={{ display: "grid", gap: 16 }}>
        <div className="notify-panel-head" style={{ paddingInline: 0 }}>
          <div>
            <h3 style={{ display: "inline-flex", alignItems: "center", gap: 7 }}><DollarSign size={16} />{tx("حاسبة تكلفة الطلبية السريعة", "Quick Order Cost Calculator")}</h3>
            <small className="cell-sub">{sharedBag?.gramsPerBag === 0 ? tx("تم اختيار رول في حاسبة الوزن — أدخل الوزن يدوياً هنا.", "Roll selected in weight calculator — enter unit weight manually.") : tx("تستقبل وزن الكيس تلقائياً من حاسبة وزن الكيس.", "Receives bag weight automatically from the Bag Weight Calculator.")}</small>
          </div>
          <button
            type="button"
            className="btn btn-muted"
            onClick={() =>
              void printToolReport({
                title: tx("بطاقة تسعير الطلبية السريعة", "Order Cost & Pricing Sheet"),
                metrics: [
                  { label: tx("سعر البيع الإجمالي", "Total Selling Price"), value: `${fmtNum(simpleCost.sellingTotal, 2)} SAR`, highlight: true },
                  { label: tx("سعر الكيلو (بيع)", "Selling / kg"), value: `${fmtNum(simpleCost.sellPerKg, 2)} SAR` },
                  { label: tx("سعر 1,000 كيس", "Price / 1,000 bags"), value: `${fmtNum(simpleCost.pricePer1000, 2)} SAR` },
                  { label: tx("صافي الربح", "Net Profit"), value: `${fmtNum(simpleCost.profit, 2)} SAR` },
                ],
                sections: [
                  {
                    heading: tx("تفاصيل التسعير", "Costing Breakdown"),
                    rows: [
                      [tx("كمية الطلبية", "Order Quantity"), `${orderKg} kg (${fmtNum(simpleCost.totalBags, 0)} ${tx("كيس", "bags")})`],
                      [tx("وزن الكيس", "Bag Weight"), `${bagGrams} g`],
                      [tx("الخام الإجمالي (+هالك)", "Gross Raw Material"), `${fmtNum(simpleCost.grossKg, 2)} kg @ ${rawPriceKg} SAR/kg`],
                      [tx("تكلفة التشغيل / كجم", "Conversion / kg"), `${conversionKg} SAR/kg`],
                      [tx("إجمالي التكلفة", "Total Cost"), `${fmtNum(simpleCost.totalCost, 2)} SAR (${fmtNum(simpleCost.costPerKg, 2)} SAR/kg)`],
                      [tx("هامش الربح", "Profit Margin"), `${marginPct}%`],
                    ],
                  },
                ],
              })
            }
          >
            <Printer size={15} />{tx("طباعة التسعير", "Print Cost Sheet")}
          </button>
        </div>

        <div className="tools-metrics">
          <div className="tools-metric highlight"><span>{tx("إجمالي البيع", "Total Selling")}</span><strong>{fmtNum(simpleCost.sellingTotal, 2)} {tx("ر.س", "SAR")}</strong></div>
          <div className="tools-metric"><span>{tx("سعر البيع / كجم", "Sell Price / kg")}</span><strong>{fmtNum(simpleCost.sellPerKg, 2)} {tx("ر.س", "SAR")}</strong></div>
          <div className="tools-metric"><span>{tx("سعر 1,000 كيس", "Price / 1,000 Bags")}</span><strong>{fmtNum(simpleCost.pricePer1000, 2)} {tx("ر.س", "SAR")}</strong></div>
          <div className="tools-metric"><span>{tx("صافي الربح", "Net Profit")}</span><strong>{fmtNum(simpleCost.profit, 2)} {tx("ر.س", "SAR")}</strong></div>
        </div>

        <div className="tools-grid-3">
          <div className="field"><label>{tx("كمية الطلبية (كجم)", "Order Qty (kg)")}</label><input type="number" step="10" min="1" value={orderKg} onChange={(e) => setOrderKg(Number(e.target.value))} /></div>
          <div className="field"><label>{tx("وزن الكيس (جم)", "Bag Weight (g)")}</label><input type="number" step="0.1" min="0.1" value={bagGrams} onChange={(e) => setBagGrams(Number(e.target.value))} /></div>
          <div className="field"><label>{tx("سعر الخام (ر.س/كجم)", "Raw Price (SAR/kg)")}</label><input type="number" step="0.1" min="0" value={rawPriceKg} onChange={(e) => setRawPriceKg(Number(e.target.value))} /></div>
          <div className="field"><label>{tx("نسبة الهالك (%)", "Waste (%)")}</label><input type="number" step="0.5" min="0" max="50" value={wastePct} onChange={(e) => setWastePct(Number(e.target.value))} /></div>
          <div className="field"><label>{tx("تكلفة التحويل والتشغيل (ر.س/كجم)", "Conversion (SAR/kg)")}</label><input type="number" step="0.1" min="0" value={conversionKg} onChange={(e) => setConversionKg(Number(e.target.value))} /></div>
          <div className="field"><label>{tx("هامش الربح (%)", "Profit Margin (%)")}</label><input type="number" step="1" min="0" max="200" value={marginPct} onChange={(e) => setMarginPct(Number(e.target.value))} /></div>
        </div>
      </div>
    );
  }

  if (activeTool === "order-cost-advanced") {
    return (
      <div style={{ display: "grid", gap: 16 }}>
        <div className="notify-panel-head" style={{ paddingInline: 0 }}>
          <div>
            <h3 style={{ display: "inline-flex", alignItems: "center", gap: 7 }}><DollarSign size={16} />{tx("حاسبة التكلفة المتقدمة (قائمة المواد BOM + المصاريف)", "Advanced BOM Cost Calculator")}</h3>
            <small className="cell-sub">{tx("تسعير دقيق حسب خلطة الخامات والمصاريف المباشرة والهالك وهامش الربح.", "Detailed costing by multi-material BOM blend, direct overheads, waste, and margin.")}</small>
          </div>
          <button
            type="button"
            className="btn btn-muted"
            onClick={() =>
              void printToolReport({
                title: tx("تقرير التكلفة التفصيلي (BOM)", "Detailed BOM Costing Report"),
                metrics: [
                  { label: tx("تكلفة الخام / كجم", "Blended Raw / kg"), value: `${fmtNum(advCalc.blendedRawPerKg, 2)} SAR` },
                  { label: tx("إجمالي التكلفة", "Total Cost"), value: `${fmtNum(advCalc.totalCost, 2)} SAR` },
                  { label: tx("سعر البيع الإجمالي", "Total Selling"), value: `${fmtNum(advCalc.sellingTotal, 2)} SAR`, highlight: true },
                  { label: tx("سعر البيع / كجم", "Selling / kg"), value: `${fmtNum(advCalc.sellPerKg, 2)} SAR` },
                ],
                table: {
                  headers: [tx("المادة الخام", "Material"), tx("النسبة %", "Share %"), tx("السعر (ر.س/كجم)", "Price (SAR/kg)")],
                  rows: bomRows.map((r) => [r.material, `${r.pct}%`, `${r.pricePerKg} SAR`]),
                },
              })
            }
          >
            <Printer size={15} />{tx("طباعة التقرير", "Print Report")}
          </button>
        </div>

        <div className="tools-metrics">
          <div className="tools-metric"><span>{tx("سعر خلطة الخام / كجم", "Blended Raw / kg")}</span><strong>{fmtNum(advCalc.blendedRawPerKg, 2)} {tx("ر.س", "SAR")}</strong></div>
          <div className="tools-metric"><span>{tx("إجمالي التكلفة", "Total Cost")}</span><strong>{fmtNum(advCalc.totalCost, 2)} {tx("ر.س", "SAR")}</strong></div>
          <div className="tools-metric highlight"><span>{tx("إجمالي سعر البيع", "Total Selling")}</span><strong>{fmtNum(advCalc.sellingTotal, 2)} {tx("ر.س", "SAR")}</strong></div>
          <div className="tools-metric"><span>{tx("سعر الكيلو (بيع)", "Sell / kg")}</span><strong>{fmtNum(advCalc.sellPerKg, 2)} {tx("ر.س", "SAR")}</strong></div>
        </div>

        <div className="tools-grid-3">
          <div className="field"><label>{tx("كمية الطلبية (كجم)", "Order Qty (kg)")}</label><input type="number" step="50" min="1" value={advOrderKg} onChange={(e) => setAdvOrderKg(Number(e.target.value))} /></div>
          <div className="field"><label>{tx("نسبة الهالك (%)", "Waste (%)")}</label><input type="number" step="0.5" min="0" value={advWastePct} onChange={(e) => setAdvWastePct(Number(e.target.value))} /></div>
          <div className="field"><label>{tx("هامش الربح (%)", "Margin (%)")}</label><input type="number" step="1" min="0" value={advMarginPct} onChange={(e) => setAdvMarginPct(Number(e.target.value))} /></div>
        </div>

        <div className="tools-grid">
          <div className="integration-record">
            <div className="integration-record-head">
              <strong>{tx("خلطة الخامات (BOM)", "Raw Materials BOM")} ({fmtNum(advCalc.pctSum, 0)}%)</strong>
              <button type="button" className="btn btn-muted" onClick={() => setBomRows((p) => [...p, { material: "LLDPE", pct: 10, pricePerKg: 5.5 }])}><Plus size={14} /></button>
            </div>
            {bomRows.map((row, idx) => (
              <div key={idx} style={{ display: "grid", gridTemplateColumns: "1.2fr .8fr .9fr auto", gap: 6, alignItems: "center" }}>
                <select value={row.material} onChange={(e) => setBomRows((p) => p.map((x, i) => i === idx ? { ...x, material: e.target.value } : x))}>
                  {BLEND_MATERIALS.map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
                <input type="number" min="0" max="100" value={row.pct} onChange={(e) => setBomRows((p) => p.map((x, i) => i === idx ? { ...x, pct: Number(e.target.value) } : x))} title="%" />
                <input type="number" step="0.1" min="0" value={row.pricePerKg} onChange={(e) => setBomRows((p) => p.map((x, i) => i === idx ? { ...x, pricePerKg: Number(e.target.value) } : x))} title="SAR/kg" />
                <button type="button" className="btn btn-danger" onClick={() => setBomRows((p) => p.filter((_, i) => i !== idx))}><Trash2 size={13} /></button>
              </div>
            ))}
          </div>

          <div className="integration-record">
            <div className="integration-record-head">
              <strong>{tx("مصاريف إضافية (ر.س)", "Other Direct Costs (SAR)")}</strong>
              <button type="button" className="btn btn-muted" onClick={() => setOtherCosts((p) => [...p, { label: tx("مصروف إضافي", "Extra Cost"), amount: 100 }])}><Plus size={14} /></button>
            </div>
            {otherCosts.map((row, idx) => (
              <div key={idx} style={{ display: "grid", gridTemplateColumns: "1.5fr 1fr auto", gap: 6, alignItems: "center" }}>
                <input value={row.label} onChange={(e) => setOtherCosts((p) => p.map((x, i) => i === idx ? { ...x, label: e.target.value } : x))} />
                <input type="number" step="10" min="0" value={row.amount} onChange={(e) => setOtherCosts((p) => p.map((x, i) => i === idx ? { ...x, amount: Number(e.target.value) } : x))} />
                <button type="button" className="btn btn-danger" onClick={() => setOtherCosts((p) => p.filter((_, i) => i !== idx))}><Trash2 size={13} /></button>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (activeTool === "job-time") {
    return (
      <div style={{ display: "grid", gap: 16 }}>
        <div className="notify-panel-head" style={{ paddingInline: 0 }}>
          <div>
            <h3 style={{ display: "inline-flex", alignItems: "center", gap: 7 }}><Clock size={16} />{tx("حاسبة زمن التشغيل والجدولة", "Production Job Time Planner")}</h3>
            <small className="cell-sub">{tx("حساب ساعات الفيلم والطباعة والتقطيع وعدد الورديات المطلوبة مع الكفاءة وزمن التجهيز.", "Estimate extrusion, printing, and cutting hours plus required shifts.")}</small>
          </div>
          <button
            type="button"
            className="btn btn-muted"
            onClick={() =>
              void printToolReport({
                title: tx("تقدير زمن التشغيل للطلبية", "Production Job Time Estimate"),
                metrics: [
                  { label: tx("إجمالي الزمن", "Total Hours"), value: `${fmtNum(timeCalc.totalHrs, 1)} h`, highlight: true },
                  { label: tx("عدد الورديات", "Required Shifts"), value: fmtNum(timeCalc.shifts, 1) },
                  { label: tx("زمن الفيلم", "Film Extrusion"), value: `${fmtNum(timeCalc.filmHrs, 1)} h` },
                  { label: tx("الطباعة + التقطيع", "Print + Cut"), value: `${fmtNum(timeCalc.printHrs + timeCalc.cutHrs, 1)} h` },
                ],
              })
            }
          >
            <Printer size={15} />{tx("طباعة الجدول", "Print Schedule")}
          </button>
        </div>

        <div className="tools-metrics">
          <div className="tools-metric highlight"><span>{tx("إجمالي ساعات التشغيل", "Total Job Hours")}</span><strong>{fmtNum(timeCalc.totalHrs, 1)} {tx("س", "h")}</strong></div>
          <div className="tools-metric"><span>{tx("عدد الورديات المطلوبة", "Shifts Needed")}</span><strong>{fmtNum(timeCalc.shifts, 1)}</strong></div>
          <div className="tools-metric"><span>{tx("ساعات الفيلم", "Film Hours")}</span><strong>{fmtNum(timeCalc.filmHrs, 1)} {tx("س", "h")}</strong></div>
          <div className="tools-metric"><span>{tx("الطباعة / التقطيع", "Print / Cut")}</span><strong>{fmtNum(timeCalc.printHrs, 1)} / {fmtNum(timeCalc.cutHrs, 1)}</strong></div>
        </div>

        <div className="tools-grid-3">
          <div className="field"><label>{tx("كمية الإنتاج (كجم)", "Quantity (kg)")}</label><input type="number" step="50" min="1" value={jobKg} onChange={(e) => setJobKg(Number(e.target.value))} /></div>
          <div className="field"><label>{tx("سرعة الفيلم (كجم/ساعة)", "Film Speed (kg/h)")}</label><input type="number" min="1" value={filmSpeed} onChange={(e) => setFilmSpeed(Number(e.target.value))} /></div>
          <div className="field"><label>{tx("عدد مكائن الفيلم", "Film Machines")}</label><select value={machinesCount} onChange={(e) => setMachinesCount(Number(e.target.value))}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}</select></div>
          <div className="field"><label>{tx("سرعة الطباعة (كجم/ساعة)", "Print Speed (kg/h)")}</label><input type="number" min="0" value={printSpeed} onChange={(e) => setPrintSpeed(Number(e.target.value))} /></div>
          <div className="field"><label>{tx("سرعة التقطيع (كجم/ساعة)", "Cut Speed (kg/h)")}</label><input type="number" min="0" value={cutSpeed} onChange={(e) => setCutSpeed(Number(e.target.value))} /></div>
          <div className="field"><label>{tx("ساعات الوردية", "Shift Hours")}</label><select value={shiftHours} onChange={(e) => setShiftHours(Number(e.target.value))}><option value={8}>8h</option><option value={10}>10h</option><option value={12}>12h</option></select></div>
          <div className="field"><label>{tx("كفاءة التشغيل (%)", "Efficiency (%)")}</label><input type="number" min="30" max="100" value={efficiencyPct} onChange={(e) => setEfficiencyPct(Number(e.target.value))} /></div>
          <div className="field"><label>{tx("زمن التجهيز (دقيقة)", "Setup Time (min)")}</label><input type="number" min="0" value={setupMinutes} onChange={(e) => setSetupMinutes(Number(e.target.value))} /></div>
        </div>
      </div>
    );
  }

  // Default: Experimental Blends CRUD
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className="notify-panel-head" style={{ paddingInline: 0 }}>
        <div>
          <h3 style={{ display: "inline-flex", alignItems: "center", gap: 7 }}><FlaskConical size={16} />{tx("الخلطات التجريبية (Experimental Blends)", "Experimental Blends")}</h3>
          <small className="cell-sub">{tx("توثيق خلطات البراغي A/B وإعدادات السخانات والسرعات لكل ماكينة مع طباعة بطاقة الخلطة.", "Document Screw A/B blends, heater zones, and motor speeds per machine.")}</small>
        </div>
        <div className="notify-toolbar">
          <button type="button" className="btn btn-primary" onClick={() => openBlendForm()}><Plus size={15} />{tx("خلطة جديدة", "New Blend")}</button>
          <button
            type="button"
            className="btn btn-muted"
            onClick={() => {
              const rows = (selectedBlends.length ? filteredBlends.filter((b) => selectedBlends.includes(b.id)) : filteredBlends).map((b) => [
                b.blend_number,
                b.machine_name_ar || b.machine_name || b.machine_id,
                b.screw_type,
                `${b.film_size_cm || "—"} cm / ${b.thickness_u || "—"} µm`,
                (b.items || []).map((i) => `${i.screw}:${i.material_type}(${i.quantity}kg)`).join("، "),
                b.notes || "—",
              ]);
              void printToolReport({
                title: tx("سجل الخلطات التجريبية", "Experimental Blends Register"),
                table: {
                  headers: [tx("الرقم", "Number"), tx("الماكينة", "Machine"), tx("البراغي", "Screws"), tx("المقاس/السماكة", "Size/µm"), tx("المكونات", "Materials"), tx("ملاحظات", "Notes")],
                  rows,
                },
              });
            }}
          >
            <Printer size={15} />{selectedBlends.length ? `${tx("طباعة المحدد", "Print selected")} (${selectedBlends.length})` : tx("طباعة", "Print")}
          </button>
        </div>
      </div>

      {blendNotice && <div className="notify-inline-success">{blendNotice}</div>}

      {blendFormOpen && (
        <form className="integration-form" onSubmit={saveBlend} style={{ padding: "14px 0", borderBottom: "1px solid var(--line)" }}>
          <div className="field"><label>{tx("رقم الخلطة", "Blend #")}</label><input required value={blendForm.blend_number} onChange={(e) => setBlendForm({ ...blendForm, blend_number: e.target.value })} /></div>
          <div className="field">
            <label>{tx("الماكينة", "Machine")}</label>
            <select required value={blendForm.machine_id} onChange={(e) => setBlendForm({ ...blendForm, machine_id: e.target.value })}>
              <option value="">{tx("اختر ماكينة…", "Select machine…")}</option>
              {machines.map((m) => <option key={m.id} value={m.id}>{m.name_ar || m.name} ({m.id})</option>)}
            </select>
          </div>
          <div className="field">
            <label>{tx("نظام البراغي", "Screw System")}</label>
            <select value={blendForm.screw_type} onChange={(e) => setBlendForm({ ...blendForm, screw_type: e.target.value as "A" | "AB" | "ABA" })}>
              <option value="A">A (Single)</option>
              <option value="AB">AB</option>
              <option value="ABA">ABA</option>
            </select>
          </div>
          <div className="field"><label>{tx("عرض الفيلم (سم) / السماكة (µm)", "Film Width (cm)")}</label><div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}><input type="number" step="0.5" placeholder="cm" value={blendForm.film_size_cm} onChange={(e) => setBlendForm({ ...blendForm, film_size_cm: e.target.value })} /><input type="number" step="1" placeholder="µm" value={blendForm.thickness_u} onChange={(e) => setBlendForm({ ...blendForm, thickness_u: e.target.value })} /></div></div>
          <div className="field"><label>{tx("برغي A (السرعة + H1/H2/H3)", "Screw A (Speed + H1/H2/H3)")}</label><div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 4 }}><input placeholder="Hz" value={blendForm.motor_speed_a} onChange={(e) => setBlendForm({ ...blendForm, motor_speed_a: e.target.value })} /><input placeholder="H1" value={blendForm.heater1_a} onChange={(e) => setBlendForm({ ...blendForm, heater1_a: e.target.value })} /><input placeholder="H2" value={blendForm.heater2_a} onChange={(e) => setBlendForm({ ...blendForm, heater2_a: e.target.value })} /><input placeholder="H3" value={blendForm.heater3_a} onChange={(e) => setBlendForm({ ...blendForm, heater3_a: e.target.value })} /></div></div>
          {blendForm.screw_type !== "A" && (
            <div className="field"><label>{tx("برغي B (السرعة + H1/H2/H3)", "Screw B (Speed + H1/H2/H3)")}</label><div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 4 }}><input placeholder="Hz" value={blendForm.motor_speed_b} onChange={(e) => setBlendForm({ ...blendForm, motor_speed_b: e.target.value })} /><input placeholder="H1" value={blendForm.heater1_b} onChange={(e) => setBlendForm({ ...blendForm, heater1_b: e.target.value })} /><input placeholder="H2" value={blendForm.heater2_b} onChange={(e) => setBlendForm({ ...blendForm, heater2_b: e.target.value })} /><input placeholder="H3" value={blendForm.heater3_b} onChange={(e) => setBlendForm({ ...blendForm, heater3_b: e.target.value })} /></div></div>
          )}
          <div className="field"><label>{tx("الفلتر / القالب / الرأس", "Filter / Mold / Head")}</label><div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 4 }}><input placeholder="Filter" value={blendForm.heater_filter} onChange={(e) => setBlendForm({ ...blendForm, heater_filter: e.target.value })} /><input placeholder="Mold" value={blendForm.heater_mold} onChange={(e) => setBlendForm({ ...blendForm, heater_mold: e.target.value })} /><input placeholder="Head" value={blendForm.heater_mold_head} onChange={(e) => setBlendForm({ ...blendForm, heater_mold_head: e.target.value })} /></div></div>
          <div className="field wide"><label>{tx("ملاحظات", "Notes")}</label><input value={blendForm.notes} onChange={(e) => setBlendForm({ ...blendForm, notes: e.target.value })} /></div>
          <div className="field wide">
            <div className="integration-record-head" style={{ marginBottom: 6 }}>
              <strong>{tx("مواد الخلطة", "Blend Materials")}</strong>
              <button type="button" className="btn btn-muted" onClick={() => setBlendForm((p) => ({ ...p, items: [...p.items, { screw: "A", material_type: "LDPE", quantity: 10 }] }))}><Plus size={13} />{tx("مادة", "Add")}</button>
            </div>
            {blendForm.items.map((it, idx) => (
              <div key={idx} style={{ display: "grid", gridTemplateColumns: "80px 1.2fr 100px auto", gap: 6, marginBottom: 6 }}>
                <select value={it.screw} onChange={(e) => setBlendForm((p) => ({ ...p, items: p.items.map((x, i) => i === idx ? { ...x, screw: e.target.value as "A" | "B" } : x) }))}><option value="A">A</option><option value="B">B</option></select>
                <select value={it.material_type} onChange={(e) => setBlendForm((p) => ({ ...p, items: p.items.map((x, i) => i === idx ? { ...x, material_type: e.target.value } : x) }))}>{BLEND_MATERIALS.map((m) => <option key={m} value={m}>{m}</option>)}</select>
                <input type="number" step="0.5" min="0.1" value={it.quantity} onChange={(e) => setBlendForm((p) => ({ ...p, items: p.items.map((x, i) => i === idx ? { ...x, quantity: Number(e.target.value) } : x) }))} />
                <button type="button" className="btn btn-danger" onClick={() => setBlendForm((p) => ({ ...p, items: p.items.filter((_, i) => i !== idx) }))}><Trash2 size={13} /></button>
              </div>
            ))}
          </div>
          <div className="wide" style={{ display: "flex", gap: 8 }}>
            <button className="btn btn-primary" disabled={blendSaving}>{blendSaving ? tx("جارٍ الحفظ…", "Saving…") : tx("حفظ الخلطة", "Save Blend")}</button>
            <button type="button" className="btn btn-muted" onClick={() => setBlendFormOpen(false)}>{tx("إلغاء", "Cancel")}</button>
          </div>
        </form>
      )}

      <div className="notify-toolbar">
        <div className="field" style={{ flex: "1 1 200px" }}><input type="search" placeholder={tx("بحث برقم الخلطة أو الماكينة…", "Search blend # or machine…")} value={blendSearch} onChange={(e) => setBlendSearch(e.target.value)} /></div>
        <div className="field">
          <select value={blendScrewFilter} onChange={(e) => setBlendScrewFilter(e.target.value)}>
            <option value="all">{tx("كل الأنظمة", "All screws")}</option>
            <option value="A">A</option><option value="AB">AB</option><option value="ABA">ABA</option>
          </select>
        </div>
        <span className="notify-count-badge"><Search size={13} style={{ verticalAlign: "middle", marginInlineEnd: 4 }} />{filteredBlends.length}</span>
      </div>

      <div className="notify-table-wrap">
        <table className="notify-data-table">
          <thead>
            <tr>
              <th style={{ width: 32 }}><input type="checkbox" checked={filteredBlends.length > 0 && filteredBlends.every((b) => selectedBlends.includes(b.id))} onChange={() => setSelectedBlends(filteredBlends.every((b) => selectedBlends.includes(b.id)) ? [] : filteredBlends.map((b) => b.id))} /></th>
              <th>{tx("الخلطة والماكينة", "Blend & Machine")}</th>
              <th>{tx("المواصفات", "Specs")}</th>
              <th>{tx("المكونات", "Materials")}</th>
              <th style={{ width: 120 }}>{tx("إجراءات", "Actions")}</th>
            </tr>
          </thead>
          <tbody>
            {filteredBlends.map((b) => (
              <tr key={b.id}>
                <td><input type="checkbox" checked={selectedBlends.includes(b.id)} onChange={() => setSelectedBlends((p) => p.includes(b.id) ? p.filter((x) => x !== b.id) : [...p, b.id])} /></td>
                <td><strong>{b.blend_number}</strong><small className="cell-sub">{b.machine_name_ar || b.machine_name || b.machine_id}</small></td>
                <td><span className="notify-tag">{b.screw_type}</span><small className="cell-sub" style={{ display: "block", marginTop: 2 }}>{b.film_size_cm || "—"}cm · {b.thickness_u || "—"}µm</small></td>
                <td><div className="integration-meta">{(b.items || []).map((i, idx) => <span className="notify-tag" key={idx}>{i.screw}:{i.material_type} {i.quantity}kg</span>)}</div></td>
                <td>
                  <div className="notify-log-actions">
                    <button type="button" className="btn btn-muted" title={tx("طباعة البطاقة", "Print spec")} onClick={() => void printBlendSpec(b)}><Printer size={14} /></button>
                    <button type="button" className="btn btn-muted" title={tx("تعديل", "Edit")} onClick={() => openBlendForm(b)}><Edit3 size={14} /></button>
                    <button type="button" className="btn btn-danger" title={tx("حذف", "Delete")} onClick={() => void deleteBlend(b)}><Trash2 size={14} /></button>
                  </div>
                </td>
              </tr>
            ))}
            {!filteredBlends.length && <tr><td colSpan={5} className="notify-empty">{tx("لا توجد خلطات تجريبية محفوظة.", "No experimental blends yet.")}</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
