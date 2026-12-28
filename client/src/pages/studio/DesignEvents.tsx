import { Printer, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { BAG_LABELS, DESIGN_EVENTS, DESIGN_EVENT_LABELS, type BagType, type DesignEvent } from "../../../../shared/studio";
import { printReport } from "../erp/erp-shared";
import { pick, studioApi, tx } from "./util";

type Row = { id: number; visitor: string; event: DesignEvent; detail: string | null; created_at: string };
const when = (value: string) => new Date(value).toLocaleString("en-GB", { timeZone: "Asia/Riyadh", dateStyle: "short", timeStyle: "short" });
const detail = (row: Row) => {
  if (!row.detail) return "—";
  if (row.detail in BAG_LABELS) return pick(BAG_LABELS[row.detail as BagType]);
  const request = /^request_(\d+)$/.exec(row.detail);
  return request ? `${tx("طلب رقم", "Request")} ${request[1]}` : row.detail;
};

export default function DesignEvents() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [event, setEvent] = useState("all");
  const [selected, setSelected] = useState<number[]>([]);
  const load = useCallback(() => { setError(""); studioApi<Row[]>("/design-events").then(setRows).catch(e => setError(e.message)); }, []);
  useEffect(load, [load]);
  const columns = [tx("الوقت", "Time"), tx("الحدث", "Event"), tx("التفاصيل", "Details"), tx("الزائر", "Visitor")];
  const cells = (r: Row) => [when(r.created_at), pick(DESIGN_EVENT_LABELS[r.event]), detail(r), r.visitor.slice(0, 6)];
  const shown = (rows ?? []).filter(r => (event === "all" || r.event === event) && cells(r).join(" ").toLowerCase().includes(search.toLowerCase()));
  const chosen = shown.filter(r => !selected.length || selected.includes(r.id));

  return <section className="panel studio-list">
    <div className="studio-bar">
      <input type="search" className="search" placeholder={tx("بحث", "Search")} aria-label={tx("بحث", "Search")} value={search} onChange={e => setSearch(e.target.value)} />
      <select aria-label={tx("الحدث", "Event")} value={event} onChange={e => { setEvent(e.target.value); setSelected([]); }}>
        <option value="all">{tx("كل الأحداث", "All events")}</option>{DESIGN_EVENTS.map(key => <option key={key} value={key}>{pick(DESIGN_EVENT_LABELS[key])}</option>)}</select>
      <button type="button" className="btn btn-muted" title={tx("تحديث", "Refresh")} aria-label={tx("تحديث", "Refresh")} onClick={load}><RefreshCw size={15} /></button>
      <button type="button" className="btn btn-muted" title={tx("طباعة المحدد أو الكل", "Print selected or all")} aria-label={tx("طباعة", "Print")} disabled={!shown.length}
        onClick={() => void printReport({ title: tx("سجل أحداث صفحة التصميم", "Design page event log"), meta: [], totals: [[tx("العدد", "Count"), String(chosen.length)]],
          columns: columns.map((label, i) => ({ label, width: ["22%", "30%", "33%", "15%"][i] })), rows: chosen.map(cells) }).catch(e => setError(e.message))}><Printer size={15} /></button>
      <small className="cell-sub">{tx("أحدث 1000 حدث", "Latest 1000 events")}</small>
    </div>
    {error && <div className="error" role="alert">{error}</div>}
    <div className="table-wrap studio-table"><table>
      <thead><tr><th><input type="checkbox" aria-label={tx("تحديد الكل", "Select all")} checked={shown.length > 0 && shown.every(r => selected.includes(r.id))}
        onChange={e => setSelected(e.target.checked ? shown.map(r => r.id) : [])} /></th>{columns.map(c => <th key={c}>{c}</th>)}</tr></thead>
      <tbody>{shown.map(r => <tr key={r.id}>
        <td><input type="checkbox" aria-label={String(r.id)} checked={selected.includes(r.id)} onChange={e => setSelected(list => e.target.checked ? [...list, r.id] : list.filter(x => x !== r.id))} /></td>
        {cells(r).map((value, i) => <td key={i} data-label={columns[i]}>{value}</td>)}
      </tr>)}</tbody>
    </table>{!shown.length && <div className="empty">{rows ? tx("لا توجد سجلات", "No records") : tx("جارٍ التحميل…", "Loading…")}</div>}</div>
  </section>;
}
