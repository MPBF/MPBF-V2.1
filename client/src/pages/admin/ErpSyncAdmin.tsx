import { Link2, Printer } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { api } from "../../lib/app-api";
import { amount, balanceText, count, printReport, searchKey, tx } from "../erp/erp-shared";
import "../erp/erp.css";

type Counts = { inserted: number; updated: number; missing: number };
type Run = { id: string; mode: string; dry_run: boolean; status: string; received: number; rejected: number; summary: { reason?: string; movements?: Counts } | null; started_at: string };
type PreviewRow = { change: string; source_database: string; entry_item_guid: string; date: string | null; account_name: string | null; voucher_no: string | null; debit: number | null; credit: number | null; old_debit: number | null; old_credit: number | null };
type Reconciliation = { source_database: string; data_year: number | null; movements: number; debit: number; credit: number; opening_rows: number; unkeyed: number; missing: number };
type Move = { id: number; date: string | null; type: string | null; voucher: string | null; description: string | null; opposite: string | null; debit: number; credit: number; balance: number };
type Statement = { opening: number; debit: number; credit: number; closing: number; rows: Move[] };
type Status = {
  schema_ready: boolean; enabled: boolean;
  keys: { id: number; name: string; prefix: string; expires_at: string; revoked_at: string | null; last_used_at: string | null; ip_restricted: boolean }[];
  runs: Run[]; totals: { movements: number; accounts: number; missing_movements: number; last_applied_at: string | null };
  errors: { kind: string; row_ref: string | null; code: string; field: string | null; created_at: string }[];
};
type Account = {
  account_key: number; name: string | null; missing: boolean; opening: number; debit: number; credit: number; balance: number; movements: number;
  customer_id: string | null; conflict: boolean; imported_balance: number | null; synced_total: number | null;
  suggestions: { customer_id: string; score: number; by: "tax" | "name" }[];
};
type Accounts = { unkeyed_movements: number; customers: { id: string; name: string | null; name_ar: string | null }[]; accounts: Account[] };

const when = (value: string | null) => value ? new Intl.DateTimeFormat("ar-SA-u-nu-latn", { calendar: "gregory", dateStyle: "short", timeStyle: "short", timeZone: "Asia/Riyadh" }).format(new Date(value)) : "—";
const PAGE = 100;

function useLoad<T>(path: string | null, refresh: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setData(null); setError("");
    if (path) api(path).then(result => { if (active) setData(result); }).catch(reason => { if (active) setError(reason.message); });
    return () => { active = false; };
  }, [path, refresh]);
  return { data, error };
}

