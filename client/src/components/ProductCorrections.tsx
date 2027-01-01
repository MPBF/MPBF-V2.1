import { Download, Printer, Save } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { MAX_PACKAGE_KG, MIN_PACKAGE_KG, packageWeight, trimZeroDecimals, type WeightProblem } from "../../../shared/product-corrections";
import { translateError } from "../i18n";
import { api, latinDigits } from "../lib/app-api";
import { loadReportBranding } from "../lib/report-branding";
import { count, searchKey, tx } from "../pages/erp/erp-shared";
import { PRODUCT_SELECT_VALUES } from "./customer-product-controls";
import "./product-corrections.css";

type Product = {
  id: number; customer_name: string | null; customer_name_ar: string | null; item_name: string | null; item_name_ar: string | null;
  size_caption: string | null; cutting_unit: string | null; unit_weight_kg: string | null; unit_quantity: number | null;
  package_weight_kg: string | null; left_facing: string | null; right_facing: string | null; problem?: WeightProblem;
};
type Draft = { weight: string; quantity: string };

const named = (ar: string | null, en: string | null) => tx(ar || en || "—", en || "—");
const customer = (p: Product) => named(p.customer_name_ar, p.customer_name);
const item = (p: Product) => named(p.item_name_ar, p.item_name);
const number = (value: string | number | null) => value === null ? "—" : String(Number(value));
const problemLabel = (problem: WeightProblem) => ({
  high: tx("أعلى من 25 كجم", "Above 25 kg"), low: tx("أقل من 2 كجم", "Below 2 kg"),
  empty: tx("وزن فارغ", "Empty weight"), mismatch: tx("لا يطابق الحساب", "Calculation mismatch"),
})[problem];
const escapeHtml = (value: string) => value.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function downloadBackup(name: string, header: string, lines: string[]) {
  const csv = [header, ...lines].join("\r\n");
  const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name}-before-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const downloadFacingBackup = (rows: Product[]) => downloadBackup("facings", "product_id,left_facing,right_facing",
  rows.map((r) => `${r.id},${r.left_facing ?? ""},${r.right_facing ?? ""}`));

