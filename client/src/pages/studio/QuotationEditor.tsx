import { ArrowRight, MessageCircle, Plus, Printer, Save, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { BAG_LABELS, BAG_TYPES, MAX_BAGS, PRICE_UNITS, PRICE_UNIT_LABELS, RESINS, RESIN_LABELS, lineAmount, phoneDigits, quotationSchema,
  quotationTotals, specWeightGrams, type Quotation, type QuoteLine, type StudioConfig } from "../../../../shared/studio";
import { printReport } from "../erp/erp-shared";
import { num, pick, studioApi, tx } from "./util";

export type QuoteSource = "design" | "project";
type Loaded = Omit<Quotation, "lines"> & { id: number | null; revision: number; created_at: string | null; lines: (QuoteLine & { weightGrams?: number })[] };
const money = (v: number) => v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function QuotationEditor({ source, requestId, onClose }: { source: QuoteSource; requestId: number; onClose: () => void }) {
  const [config, setConfig] = useState<StudioConfig | null>(null);
  const [data, setData] = useState<Loaded | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const path = `/quotations/${source}/${requestId}`;
  useEffect(() => {
    studioApi<{ config: StudioConfig; quotation: Loaded }>(path).then(r => { setConfig(r.config); setData(r.quotation); setDirty(!r.quotation.id); })
      .catch(e => setError(e.message));
  }, [path]);

  const back = () => {
    if (dirty && data?.id && !window.confirm(tx("توجد تغييرات غير محفوظة. متابعة؟", "Discard unsaved changes?"))) return;
    onClose();
  };
  if (!data || !config) return <section className="panel studio-list">{error ? <div className="error" role="alert">{error}</div> : <div className="skeleton" />}
    <button type="button" className="btn btn-muted" onClick={onClose}>{tx("رجوع", "Back")}</button></section>;

  const change = (patch: Partial<Loaded>) => { setData({ ...data, ...patch }); setDirty(true); };
  const setLine = (index: number, patch: Partial<QuoteLine>) => change({ lines: data.lines.map((line, i) => i === index ? { ...line, ...patch } : line) });
  // A saved quotation shows the weights it was issued with; edits are weighed again, as saving will.
  const weightOf = ({ weightGrams, ...spec }: Loaded["lines"][number]) => (!dirty && weightGrams !== undefined ? weightGrams : specWeightGrams(spec, config));
  const amounts = data.lines.map(line => lineAmount(line, weightOf(line)));
  const totals = quotationTotals(amounts, data.vat_percent);
  const number = data.id ? `QS-${String(data.id).padStart(4, "0")}` : "";
  const describe = (l: QuoteLine) => [pick(BAG_LABELS[l.type]), pick(RESIN_LABELS[l.resin]), `${l.width}×${l.length} ${tx("سم", "cm")}`,
    l.gusset ? `${tx("ثنية", "gusset")} ${l.gusset}` : "", `${l.thickness} µm`, l.color,
    l.front || l.back ? `${tx("طباعة", "print")}: ${[l.front && tx("أمامي", "front"), l.back && tx("خلفي", "back")].filter(Boolean).join(" + ")}` : "", l.note].filter(Boolean).join("، ");

  const save = async () => {
    const quotation = { customer_name: data.customer_name, phone: data.phone, vat_percent: data.vat_percent, valid_days: data.valid_days, notes: data.notes,
      lines: data.lines.map(({ weightGrams: _weight, ...line }) => line) };
    if (!quotationSchema.safeParse(quotation).success) { setError(tx("أكمل اسم العميل وتحقق من القيم", "Enter the customer name and check the values")); return; }
    setBusy(true); setError("");
    try { setData(await studioApi<Loaded>(path, "PUT", { revision: data.revision, quotation })); setDirty(false); }
    catch (e) { setError((e as Error).message); }
    setBusy(false);
  };
  const print = () => printReport({
    title: `${tx("عرض سعر", "Quotation")} ${number}`,
    meta: [[tx("العميل", "Customer"), data.customer_name], [tx("الواتساب", "WhatsApp"), data.phone || "—"], [tx("التاريخ", "Date"), data.created_at!.slice(0, 10)],
      [tx("صالح لمدة", "Valid for"), `${data.valid_days} ${tx("يوم", "days")}`], ...(data.notes ? [[tx("ملاحظات", "Notes"), data.notes] as [string, string]] : [])],
    columns: ["#", tx("المواصفات", "Specification"), tx("الكمية (كيس)", "Quantity (bags)"), tx("السعر", "Price"), tx("المبلغ (ر.س)", "Amount (SAR)")]
      .map((label, i) => ({ label, width: ["5%", "50%", "14%", "16%", "15%"][i] })),
    rows: data.lines.map((l, i) => [String(i + 1), describe(l), num(l.quantity, 0), `${money(l.price)} ${pick(PRICE_UNIT_LABELS[l.unit])}`, money(amounts[i])]),
    totals: [[tx("المجموع", "Subtotal"), money(totals.subtotal)], [`${tx("الضريبة", "VAT")} ${data.vat_percent}%`, money(totals.vat)], [tx("الإجمالي ر.س", "Total SAR"), money(totals.total)]],
  }).catch(e => setError(e.message));
  const phone = phoneDigits(data.phone);
  const message = [`${tx("عرض سعر", "Quotation")} ${number}`, data.customer_name,
    ...data.lines.map((l, i) => `${i + 1}) ${describe(l)} — ${num(l.quantity, 0)} ${tx("كيس", "bags")} — ${money(l.price)} ${pick(PRICE_UNIT_LABELS[l.unit])} = ${money(amounts[i])}`),
    `${tx("المجموع", "Subtotal")}: ${money(totals.subtotal)}`, `${tx("الضريبة", "VAT")} ${data.vat_percent}%: ${money(totals.vat)}`,
    `${tx("الإجمالي", "Total")}: ${money(totals.total)} ${tx("ر.س", "SAR")}`, `${tx("صالح لمدة", "Valid for")} ${data.valid_days} ${tx("يوم", "days")}`, data.notes].filter(Boolean).join("\n");

  const numberField = (label: string, value: number, apply: (v: number) => void, step = 0.5) =>
    <label><span>{label}</span><input type="number" inputMode="decimal" min={0} step={step} value={value} onChange={e => apply(Math.max(0, Number(e.target.value) || 0))} /></label>;

  return <section className="panel studio-list">
    <div className="studio-bar">
      <button type="button" className="btn btn-muted" onClick={back} title={tx("رجوع", "Back")} aria-label={tx("رجوع", "Back")}><ArrowRight size={15} /></button>
      <strong>{number || tx("عرض سعر جديد", "New quotation")}</strong>
      <button type="button" className="btn btn-primary" disabled={busy || !dirty} onClick={() => void save()}><Save size={15} />{tx("حفظ", "Save")}</button>
      <button type="button" className="btn btn-muted" disabled={dirty || !data.id} onClick={() => void print()}><Printer size={15} />{tx("طباعة", "Print")}</button>
      {!dirty && data.id && phone && <a className="btn btn-muted" href={`https://wa.me/${phone}?text=${encodeURIComponent(message)}`} target="_blank" rel="noopener noreferrer"><MessageCircle size={15} />{tx("إرسال بالواتساب", "Send on WhatsApp")}</a>}
    </div>
    {error && <div className="error" role="alert">{error}</div>}
    <div className="studio-grid">
      <label><span>{tx("العميل", "Customer")}</span><input maxLength={120} value={data.customer_name} onChange={e => change({ customer_name: e.target.value })} /></label>
      <label><span>{tx("رقم الواتساب", "WhatsApp number")}</span><input type="tel" dir="ltr" maxLength={20} value={data.phone} onChange={e => change({ phone: e.target.value })} /></label>
      {numberField(tx("الضريبة %", "VAT %"), data.vat_percent, v => change({ vat_percent: Math.min(100, v) }), 1)}
      <label><span>{tx("الصلاحية", "Validity")}</span><select value={data.valid_days} onChange={e => change({ valid_days: Number(e.target.value) })}>
        {[...new Set([data.valid_days, 7, 15, 30, 60, 90])].sort((a, b) => a - b).map(v => <option key={v} value={v}>{v} {tx("يوم", "days")}</option>)}</select></label>
      <label><span>{tx("ملاحظات", "Notes")}</span><textarea rows={2} maxLength={1000} value={data.notes} onChange={e => change({ notes: e.target.value })} /></label>
    </div>
    {data.lines.map((line, i) => <fieldset key={i} className="studio-quote-line">
      <legend>{tx("كيس", "Bag")} {i + 1} · {money(amounts[i])} {tx("ر.س", "SAR")} · {num(weightOf(line))} {tx("جم", "g")}</legend>
      <div className="studio-grid">
        <label><span>{tx("النوع", "Type")}</span><select value={line.type} onChange={e => setLine(i, { type: e.target.value as QuoteLine["type"] })}>{BAG_TYPES.map(v => <option key={v} value={v}>{pick(BAG_LABELS[v])}</option>)}</select></label>
        <label><span>{tx("الخامة", "Material")}</span><select value={line.resin} onChange={e => setLine(i, { resin: e.target.value as QuoteLine["resin"] })}>{RESINS.map(v => <option key={v} value={v}>{pick(RESIN_LABELS[v])}</option>)}</select></label>
        {numberField(tx("العرض سم", "Width cm"), line.width, width => setLine(i, { width: Math.min(500, width) }))}
        {numberField(tx("الطول سم", "Length cm"), line.length, length => setLine(i, { length: Math.min(500, length) }))}
        {numberField(tx("الثنية سم", "Gusset cm"), line.gusset, gusset => setLine(i, { gusset: Math.min(500, gusset) }))}
        {numberField(tx("السماكة µm", "Thickness µm"), line.thickness, thickness => setLine(i, { thickness: Math.min(1000, thickness) }), 1)}
        <label><span>{tx("اللون", "Colour")}</span><input type="color" value={line.color} onChange={e => setLine(i, { color: e.target.value })} /></label>
        <label><span>{tx("طباعة أمامية", "Front print")}</span><input type="checkbox" checked={line.front} onChange={e => setLine(i, { front: e.target.checked })} /></label>
        <label><span>{tx("طباعة خلفية", "Back print")}</span><input type="checkbox" checked={line.back} onChange={e => setLine(i, { back: e.target.checked })} /></label>
        {numberField(tx("الكمية (كيس)", "Quantity (bags)"), line.quantity, quantity => setLine(i, { quantity: Math.min(1_000_000_000, Math.round(quantity)) }), 1)}
        <label><span>{tx("وحدة السعر", "Price unit")}</span><select value={line.unit} onChange={e => setLine(i, { unit: e.target.value as QuoteLine["unit"] })}>{PRICE_UNITS.map(v => <option key={v} value={v}>{pick(PRICE_UNIT_LABELS[v])}</option>)}</select></label>
        {numberField(tx("السعر ر.س", "Price SAR"), line.price, price => setLine(i, { price: Math.min(1_000_000, price) }), 0.01)}
        <label><span>{tx("وصف إضافي", "Extra description")}</span><input maxLength={300} value={line.note} onChange={e => setLine(i, { note: e.target.value })} /></label>
      </div>
      <div className="studio-bar">
        {data.lines.length < MAX_BAGS && <button type="button" className="btn btn-plain" title={tx("نسخ البند", "Duplicate line")} aria-label={tx("نسخ البند", "Duplicate line")} onClick={() => change({ lines: [...data.lines, { ...line }] })}><Plus size={15} /></button>}
        {data.lines.length > 1 && <button type="button" className="btn btn-plain" title={tx("حذف البند", "Remove line")} aria-label={tx("حذف البند", "Remove line")} onClick={() => change({ lines: data.lines.filter((_, x) => x !== i) })}><Trash2 size={15} /></button>}
      </div>
    </fieldset>)}
    <p><b>{tx("المجموع", "Subtotal")}: {money(totals.subtotal)} · {tx("الضريبة", "VAT")}: {money(totals.vat)} · {tx("الإجمالي", "Total")}: {money(totals.total)} {tx("ر.س", "SAR")}</b></p>
  </section>;
}