/** Search, filter, selection, paging and A4 printing shared by every table on this tab. */
function DataTable<T>({ title, rows, id, columns, filters, search, extra, totals, meta = [] }: {
  title: string; rows: T[]; id: (row: T) => string; meta?: [string, string][];
  columns: { label: string; width: string; numeric?: boolean; value: (row: T) => string }[];
  filters?: [string, string, (row: T) => boolean][]; search: (row: T) => string;
  extra?: { label: string; cell: (row: T) => ReactNode }; totals?: (rows: T[]) => [string, string][];
}) {
  const [term, setTerm] = useState("");
  const [filter, setFilter] = useState(filters?.[0]?.[0] ?? "");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [page, setPage] = useState(0);
  const [error, setError] = useState("");
  const match = filters?.find(f => f[0] === filter)?.[2];
  const needle = searchKey(term);
  const filtered = rows.filter(row => (!match || match(row)) && (!needle || searchKey(search(row)).includes(needle)));
  useEffect(() => { setPage(0); setSelected(new Set()); }, [term, filter, rows.length]);
  const chosen = selected.size ? filtered.filter(row => selected.has(id(row))) : filtered;
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE)), current = Math.min(page, pages - 1);
  const print = () => printReport({
    title, meta: [...meta, [tx("عدد السجلات", "Rows"), count(chosen.length)]],
    columns: columns.map(c => ({ label: c.label, width: c.width, numeric: c.numeric })),
    rows: chosen.map(row => columns.map(c => c.value(row))), totals: totals?.(chosen) ?? [],
  }).catch(reason => setError(reason.message));
  return <>
    <div className="erp-toolbar">
      <input type="search" value={term} onChange={e => setTerm(e.target.value)} placeholder={tx("بحث", "Search")} aria-label={`${tx("بحث", "Search")}: ${title}`} />
      {filters && <select value={filter} onChange={e => setFilter(e.target.value)} aria-label={`${tx("تصفية", "Filter")}: ${title}`}>
        {filters.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>}
      <button type="button" className="btn btn-muted" disabled={!chosen.length} onClick={print} title={tx("طباعة المحدد أو النتائج", "Print selection or results")} aria-label={`${tx("طباعة", "Print")}: ${title}`}>
        <Printer size={16} aria-hidden /> {count(chosen.length)}</button>
    </div>
    {error && <p role="alert" className="erp-error">{error}</p>}
    {!filtered.length ? <p className="empty">{tx("لا توجد نتائج", "No results")}</p> : <div className="erp-scroll"><table className="erp-table">
      <thead><tr>
        <th><input type="checkbox" aria-label={tx("تحديد كل النتائج", "Select all results")} checked={selected.size === filtered.length}
          onChange={() => setSelected(selected.size === filtered.length ? new Set() : new Set(filtered.map(id)))} /></th>
        {columns.map(c => <th key={c.label}>{c.label}</th>)}{extra && <th>{extra.label}</th>}
      </tr></thead>
      <tbody>{filtered.slice(current * PAGE, (current + 1) * PAGE).map(row => <tr key={id(row)}>
        <td><input type="checkbox" aria-label={tx("تحديد الصف", "Select row")} checked={selected.has(id(row))}
          onChange={() => setSelected(previous => { const next = new Set(previous); if (!next.delete(id(row))) next.add(id(row)); return next; })} /></td>
        {columns.map(c => <td key={c.label} className={c.numeric ? "erp-num" : ""}>{c.value(row)}</td>)}{extra && <td>{extra.cell(row)}</td>}
      </tr>)}</tbody>
    </table></div>}
    {totals && filtered.length > 0 && <dl className="erp-totals">{totals(chosen).map(([k, v]) => <div key={k}><dt>{k}</dt><dd><bdi>{v}</bdi></dd></div>)}</dl>}
    {pages > 1 && <nav className="erp-pager" aria-label={tx("صفحات الجدول", "Table pages")}>
      <button type="button" className="btn btn-muted" disabled={current === 0} onClick={() => setPage(current - 1)}>{tx("السابق", "Previous")}</button>
      <span>{current + 1} / {pages}</span>
      <button type="button" className="btn btn-muted" disabled={current >= pages - 1} onClick={() => setPage(current + 1)}>{tx("التالي", "Next")}</button>
    </nav>}
  </>;
}

const runStatus = (run: Run) => ({ open: tx("مفتوحة", "Open"), committed: run.dry_run ? tx("معاينة مكتملة", "Previewed") : tx("مطبقة", "Applied"),
  failed: tx("فشلت", "Failed"), abandoned: tx("متروكة", "Abandoned") } as Record<string, string>)[run.status] ?? run.status;
const changes = (run: Run) => run.summary?.movements
  ? `${tx("جديد", "New")} ${count(run.summary.movements.inserted)} · ${tx("معدل", "Changed")} ${count(run.summary.movements.updated)} · ${tx("مختفٍ", "Missing")} ${count(run.summary.movements.missing)}`
  : run.summary?.reason ?? "—";

