import { useEffect, useState } from "react";
import { ArchiveRestore, Printer } from "lucide-react";
import { api, type Row } from "../lib/app-api";
import { printReport, tx } from "../pages/erp/erp-shared";
import "../pages/erp/erp.css";

const STATUS: Record<string, [string, string]> = {
  waiting: ["انتظار", "Waiting"], on_hold: ["معلّق", "On hold"], for_production: ["جاهز للإنتاج", "Ready for production"], in_production: ["قيد الإنتاج", "In production"],
  paused: ["متوقف", "Paused"], cancelled: ["ملغي", "Cancelled"], completed: ["مكتمل", "Completed"], delivered: ["مسلّم", "Delivered"], archived: ["مؤرشف", "Archived"],
};
const statusText = (value: unknown) => { const pair = STATUS[String(value)]; return pair ? tx(pair[0], pair[1]) : String(value); };
const day = (value: unknown) => value ? String(value).slice(0, 10) : "—";

export default function OrderArchive({ refreshToken }: { refreshToken: number }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [selected, setSelected] = useState<number[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      api(`/orders/archive?search=${encodeURIComponent(search.trim())}`)
        .then(result => { if (active) { setRows(result); setSelected([]); setError(""); } })
        .catch(reason => { if (active) setError(reason.message); });
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [search, version, refreshToken]);

  const shown = (rows ?? []).filter(row => status === "all" || row.status === status);
  const chosen = shown.filter(row => selected.includes(Number(row.id)));
  const statuses = [...new Set((rows ?? []).map(row => String(row.status)))];
  const customer = (row: Row) => String(tx(String(row.customer_name_ar || row.customer_name || "—"), String(row.customer_name || row.customer_name_ar || "—")));
  const actor = (row: Row) => String(tx(String(row.archived_by_name_ar || row.archived_by_name || "—"), String(row.archived_by_name || row.archived_by_name_ar || "—")));
  const headers = [tx("رقم الطلب", "Order no."), tx("العميل", "Customer"), tx("الحالة", "Status"), tx("أوامر الإنتاج", "Production orders"),
    tx("الكمية كجم", "Quantity kg"), tx("تاريخ الطلب", "Order date"), tx("تاريخ الأرشفة", "Archived on"), tx("أرشفه", "Archived by")];
  const cells = (row: Row) => [String(row.order_number), customer(row), statusText(row.status), String(row.production_orders),
    Number(row.quantity_kg).toLocaleString("en-US", { maximumFractionDigits: 2 }), day(row.created_at), day(row.archived_at), actor(row)];

  const restore = async (ids: number[]) => {
    if (!ids.length || !window.confirm(`${tx("إلغاء أرشفة الطلبات المحددة؟ تعود بحالتها السابقة، وتُضاف لطوابير الماكينات يدوياً.", "Restore the selected orders? They keep their previous status; add them to machine queues again by hand.")}\n\n${ids.length}`)) return;
    setBusy(true); setError("");
    try {
      await api("/orders/unarchive", { method: "POST", body: JSON.stringify({ ids }) });
      setVersion(value => value + 1);
    } catch (reason) { setError((reason as Error).message); }
    setBusy(false);
  };
  const print = () => printReport({
    title: tx("الطلبات المؤرشفة", "Archived orders"),
    meta: [[tx("العدد", "Count"), String((chosen.length ? chosen : shown).length)]],
    columns: headers.map((label, i) => ({ label, width: ["11%", "23%", "10%", "8%", "11%", "12%", "12%", "13%"][i] })),
    rows: (chosen.length ? chosen : shown).map(cells), totals: [],
  }).catch(reason => setError(reason.message));

  return <section className="panel erp-panel">
    <div className="erp-toolbar">
      <input type="search" maxLength={100} value={search} onChange={event => setSearch(event.target.value)} placeholder={tx("بحث برقم الطلب أو العميل", "Search order or customer")} aria-label={tx("بحث برقم الطلب أو العميل", "Search order or customer")} />
      <select value={status} onChange={event => { setStatus(event.target.value); setSelected([]); }} aria-label={tx("الحالة", "Status")}>
        <option value="all">{tx("كل الحالات", "All statuses")}</option>
        {statuses.map(value => <option key={value} value={value}>{statusText(value)}</option>)}
      </select>
      <button type="button" className="btn btn-muted" disabled={busy || !chosen.length || chosen.length > 100} onClick={() => void restore(chosen.map(row => Number(row.id)))}>
        <ArchiveRestore size={16} aria-hidden /> {tx("إلغاء الأرشفة", "Restore")} {chosen.length || ""}
      </button>
      <button type="button" className="btn btn-muted" disabled={!shown.length} onClick={print} title={tx("طباعة", "Print")} aria-label={tx("طباعة", "Print")}><Printer size={16} aria-hidden /></button>
    </div>
    {error && <p role="alert" className="erp-error">{error}</p>}
    {!rows ? !error && <p className="empty" role="status">{tx("جارٍ التحميل…", "Loading…")}</p> : !shown.length
      ? <p className="empty">{tx("لا توجد طلبات مؤرشفة", "No archived orders")}</p>
      : <div className="table-wrap" style={{ display: "block", overflowX: "auto" }}><table className="erp-table" style={{ display: "table" }}>
        <thead><tr>
          <th><input type="checkbox" aria-label={tx("تحديد الكل", "Select all")} checked={chosen.length === shown.length}
            onChange={() => setSelected(chosen.length === shown.length ? [] : shown.map(row => Number(row.id)))} /></th>
          {headers.map(header => <th key={header}>{header}</th>)}<th />
        </tr></thead>
        <tbody>{shown.map(row => <tr key={String(row.id)}>
          <td><input type="checkbox" aria-label={`${tx("تحديد", "Select")} ${row.order_number}`} checked={selected.includes(Number(row.id))}
            onChange={() => setSelected(list => list.includes(Number(row.id)) ? list.filter(id => id !== Number(row.id)) : [...list, Number(row.id)])} /></td>
          {cells(row).map((value, i) => <td key={i}>{value}</td>)}
          <td><button type="button" className="btn btn-plain" disabled={busy} title={tx("إلغاء الأرشفة", "Restore")} aria-label={`${tx("إلغاء أرشفة", "Restore")} ${row.order_number}`} onClick={() => void restore([Number(row.id)])}><ArchiveRestore size={17} /></button></td>
        </tr>)}</tbody>
      </table></div>}
  </section>;
}
