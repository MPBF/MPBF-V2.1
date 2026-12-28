import { Eye, FileText, FolderOpen, MessageCircle, Printer } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { BAG_LABELS, type BagType } from "../../../../shared/studio";
import { printReport } from "../erp/erp-shared";
import QuotationEditor, { type QuoteSource } from "./QuotationEditor";
import { num, pick, studioApi, tx } from "./util";

type Row = { key: string; source: QuoteSource; id: number; customer: string; phone: string; bags: string; status: string;
  date: string; quoted: boolean; notes: string; project?: number; version?: number };
const STATUSES: Record<string, [string, string]> = {
  new: ["جديد", "New"], in_progress: ["قيد التسعير", "In progress"], done: ["مكتمل", "Done"], cancelled: ["ملغى", "Cancelled"],
};
const SOURCES: Record<QuoteSource, [string, string]> = { design: ["صفحة التصميم", "Design page"], project: ["الاستوديو", "Studio"] };
const describe = (b: { type: BagType; width: number; length: number; quantity: number }) =>
  `${pick(BAG_LABELS[b.type])} ${b.width}×${b.length} (${num(b.quantity, 0)})`;

export default function QuoteRequests({ canHandle, onOpen }: { canHandle: boolean; onOpen: (id: number, version?: number) => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [source, setSource] = useState("all");
  const [selected, setSelected] = useState<string[]>([]);
  const [quoting, setQuoting] = useState<Row | null>(null);
  const [images, setImages] = useState<{ id: number; list: (string | null)[] } | null>(null);

  const load = useCallback(() => {
    Promise.all([studioApi<any[]>("/quotes"), canHandle ? studioApi<any[]>("/design-requests") : Promise.resolve([])]).then(([internal, external]) => {
      setRows([
        ...external.map((r): Row => ({ key: `d${r.id}`, source: "design", id: r.id, customer: r.name || "—", phone: r.phone, bags: r.bags.map(describe).join(" ، "),
          status: r.status, date: r.created_at, quoted: Boolean(r.quotation_id), notes: "" })),
        ...internal.map((r): Row => ({ key: `p${r.id}`, source: "project", id: r.id, customer: tx(r.customer_name_ar || r.customer_name || r.name, r.customer_name || r.customer_name_ar || r.name),
          phone: "", bags: describe(r.design), status: r.status, date: r.created_at, quoted: Boolean(r.quotation_id), notes: r.notes ?? "", project: r.project_id, version: r.version })),
      ].sort((a, b) => b.date.localeCompare(a.date)));
    }).catch(e => setError(e.message));
  }, [canHandle]);
  useEffect(load, [load]);

  if (quoting) return <QuotationEditor source={quoting.source} requestId={quoting.id} onClose={() => { setQuoting(null); load(); }} />;
  const shown = (rows ?? []).filter(r => (status === "all" || r.status === status) && (source === "all" || r.source === source)
    && `${r.customer} ${r.phone} ${r.bags} ${r.id}`.toLowerCase().includes(search.toLowerCase()));
  const run = async (work: () => Promise<unknown>) => { setError(""); try { await work(); } catch (e) { setError((e as Error).message); } };
  const columns = [tx("رقم", "No."), tx("المصدر", "Source"), tx("العميل", "Customer"), tx("الواتساب", "WhatsApp"), tx("الأكياس", "Bags"), tx("الحالة", "Status"), tx("التاريخ", "Date")];
  const cells = (r: Row) => [String(r.id), pick(SOURCES[r.source]), r.customer, r.phone || "—", r.bags, pick(STATUSES[r.status]), r.date.slice(0, 10)];
  const print = () => run(() => {
    const chosen = shown.filter(r => !selected.length || selected.includes(r.key));
    return printReport({ title: tx("طلبات عروض الأسعار", "Quote requests"), meta: [], totals: [[tx("العدد", "Count"), String(chosen.length)]],
      columns: columns.map((label, i) => ({ label, width: ["7%", "11%", "17%", "15%", "29%", "10%", "11%"][i] })), rows: chosen.map(cells) });
  });

  return <section className="panel studio-list">
    <div className="studio-bar">
      <input type="search" className="search" placeholder={tx("بحث بالعميل أو الرقم", "Search customer or number")} aria-label={tx("بحث", "Search")} value={search} onChange={e => setSearch(e.target.value)} />
      <select aria-label={tx("الحالة", "Status")} value={status} onChange={e => { setStatus(e.target.value); setSelected([]); }}>
        <option value="all">{tx("كل الحالات", "All statuses")}</option>{Object.entries(STATUSES).map(([key, label]) => <option key={key} value={key}>{pick(label)}</option>)}</select>
      {canHandle && <select aria-label={tx("المصدر", "Source")} value={source} onChange={e => { setSource(e.target.value); setSelected([]); }}>
        <option value="all">{tx("كل المصادر", "All sources")}</option>{Object.entries(SOURCES).map(([key, label]) => <option key={key} value={key}>{pick(label)}</option>)}</select>}
      <button type="button" className="btn btn-muted" title={tx("طباعة المحدد أو الكل", "Print selected or all")} aria-label={tx("طباعة", "Print")} onClick={() => void print()} disabled={!shown.length}><Printer size={15} /></button>
    </div>
    {error && <div className="error" role="alert">{error}</div>}
    {images && <div className="studio-compare">{images.list.map((src, i) => <figure key={i}>{src ? <img src={src} alt="" /> : <div className="empty">{tx("لا توجد صورة", "No image")}</div>}
      <figcaption className="cell-sub">#{images.id} · {tx("كيس", "Bag")} {i + 1}</figcaption></figure>)}
      <button type="button" className="btn btn-muted" onClick={() => setImages(null)}>{tx("إغلاق", "Close")}</button></div>}
    <div className="table-wrap studio-table"><table>
      <thead><tr><th><input type="checkbox" aria-label={tx("تحديد الكل", "Select all")} checked={shown.length > 0 && shown.every(r => selected.includes(r.key))}
        onChange={e => setSelected(e.target.checked ? shown.map(r => r.key) : [])} /></th><th />{columns.map(c => <th key={c}>{c}</th>)}</tr></thead>
      <tbody>{shown.map(r => <tr key={r.key}>
        <td><input type="checkbox" aria-label={`${r.customer} ${r.id}`} checked={selected.includes(r.key)} onChange={e => setSelected(list => e.target.checked ? [...list, r.key] : list.filter(x => x !== r.key))} /></td>
        <td><div className="actions">
          {canHandle && <button type="button" className={`btn ${r.quoted ? "btn-muted" : "btn-primary"}`} onClick={() => setQuoting(r)}><FileText size={15} />{r.quoted ? tx("عرض السعر", "Quotation") : tx("تحويل لعرض سعر", "Make quotation")}</button>}
          {r.source === "design" ? <>
            <button type="button" className="btn btn-plain" title={tx("صور التصميم", "Design images")} aria-label={tx("صور التصميم", "Design images")} onClick={() => void run(async () => setImages({ id: r.id, list: await studioApi(`/design-requests/${r.id}/images`) }))}><Eye size={16} /></button>
            <a className="btn btn-plain" title={tx("محادثة واتساب", "WhatsApp chat")} aria-label={tx("محادثة واتساب", "WhatsApp chat")} href={`https://wa.me/${r.phone}`} target="_blank" rel="noopener noreferrer"><MessageCircle size={16} /></a>
          </> : <button type="button" className="btn btn-plain" title={tx("فتح التصميم", "Open design")} aria-label={tx("فتح التصميم", "Open design")} onClick={() => onOpen(r.project!, r.version)}><FolderOpen size={16} /></button>}
        </div></td>
        {cells(r).map((value, i) => <td key={i} data-label={columns[i]} title={i === 2 ? r.notes : undefined}>
          {i === 5 && canHandle ? <select value={r.status} aria-label={columns[i]} onChange={e => void run(async () => {
              await studioApi(r.source === "design" ? `/design-requests/${r.id}` : `/quotes/${r.id}`, "PUT", { status: e.target.value }); load(); })}>
            {Object.entries(STATUSES).map(([key, label]) => <option key={key} value={key}>{pick(label)}</option>)}</select>
            : i === 3 ? <bdi dir="ltr">{value}</bdi> : value}</td>)}
      </tr>)}</tbody>
    </table>{!shown.length && <div className="empty">{rows ? tx("لا توجد سجلات", "No records") : tx("جارٍ التحميل…", "Loading…")}</div>}</div>
  </section>;
}
