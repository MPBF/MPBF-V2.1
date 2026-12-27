import { Columns2, FolderOpen, Printer, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { BAG_LABELS, RESIN_LABELS, type BagType, type Resin } from "../../../../shared/studio";
import { printReport } from "../erp/erp-shared";
import { num, pick, studioApi, tx } from "./util";

type Row = Record<string, any>;
const STATUSES: Record<string, [string, string]> = {
  new: ["جديد", "New"], in_progress: ["قيد التسعير", "In progress"], done: ["مكتمل", "Done"], cancelled: ["ملغى", "Cancelled"],
};
const day = (value: string) => value.slice(0, 10);
const customer = (row: Row) => (tx("ar", "en") === "ar" ? row.customer_name_ar || row.customer_name : row.customer_name || row.customer_name_ar) || "—";

export default function StudioLists({ kind, canHandle, onOpen }: { kind: "projects" | "quotes"; canHandle: boolean; onOpen: (id: number, version?: number) => void }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [selected, setSelected] = useState<number[]>([]);
  const [compare, setCompare] = useState<Row[] | null>(null);
  const load = useCallback(() => { studioApi<Row[]>(`/${kind}`).then(setRows).catch(e => setError(e.message)); }, [kind]);
  useEffect(() => { setRows([]); setSelected([]); setCompare(null); setFilter("all"); setError(""); load(); }, [load]);

  const projects = kind === "projects";
  const shown = rows.filter(row => `${row.name} ${customer(row)} ${row.id}`.toLowerCase().includes(search.toLowerCase())
    && (filter === "all" || (projects ? (row.design?.type ?? row.type) === filter : row.status === filter)));
  const run = async (work: () => Promise<unknown>) => { setError(""); try { await work(); } catch (e) { setError((e as Error).message); } };
  const type = (row: Row) => pick(BAG_LABELS[(row.type ?? row.design?.type) as BagType]);
  const size = (row: Row) => `${row.width ?? row.design?.width}×${row.length ?? row.design?.length}`;
  const columns = [tx("المشروع", "Project"), tx("العميل", "Customer"), tx("النوع", "Type"), tx("المقاس سم", "Size cm"), tx("الوزن جم", "Weight g"),
    projects ? tx("الإصدار", "Version") : tx("الحالة", "Status"), tx("التاريخ", "Date")];
  const cells = (row: Row) => [row.name, customer(row), type(row), size(row), num(row.weight_grams),
    projects ? `${row.current_version}${row.approved_at ? " ✓" : ""}` : pick(STATUSES[row.status]), day(projects ? row.updated_at : row.created_at)];

  const print = () => run(() => printReport({
    title: projects ? tx("مشاريع استوديو مودرن", "Modern Studio projects") : tx("طلبات عروض الأسعار", "Quote requests"),
    meta: [], totals: [[tx("العدد", "Count"), String((selected.length || shown.length))]],
    columns: columns.map((label, i) => ({ label, width: ["22%", "22%", "14%", "11%", "9%", "10%", "12%"][i] })),
    rows: shown.filter(row => !selected.length || selected.includes(row.id)).map(cells),
  }));
  const openCompare = () => run(async () => {
    const found = await Promise.all(selected.map(id => studioApi(`/projects/${id}`)));
    setCompare(found.map(f => ({ name: f.project.name, ...f.version })));
  });
  const fields: [string, (row: Row) => string][] = [
    [tx("النوع", "Type"), r => pick(BAG_LABELS[r.design.type as BagType])], [tx("الخامة", "Material"), r => pick(RESIN_LABELS[r.design.resin as Resin])],
    [tx("العرض × الطول", "Width × length"), r => `${r.design.width} × ${r.design.length}`],
    [tx("الثنيات", "Gussets"), r => `${r.design.gussetRight} / ${r.design.gussetLeft} / ${r.design.gussetBottom}`],
    [tx("السماكة µm", "Thickness µm"), r => String(r.design.thickness)], [tx("الوزن جم", "Weight g"), r => num(r.weight_grams)],
  ];

  return <section className="panel studio-list">
    <div className="studio-bar">
      <input type="search" className="search" placeholder={tx("بحث بالمشروع أو العميل", "Search project or customer")} value={search} onChange={e => setSearch(e.target.value)} />
      <select aria-label={tx("تصفية", "Filter")} value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="all">{tx("الكل", "All")}</option>
        {Object.entries(projects ? BAG_LABELS : STATUSES).map(([key, label]) => <option key={key} value={key}>{pick(label)}</option>)}
      </select>
      <button type="button" className="btn btn-muted" title={tx("طباعة المحدد أو الكل", "Print selected or all")} aria-label={tx("طباعة", "Print")} onClick={() => void print()} disabled={!shown.length}><Printer size={15} /></button>
      {projects && <button type="button" className="btn btn-muted" title={tx("قارن تصميمين محددين", "Compare two selected designs")} aria-label={tx("مقارنة", "Compare")} disabled={selected.length !== 2} onClick={() => void openCompare()}><Columns2 size={15} /></button>}
    </div>
    {error && <div className="error" role="alert">{error}</div>}
    {compare && <div className="studio-compare">{compare.map((entry, i) => <div key={i}>
      <strong>{entry.name} · {entry.version}</strong>{entry.snapshot && <img src={entry.snapshot} alt="" />}
      <table><tbody>{fields.map(([label, value]) => <tr key={label}><td>{label}</td><td className={value(compare[0]) !== value(compare[1]) ? "studio-diff" : ""}>{value(entry)}</td></tr>)}</tbody></table>
    </div>)}<button type="button" className="btn btn-muted" onClick={() => setCompare(null)}>{tx("إغلاق", "Close")}</button></div>}
    <div className="table-wrap studio-table"><table>
      <thead><tr><th><input type="checkbox" aria-label={tx("تحديد الكل", "Select all")} checked={shown.length > 0 && shown.every(r => selected.includes(r.id))}
        onChange={e => setSelected(e.target.checked ? shown.map(r => r.id) : [])} /></th>{columns.map(c => <th key={c}>{c}</th>)}<th /></tr></thead>
      <tbody>{shown.map(row => <tr key={row.id}>
        <td><input type="checkbox" aria-label={row.name} checked={selected.includes(row.id)} onChange={e => setSelected(list => e.target.checked ? [...list, row.id] : list.filter(x => x !== row.id))} /></td>
        {cells(row).map((value, i) => <td key={i} data-label={columns[i]} title={!projects && i === 0 ? row.notes ?? "" : undefined}>
          {!projects && i === 5 && canHandle ? <select value={row.status} aria-label={columns[i]} onChange={e => void run(async () => { await studioApi(`/quotes/${row.id}`, "PUT", { status: e.target.value }); load(); })}>
            {Object.entries(STATUSES).map(([key, label]) => <option key={key} value={key}>{pick(label)}</option>)}</select> : value}</td>)}
        <td><div className="actions">
          <button type="button" className="btn btn-plain" title={tx("فتح", "Open")} aria-label={tx("فتح", "Open")} onClick={() => onOpen(projects ? row.id : row.project_id, projects ? undefined : row.version)}><FolderOpen size={16} /></button>
          {projects && <button type="button" className="btn btn-plain" title={tx("حذف", "Delete")} aria-label={tx("حذف", "Delete")} onClick={() => {
            if (window.confirm(tx(`حذف المشروع «${row.name}» وكل إصداراته؟`, `Delete "${row.name}" and all its versions?`)))
              void run(async () => { await studioApi(`/projects/${row.id}`, "DELETE"); load(); });
          }}><Trash2 size={16} /></button>}
        </div></td>
      </tr>)}</tbody>
    </table>{!shown.length && <div className="empty">{tx("لا توجد سجلات", "No records")}</div>}</div>
  </section>;
}