export default function ProductCorrections({ refreshToken }: { refreshToken: number }) {
  const [data, setData] = useState<{ weights: Product[]; facings: Product[]; sizes: Product[] } | null>(null);
  const [drafts, setDrafts] = useState<Record<number, Draft>>({});
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [search, setSearch] = useState("");
  const [problem, setProblem] = useState("");
  const [showFacings, setShowFacings] = useState(false);
  const [showSizes, setShowSizes] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    try { setData(await api("/customer-products/corrections")); }
    catch (reason) { setError(translateError((reason as Error).message)); }
  }, []);
  useEffect(() => { void load(); }, [load, refreshToken]);

  const term = searchKey(search);
  const rows = (data?.weights ?? []).filter((p) => (!problem || p.problem === problem) &&
    (!term || searchKey(`${p.id} ${customer(p)} ${item(p)} ${p.size_caption ?? ""}`).includes(term)));
  const picked = rows.filter((p) => selected.has(p.id));
  const draftOf = (p: Product): Draft => drafts[p.id] ?? { weight: p.unit_weight_kg === null ? "" : number(p.unit_weight_kg), quantity: p.unit_quantity === null ? "" : String(p.unit_quantity) };

  const validDraft = (p: Product) => {
    const draft = draftOf(p), total = packageWeight(draft.weight, draft.quantity);
    return total !== null && total >= MIN_PACKAGE_KG && total <= MAX_PACKAGE_KG && Number.isInteger(Number(draft.quantity));
  };
  const change = (p: Product) => ({
    unit_weight_kg: draftOf(p).weight, unit_quantity: Number(draftOf(p).quantity),
    previous: { unit_weight_kg: p.unit_weight_kg, unit_quantity: p.unit_quantity, package_weight_kg: p.package_weight_kg },
  });
  // Every edited line (even if filtered out of view) plus the ticked ones.
  const pending = (data?.weights ?? []).filter((p) => drafts[p.id] || picked.includes(p));
  const ready = pending.filter(validDraft);

  const saveAll = async () => {
    const skipped = pending.length - ready.length;
    if (!ready.length || !window.confirm(`${tx("عدد المنتجات التي ستُحفظ:", "Products to save:")} ${ready.length}${skipped ? `\n${tx("غير مكتملة ولن تُحفظ:", "Incomplete, will not be saved:")} ${skipped}` : ""}`)) return;
    setBusy(true); setError(""); setMessage("");
    try {
      downloadBackup("weights", "product_id,unit_weight_kg,unit_quantity,package_weight_kg",
        ready.map((p) => `${p.id},${p.unit_weight_kg ?? ""},${p.unit_quantity ?? ""},${p.package_weight_kg ?? ""}`));
      const result = await api("/customer-products/corrections/bulk", { method: "POST", body: JSON.stringify({ items: ready.map((p) => ({ id: p.id, ...change(p) })) }) });
      setMessage(`${tx("تم تحديث المنتجات:", "Products updated:")} ${result.updated}`);
      const saved = new Set(ready.map((p) => p.id));
      setDrafts((all) => Object.fromEntries(Object.entries(all).filter(([id]) => !saved.has(Number(id)))));
      setSelected(new Set());
      await load();
    } catch (reason) { setError(translateError((reason as Error).message)); }
    finally { setBusy(false); }
  };

  const save = async (p: Product) => {
    setBusy(true); setError(""); setMessage("");
    try {
      await api(`/customer-products/corrections/${p.id}`, { method: "PATCH", body: JSON.stringify(change(p)) });
      setMessage(`${tx("تم حفظ المنتج", "Saved product")} ${p.id}`);
      setDrafts(({ [p.id]: _saved, ...rest }) => rest);
      await load();
    } catch (reason) { setError(translateError((reason as Error).message)); }
    finally { setBusy(false); }
  };

  const zero = async () => {
    const facings = data?.facings ?? [];
    if (!facings.length || !window.confirm(`${tx("وضع 0 في الدخلات الفارغة لعدد المنتجات:", "Put 0 in empty facings for this many products:")} ${facings.length}`)) return;
    setBusy(true); setError(""); setMessage("");
    try {
      downloadFacingBackup(facings);
      const result = await api("/customer-products/corrections/zero-facings", { method: "POST", body: JSON.stringify({ ids: facings.map((p) => p.id) }) });
      setMessage(`${tx("تم تحديث المنتجات:", "Products updated:")} ${result.updated}`);
      setShowFacings(false);
      await load();
    } catch (reason) { setError(translateError((reason as Error).message)); }
    finally { setBusy(false); }
  };

  const backupSizes = (sizes: Product[]) => downloadBackup("sizes", "product_id,size_caption",
    sizes.map((p) => `${p.id},"${(p.size_caption ?? "").replace(/"/g, '""')}"`));

  const trim = async () => {
    const sizes = data?.sizes ?? [];
    if (!sizes.length || !window.confirm(`${tx("إزالة الأصفار العشرية من مقاس هذا العدد من المنتجات:", "Remove zero decimals from the size of this many products:")} ${sizes.length}`)) return;
    setBusy(true); setError(""); setMessage("");
    try {
      backupSizes(sizes);
      const result = await api("/customer-products/corrections/trim-sizes", { method: "POST", body: JSON.stringify({ ids: sizes.map((p) => p.id) }) });
      setMessage(`${tx("تم تحديث المنتجات:", "Products updated:")} ${result.updated}`);
      setShowSizes(false);
      await load();
    } catch (reason) { setError(translateError((reason as Error).message)); }
    finally { setBusy(false); }
  };

  const print = async () => {
    const target = window.open("", "_blank");
    if (!target) return setError(tx("اسمح بالنوافذ المنبثقة للطباعة", "Allow pop-ups to print"));
    try {
      const language = tx("ar", "en") as "ar" | "en";
      const brand = await loadReportBranding(language);
      const name = tx(brand.companyNameAr || brand.companyNameEn, brand.companyNameEn || brand.companyNameAr);
      const head = ["#", tx("العميل", "Customer"), tx("الصنف", "Item"), tx("المقاس", "Size"), tx("وزن الوحدة", "Unit weight"), tx("العدد", "Quantity"), tx("وزن العبوة", "Package weight"), tx("المشكلة", "Problem")];
      const body = (picked.length ? picked : rows).map((p) => [String(p.id), customer(p), item(p), p.size_caption ?? "—", number(p.unit_weight_kg), number(p.unit_quantity), number(p.package_weight_kg), problemLabel(p.problem!)]);
      const cells = (tag: string, values: string[]) => `<tr>${values.map((v) => `<${tag}>${escapeHtml(v)}</${tag}>`).join("")}</tr>`;
      target.document.write(`<!doctype html><html dir="${tx("rtl", "ltr")}" lang="${language}"><head><meta charset="utf-8"><title>${escapeHtml(tx("تصحيح الأوزان", "Weight corrections"))}</title>
<style>@page{size:A4;margin:10mm}body{font:10px sans-serif}header{display:flex;align-items:center;gap:10px}img{height:48px}table{width:100%;border-collapse:collapse}th,td{border:1px solid #999;padding:3px;text-align:center}thead{display:table-header-group}</style></head>
<body><header><img src="${brand.logoSrc}" alt=""><h2>${escapeHtml(name)} — ${escapeHtml(tx("تصحيح الأوزان", "Weight corrections"))}</h2></header><table><thead>${cells("th", head)}</thead><tbody>${body.map((r) => cells("td", r)).join("")}</tbody></table></body></html>`);
      target.document.close();
      target.focus();
      setTimeout(() => target.print(), 300);
    } catch (reason) { target.close(); setError((reason as Error).message); }
  };

  return <section className="panel pc-panel">
    {error && <p role="alert" className="error">{error}</p>}
    {message && <p role="status" className="pc-done">{message}</p>}
    {!data ? <p className="empty" role="status">{tx("جارٍ التحميل…", "Loading…")}</p> : <>
      <div className="pc-bar">
        <strong>{tx("دخلات جانبية فارغة:", "Empty facings:")} {count(data.facings.length)}</strong>
        {data.facings.length > 0 && <>
          <button type="button" className="btn btn-muted" onClick={() => setShowFacings(!showFacings)} aria-expanded={showFacings}>{showFacings ? tx("إخفاء القائمة", "Hide list") : tx("عرض المتأثرة", "Show affected")}</button>
          {showFacings && <>
            <button type="button" className="btn btn-muted" onClick={() => downloadFacingBackup(data.facings)}><Download size={15} aria-hidden /> {tx("القيم الحالية", "Current values")}</button>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void zero()}>{tx("وضع 0 في الفارغ", "Fill empty with 0")}</button>
          </>}
        </>}
      </div>
      {showFacings && <div className="pc-scroll pc-facings"><table>
        <thead><tr><th>#</th><th>{tx("العميل", "Customer")}</th><th>{tx("الصنف", "Item")}</th><th>{tx("المقاس", "Size")}</th><th>{tx("اليمين", "Right")}</th><th>{tx("اليسار", "Left")}</th></tr></thead>
        <tbody>{data.facings.map((p) => <tr key={p.id}><td>{p.id}</td><td>{customer(p)}</td><td>{item(p)}</td><td><bdi>{p.size_caption ?? "—"}</bdi></td><td>{number(p.right_facing)}</td><td>{number(p.left_facing)}</td></tr>)}</tbody>
      </table></div>}
      <div className="pc-bar">
        <strong>{tx("مقاسات بأصفار عشرية:", "Sizes with zero decimals:")} {count(data.sizes.length)}</strong>
        {data.sizes.length > 0 && <>
          <button type="button" className="btn btn-muted" onClick={() => setShowSizes(!showSizes)} aria-expanded={showSizes}>{showSizes ? tx("إخفاء القائمة", "Hide list") : tx("عرض المتأثرة", "Show affected")}</button>
          {showSizes && <>
            <button type="button" className="btn btn-muted" onClick={() => backupSizes(data.sizes)}><Download size={15} aria-hidden /> {tx("القيم الحالية", "Current values")}</button>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void trim()}>{tx("إزالة الأصفار", "Remove zeros")}</button>
          </>}
        </>}
      </div>
      {showSizes && <div className="pc-scroll pc-facings"><table>
        <thead><tr><th>#</th><th>{tx("العميل", "Customer")}</th><th>{tx("الصنف", "Item")}</th><th>{tx("المقاس الحالي", "Current size")}</th><th>{tx("بعد التصحيح", "Corrected")}</th></tr></thead>
        <tbody>{data.sizes.map((p) => <tr key={p.id}><td>{p.id}</td><td>{customer(p)}</td><td>{item(p)}</td><td><bdi>{p.size_caption}</bdi></td><td className="pc-done"><bdi>{trimZeroDecimals(p.size_caption ?? "")}</bdi></td></tr>)}</tbody>
      </table></div>}
      <div className="pc-bar">
        <strong>{tx("أوزان للمراجعة:", "Weights to review:")} {count(data.weights.length)}</strong>
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={tx("بحث بالعميل أو الصنف أو المقاس", "Search customer, item or size")} aria-label={tx("بحث", "Search")} />
        <select value={problem} onChange={(e) => setProblem(e.target.value)} aria-label={tx("نوع المشكلة", "Problem type")}>
          <option value="">{tx("كل المشاكل", "All problems")}</option>
          {(["high", "low", "empty", "mismatch"] as const).map((key) => <option key={key} value={key}>{problemLabel(key)}</option>)}
        </select>
        <button type="button" className="btn btn-primary" disabled={busy || !ready.length} onClick={() => void saveAll()}><Save size={15} aria-hidden /> {tx("حفظ الكل", "Save all")} ({count(ready.length)})</button>
        <button type="button" className="btn btn-muted" disabled={!rows.length} onClick={() => void print()}><Printer size={15} aria-hidden /> {tx("طباعة", "Print")} ({count(picked.length || rows.length)})</button>
      </div>
      <datalist id="pc-weights">{PRODUCT_SELECT_VALUES.unitWeightKg.map((v) => <option key={v} value={v} />)}</datalist>
      <datalist id="pc-quantities">{PRODUCT_SELECT_VALUES.packageQuantity.map((v) => <option key={v} value={v} />)}</datalist>
      {!rows.length ? <p className="empty">{tx("لا توجد سجلات", "No records")}</p> : <div className="pc-scroll"><table>
        <thead><tr>
          <th><input type="checkbox" aria-label={tx("تحديد كل النتائج", "Select all results")} checked={picked.length === rows.length}
            onChange={() => setSelected(picked.length === rows.length ? new Set() : new Set(rows.map((p) => p.id)))} /></th>
          <th>#</th><th>{tx("العميل / الصنف", "Customer / item")}</th><th>{tx("المقاس", "Size")}</th><th>{tx("المشكلة", "Problem")}</th>
          <th>{tx("وزن الوحدة (كجم)", "Unit weight (kg)")}</th><th>{tx("العدد", "Quantity")}</th><th>{tx("وزن العبوة", "Package weight")}</th><th>{tx("حفظ", "Save")}</th>
        </tr></thead>
        <tbody>{rows.map((p) => {
          const draft = draftOf(p);
          const total = packageWeight(draft.weight, draft.quantity);
          const valid = total !== null && total >= MIN_PACKAGE_KG && total <= MAX_PACKAGE_KG;
          const edit = (change: Partial<Draft>) => setDrafts((all) => ({ ...all, [p.id]: { ...draft, ...change } }));
          return <tr key={p.id}>
            <td><input type="checkbox" aria-label={`${tx("تحديد", "Select")} ${p.id}`} checked={selected.has(p.id)} onChange={() => setSelected((old) => { const next = new Set(old); if (!next.delete(p.id)) next.add(p.id); return next; })} /></td>
            <td>{p.id}</td><td><strong>{customer(p)}</strong><small>{item(p)}</small></td><td><bdi>{p.size_caption ?? "—"}</bdi></td>
            <td>{problemLabel(p.problem!)}<small>{tx("الحالي:", "Saved:")} {number(p.package_weight_kg)}</small></td>
            <td><input inputMode="decimal" list="pc-weights" value={draft.weight} aria-label={`${tx("وزن الوحدة", "Unit weight")} ${p.id}`} onChange={(e) => edit({ weight: latinDigits(e.target.value) })} /></td>
            <td><input inputMode="numeric" list="pc-quantities" value={draft.quantity} aria-label={`${tx("العدد", "Quantity")} ${p.id}`} onChange={(e) => edit({ quantity: latinDigits(e.target.value) })} /><small>{p.cutting_unit ? tx(p.cutting_unit, p.cutting_unit) : ""}</small></td>
            <td className={valid ? "pc-done" : "pc-bad"}>{total ?? "—"}</td>
            <td><button type="button" className="btn btn-plain" disabled={busy || !valid} onClick={() => void save(p)} aria-label={`${tx("حفظ", "Save")} ${p.id}`} title={valid ? tx("حفظ", "Save") : tx("يجب أن يكون بين 2 و25 كجم", "Must be between 2 and 25 kg")}><Save size={16} /></button></td>
          </tr>;
        })}</tbody>
      </table></div>}
    </>}
  </section>;
}