function StatusView({ refresh }: { refresh: number }) {
  const { data, error } = useLoad<Status>("/erp-sync-admin/status", refresh);
  if (!data) return error ? <p role="alert" className="erp-error">{error}</p> : <p className="empty" role="status">{tx("جارٍ التحميل…", "Loading…")}</p>;
  const activeKeys = data.keys?.filter(k => !k.revoked_at && Date.parse(k.expires_at) > Date.now()) ?? [];
  return <>
    <dl className="erp-totals">
      {([[tx("الاستقبال في هذه البيئة", "Receiver here"), data.enabled ? tx("مفعّل", "Enabled") : tx("معطّل", "Disabled")],
        [tx("الجداول", "Tables"), data.schema_ready ? tx("مهيأة", "Installed") : tx("غير مهيأة", "Missing")],
        [tx("مفاتيح المزامنة الفعالة", "Active sync keys"), count(activeKeys.length)],
        [tx("آخر تطبيق", "Last applied"), when(data.totals?.last_applied_at ?? null)],
        [tx("الحركات", "Movements"), count(data.totals?.movements ?? 0)],
        [tx("الحسابات", "Accounts"), count(data.totals?.accounts ?? 0)],
        [tx("مختفية من المصدر", "Missing at source"), count(data.totals?.missing_movements ?? 0)]]).map(([k, v]) =>
        <div key={k}><dt>{k}</dt><dd><bdi>{v}</bdi></dd></div>)}
    </dl>
    <details>
      <summary>{tx("الإعداد", "Setup")}</summary>
      <ol className="list-decimal ps-6 text-sm">
        <li>{tx("متغير البيئة", "Environment variable")}: <bdi dir="ltr">ERP_SYNC_ENABLED=true</bdi></li>
        <li>{tx("مفتاح بنطاق erp:sync وحده من", "A key holding only erp:sync from")} <a className="text-button" href="/admin?tab=api-integrations">{tx("مفاتيح الربط", "API keys")}</a></li>
        <li>{tx("جهاز المصنع", "Factory PC")}: <bdi dir="ltr">tools/mpbf-erp-sync/README.md</bdi></li>
      </ol>
    </details>
    {data.keys?.length > 0 && <DataTable title={tx("مفاتيح المزامنة", "Sync keys")} rows={data.keys} id={k => String(k.id)} search={k => `${k.name} ${k.prefix}`}
      columns={[{ label: tx("الاسم", "Name"), width: "34%", value: k => k.name }, { label: tx("البادئة", "Prefix"), width: "22%", value: k => k.prefix },
        { label: tx("ينتهي", "Expires"), width: "22%", value: k => k.revoked_at ? tx("ملغى", "Revoked") : when(k.expires_at) },
        { label: tx("آخر استخدام", "Last used"), width: "22%", value: k => when(k.last_used_at) }]} />}
    <h3>{tx("سجل العمليات", "Run log")}</h3>
    <DataTable title={tx("سجل مزامنة ERP", "ERP sync log")} rows={data.runs ?? []} id={r => r.id} search={r => `${when(r.started_at)} ${runStatus(r)} ${r.id}`}
      filters={[["all", tx("الكل", "All"), () => true], ["failed", tx("الفاشلة", "Failed"), r => r.status === "failed"], ["preview", tx("المعاينات", "Previews"), r => r.dry_run]]}
      columns={[{ label: tx("الوقت", "Time"), width: "18%", value: r => when(r.started_at) },
        { label: tx("النوع", "Mode"), width: "12%", value: r => r.mode === "full" ? tx("كاملة", "Full") : tx("تزايدية", "Incremental") },
        { label: tx("الحالة", "Status"), width: "14%", value: runStatus }, { label: tx("المستلم", "Received"), width: "11%", numeric: true, value: r => count(r.received) },
        { label: tx("المرفوض", "Rejected"), width: "11%", numeric: true, value: r => count(r.rejected) }, { label: tx("النتيجة", "Result"), width: "34%", value: changes }]} />
    {data.errors?.length > 0 && <><h3>{tx("الأخطاء", "Errors")}</h3>
      <DataTable title={tx("أخطاء المزامنة", "Sync errors")} rows={data.errors.map((e, i) => ({ ...e, i }))} id={e => String(e.i)} search={e => `${e.row_ref} ${e.code} ${e.field}`}
        columns={[{ label: tx("الوقت", "Time"), width: "20%", value: e => when(e.created_at) }, { label: tx("المعرف", "Row"), width: "46%", value: e => e.row_ref ?? "—" },
          { label: tx("الرمز", "Code"), width: "18%", value: e => e.code }, { label: tx("الحقل", "Field"), width: "16%", value: e => e.field ?? "—" }]} /></>}
  </>;
}

function PreviewView({ refresh }: { refresh: number }) {
  const { data, error } = useLoad<{ run: Run | null; rows: PreviewRow[] }>("/erp-sync-admin/preview", refresh);
  if (error) return <p role="alert" className="erp-error">{error}</p>;
  if (!data) return <p className="empty" role="status">{tx("جارٍ التحميل…", "Loading…")}</p>;
  if (!data.run) return <p className="empty">{tx("لا توجد معاينة حديثة. شغّل preview من جهاز المصنع.", "No recent preview. Run preview on the factory PC.")}</p>;
  return <>
    <p>{when(data.run.started_at)} — {changes(data.run)}</p>
    <DataTable title={tx("معاينة المزامنة (أول 500 تغيير)", "Sync preview (first 500 changes)")} rows={data.rows} id={r => `${r.source_database}/${r.entry_item_guid}`}
      search={r => `${r.account_name} ${r.voucher_no} ${r.date} ${r.source_database}`}
      filters={[["all", tx("الكل", "All"), () => true], ["new", tx("الجديد", "New"), r => r.change === "new"], ["changed", tx("المعدل", "Changed"), r => r.change === "changed"]]}
      columns={[{ label: tx("التغيير", "Change"), width: "9%", value: r => r.change === "new" ? tx("جديد", "New") : tx("معدل", "Changed") },
        { label: tx("التاريخ", "Date"), width: "12%", value: r => r.date ?? "—" }, { label: tx("الحساب", "Account"), width: "29%", value: r => r.account_name ?? "—" },
        { label: tx("السند", "Voucher"), width: "10%", value: r => r.voucher_no ?? "—" },
        { label: tx("مدين", "Debit"), width: "10%", numeric: true, value: r => amount(r.debit ?? 0) }, { label: tx("دائن", "Credit"), width: "10%", numeric: true, value: r => amount(r.credit ?? 0) },
        { label: tx("مدين سابق", "Old debit"), width: "10%", numeric: true, value: r => r.change === "new" ? "—" : amount(r.old_debit ?? 0) },
        { label: tx("دائن سابق", "Old credit"), width: "10%", numeric: true, value: r => r.change === "new" ? "—" : amount(r.old_credit ?? 0) }]} />
  </>;
}

const customerNames = (data: Accounts) => new Map(data.customers.map(c => [c.id, `${(tx(c.name_ar ?? "", c.name ?? "") || c.name || c.name_ar || "").trim()} — ${c.id}`]));

/** One account at a time: the administrator picks the customer, then confirms. */
function LinkCell({ account, names, onLinked }: { account: Account; names: Map<string, string>; onLinked: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const id = [...names].find(([, label]) => label === text)?.[0];
  const save = async () => {
    if (!id || !window.confirm(`${tx("ربط الحساب", "Link account")}: ${account.name}\n${tx("بالعميل", "to customer")}: ${text}؟`)) return;
    setBusy(true); setError("");
    try {
      await api("/erp-sync-admin/links", { method: "POST", body: JSON.stringify({ account_key: account.account_key, customer_id: id }) });
      onLinked();
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  };
  if (account.conflict) return <span className="erp-error">{tx("اختلاف اسم، راجعه في العملاء", "Name differs, review in Customers")}</span>;
  if (account.account_key <= 0) return <>—</>;
  return <div className="erp-pick">
    {account.suggestions.length > 0 && <select value={id ?? ""} aria-label={`${tx("اقتراحات", "Suggestions for")} ${account.name}`} onChange={e => setText(names.get(e.target.value) ?? "")}>
      <option value="">{tx("اقتراحات للمراجعة…", "Suggestions to review…")}</option>
      {account.suggestions.map(s => <option key={s.customer_id} value={s.customer_id}>{names.get(s.customer_id)} · {s.by === "tax" ? tx("رقم ضريبي", "tax no.") : `${tx("اسم", "name")} ${Math.round(s.score * 100)}%`}</option>)}
    </select>}
    <div className="erp-toolbar">
      <input list="erp-sync-customers" value={text} onChange={e => setText(e.target.value)} placeholder={tx("ابحث عن عميل", "Find a customer")} aria-label={`${tx("عميل الحساب", "Customer for")} ${account.name}`} />
      <button type="button" className="btn btn-plain" disabled={!id || busy} onClick={() => void save()} title={tx("اعتماد الربط", "Approve link")} aria-label={`${tx("اعتماد ربط", "Approve link for")} ${account.name}`}><Link2 size={18} /></button>
    </div>
    {error && <span role="alert" className="erp-error">{error}</span>}
  </div>;
}

function LinksView({ refresh }: { refresh: number }) {
  const [linked, setLinked] = useState(0);
  const { data, error } = useLoad<Accounts>("/erp-sync-admin/accounts", refresh + linked);
  if (error) return <p role="alert" className="erp-error">{error}</p>;
  if (!data) return <p className="empty" role="status">{tx("جارٍ تحليل الحسابات…", "Matching accounts…")}</p>;
  const names = customerNames(data);
  const open = data.accounts.filter(a => !a.customer_id);
  return <>
    <p>{tx("غير المرتبطة", "Unlinked")}: {count(open.length)} — {tx("لا يُحفظ أي ربط دون اعتمادك", "Nothing is linked without your approval")}</p>
    <datalist id="erp-sync-customers">{[...names.values()].map(label => <option key={label} value={label} />)}</datalist>
    <DataTable title={tx("حسابات غير مرتبطة", "Unlinked accounts")} rows={open} id={a => String(a.account_key)} search={a => `${a.name} ${a.account_key}`}
      filters={[["all", tx("الكل", "All"), () => true], ["tax", tx("تطابق ضريبي", "Tax match"), a => a.suggestions[0]?.by === "tax"],
        ["balance", tx("برصيد", "With balance"), a => Math.abs(a.balance) >= 0.005], ["conflict", tx("اختلاف اسم", "Name conflict"), a => a.conflict]]}
      columns={[{ label: tx("رقم الحساب", "Account no."), width: "14%", value: a => String(a.account_key) },
        { label: tx("حساب ERP", "ERP account"), width: "66%", value: a => a.name ?? "—" },
        { label: tx("الرصيد", "Balance"), width: "20%", numeric: true, value: a => balanceText(a.balance) }]}
      extra={{ label: tx("العميل", "Customer"), cell: a => <LinkCell key={a.account_key} account={a} names={names} onLinked={() => setLinked(n => n + 1)} /> }} />
  </>;
}

function Period({ from, to, set }: { from: string; to: string; set: (from: string, to: string) => void }) {
  return <div className="erp-toolbar">
    <label>{tx("من", "From")}<input type="date" value={from} onChange={e => set(e.target.value, to)} /></label>
    <label>{tx("إلى", "To")}<input type="date" value={to} onChange={e => set(from, e.target.value)} /></label>
    {from && to && from > to && <span role="alert" className="erp-error">{tx("تاريخ البداية بعد النهاية", "Start date is after end date")}</span>}
  </div>;
}
const periodQuery = (from: string, to: string) => new URLSearchParams({ ...(from && { from }), ...(to && { to }) }).toString();
const periodMeta = (from: string, to: string): [string, string][] => [[tx("من", "From"), from || tx("بداية السجل", "Beginning")], [tx("إلى", "To"), to || tx("آخر حركة", "Latest")]];

function ReportsView({ refresh }: { refresh: number }) {
  const year = new Date().getFullYear();
  const [range, setRange] = useState({ from: `${year}-01-01`, to: `${year}-12-31` });
  const invalid = Boolean(range.from && range.to && range.from > range.to);
  const balances = useLoad<Accounts>(invalid ? null : `/erp-sync-admin/accounts?${periodQuery(range.from, range.to)}`, refresh);
  const reconciliation = useLoad<{ rows: Reconciliation[] }>("/erp-sync-admin/reconciliation", refresh);
  const names = useMemo(() => balances.data ? customerNames(balances.data) : new Map<string, string>(), [balances.data]);
  const differs = (a: Account) => a.imported_balance !== null && Math.abs(a.imported_balance - (a.synced_total ?? 0)) >= 0.005;
  const openingYears = new Set((reconciliation.data?.rows ?? []).filter(r => r.opening_rows).map(r => r.data_year));
  const sum = <T,>(rows: T[], key: keyof T) => rows.reduce((total, row) => total + Number(row[key] ?? 0), 0);
  return <>
    <h3>{tx("أرصدة الحسابات", "Account balances")}</h3>
    <Period from={range.from} to={range.to} set={(from, to) => setRange({ from, to })} />
    {balances.error && <p role="alert" className="erp-error">{balances.error}</p>}
    {openingYears.size > 1 && <p role="alert" className="erp-error">{tx("توجد أرصدة افتتاحية في أكثر من سنة؛ تأكد أنها غير مكررة قبل الاعتماد على الأرصدة.", "Opening balances exist in several years; confirm they are not repeated before relying on balances.")}</p>}
    {Boolean(balances.data?.unkeyed_movements) && <p className="erp-error">{tx("حركات بلا رقم حساب (غير محسوبة)", "Movements without an account number (excluded)")}: {count(balances.data!.unkeyed_movements)}</p>}
    {balances.data && <DataTable title={tx("أرصدة حسابات ERP", "ERP account balances")} rows={balances.data.accounts} id={a => String(a.account_key)} meta={periodMeta(range.from, range.to)}
      search={a => `${a.name} ${a.account_key} ${a.customer_id ? names.get(a.customer_id) : ""}`}
      filters={[["balance", tx("برصيد أو حركة", "With balance or movement"), a => a.movements > 0 || Math.abs(a.balance) >= 0.005], ["all", tx("الكل", "All"), () => true],
        ["linked", tx("المرتبطة بعملاء", "Linked"), a => Boolean(a.customer_id)], ["differs", tx("تختلف عن الاستيراد اليدوي", "Differs from manual import"), differs]]}
      columns={[{ label: tx("الحساب", "Account"), width: "24%", value: a => `${a.name ?? "—"} (${a.account_key})` },
        { label: tx("العميل", "Customer"), width: "20%", value: a => a.customer_id ? names.get(a.customer_id) ?? a.customer_id : "—" },
        { label: tx("سابق", "Opening"), width: "11%", numeric: true, value: a => balanceText(a.opening) },
        { label: tx("مدين", "Debit"), width: "11%", numeric: true, value: a => amount(a.debit) },
        { label: tx("دائن", "Credit"), width: "11%", numeric: true, value: a => amount(a.credit) },
        { label: tx("الرصيد", "Balance"), width: "12%", numeric: true, value: a => balanceText(a.balance) },
        { label: tx("الاستيراد اليدوي (كامل)", "Manual import (all time)"), width: "11%", numeric: true, value: a => a.imported_balance === null ? "—" : balanceText(a.imported_balance) }]}
      totals={rows => [[tx("مدين", "Debit"), amount(sum(rows, "debit"))], [tx("دائن", "Credit"), amount(sum(rows, "credit"))], [tx("صافي الرصيد", "Net balance"), balanceText(sum(rows, "balance"))]]} />}
    <h3>{tx("المطابقة مع المصدر", "Reconciliation with source")}</h3>
    {reconciliation.data && <DataTable title={tx("مطابقة مزامنة ERP", "ERP sync reconciliation")} rows={reconciliation.data.rows} id={r => `${r.source_database}/${r.data_year}`}
      search={r => `${r.source_database} ${r.data_year}`}
      columns={[{ label: tx("القاعدة", "Database"), width: "22%", value: r => r.source_database }, { label: tx("السنة", "Year"), width: "9%", value: r => String(r.data_year ?? "—") },
        { label: tx("الحركات", "Movements"), width: "11%", numeric: true, value: r => count(r.movements) },
        { label: tx("مدين", "Debit"), width: "17%", numeric: true, value: r => amount(r.debit) }, { label: tx("دائن", "Credit"), width: "17%", numeric: true, value: r => amount(r.credit) },
        { label: tx("افتتاحية", "Openings"), width: "8%", numeric: true, value: r => count(r.opening_rows) },
        { label: tx("بلا حساب", "No account"), width: "8%", numeric: true, value: r => count(r.unkeyed) }, { label: tx("مختفية", "Missing"), width: "8%", numeric: true, value: r => count(r.missing) }]}
      totals={rows => [[tx("الحركات", "Movements"), count(sum(rows, "movements"))], [tx("مدين", "Debit"), amount(sum(rows, "debit"))], [tx("دائن", "Credit"), amount(sum(rows, "credit"))]]} />}
  </>;
}

function StatementView({ refresh }: { refresh: number }) {
  const year = new Date().getFullYear();
  const [range, setRange] = useState({ from: `${year}-01-01`, to: `${year}-12-31` });
  const [text, setText] = useState("");
  const list = useLoad<Accounts>("/erp-sync-admin/accounts", refresh);
  const options = useMemo(() => {
    const result = new Map<string, string>();
    if (!list.data) return result;
    const names = customerNames(list.data);
    for (const id of new Set(list.data.accounts.filter(a => a.customer_id && !a.conflict).map(a => a.customer_id!)))
      result.set(`${tx("عميل", "Customer")}: ${names.get(id) ?? id}`, `customer=${encodeURIComponent(id)}`);
    for (const a of list.data.accounts) result.set(`${tx("حساب", "Account")}: ${a.name ?? ""} — ${a.account_key}`, `account=${a.account_key}`);
    return result;
  }, [list.data]);
  const target = options.get(text);
  const invalid = Boolean(range.from && range.to && range.from > range.to);
  const { data, error } = useLoad<Statement>(target && !invalid ? `/erp-sync-admin/statement?${target}&${periodQuery(range.from, range.to)}` : null, refresh);
  const totals: [string, string][] = data ? [[tx("الرصيد السابق", "Opening"), balanceText(data.opening)], [tx("مدين", "Debit"), amount(data.debit)],
    [tx("دائن", "Credit"), amount(data.credit)], [tx("الرصيد الختامي", "Closing"), balanceText(data.closing)]] : [];
  return <>
    <div className="erp-toolbar">
      <label className="erp-grow">{tx("العميل أو الحساب", "Customer or account")}
        <input type="search" list="erp-sync-statement" value={text} onChange={e => setText(e.target.value)} placeholder={tx("اكتب ثم اختر", "Type, then pick")} />
        <datalist id="erp-sync-statement">{[...options.keys()].map(label => <option key={label} value={label} />)}</datalist>
      </label>
    </div>
    <Period from={range.from} to={range.to} set={(from, to) => setRange({ from, to })} />
    {(list.error || error) && <p role="alert" className="erp-error">{list.error || error}</p>}
    {!target && <p className="empty">{tx("اختر العميل أو الحساب", "Pick a customer or an account")}</p>}
    {data && <>
      <dl className="erp-totals">{totals.map(([k, v]) => <div key={k}><dt>{k}</dt><dd><bdi>{v}</bdi></dd></div>)}</dl>
      <DataTable title={tx("كشف حساب (مزامنة)", "Account statement (synced)")} rows={data.rows} id={r => String(r.id)}
        meta={[[tx("الاختيار", "Selection"), text], ...periodMeta(range.from, range.to), [tx("الرصيد السابق", "Opening"), balanceText(data.opening)], [tx("الرصيد الختامي", "Closing"), balanceText(data.closing)]]}
        search={r => `${r.voucher} ${r.type} ${r.opposite} ${r.date} ${r.description}`}
        columns={[{ label: tx("التاريخ", "Date"), width: "11%", value: r => r.date ?? "—" }, { label: tx("رقم السند", "Voucher"), width: "10%", value: r => r.voucher ?? "—" },
          { label: tx("النوع", "Type"), width: "12%", value: r => r.type ?? "—" }, { label: tx("البيان", "Description"), width: "31%", value: r => r.description ?? r.opposite ?? "—" },
          { label: tx("مدين", "Debit"), width: "11%", numeric: true, value: r => amount(r.debit) }, { label: tx("دائن", "Credit"), width: "11%", numeric: true, value: r => amount(r.credit) },
          { label: tx("الرصيد", "Balance"), width: "14%", numeric: true, value: r => balanceText(r.balance) }]}
        totals={rows => [[tx("مدين المعروض", "Shown debit"), amount(rows.reduce((s, r) => s + r.debit, 0))], [tx("دائن المعروض", "Shown credit"), amount(rows.reduce((s, r) => s + r.credit, 0))]]} />
    </>}
  </>;
}

const VIEWS = [["status", "الحالة والإعداد", "Status and setup"], ["preview", "المعاينة", "Preview"], ["links", "ربط العملاء", "Customer links"],
  ["reports", "التقارير المالية", "Financial reports"], ["statement", "كشف الحساب", "Statement"]] as const;

export default function ErpSyncAdmin({ refreshToken = 0 }: { refreshToken?: number }) {
  const [view, setView] = useState<typeof VIEWS[number][0]>("status");
  const Current = { status: StatusView, preview: PreviewView, links: LinksView, reports: ReportsView, statement: StatementView }[view];
  return <section className="panel erp-panel">
    <div className="customer-tabs" role="tablist" aria-label={tx("أقسام مزامنة ERP", "ERP sync sections")}>
      {VIEWS.map(([key, ar, en]) => <button key={key} type="button" role="tab" aria-selected={view === key} className={view === key ? "active" : ""} onClick={() => setView(key)}>{tx(ar, en)}</button>)}
    </div>
    <Current refresh={refreshToken} />
  </section>;
}
