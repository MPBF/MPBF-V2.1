import { useEffect, useMemo, useState } from "react";
import { FileText, Printer } from "lucide-react";
import { api } from "../../lib/app-api";
import ErpImportPanel from "./ErpImportPanel";
import ErpSourceNote, { useErpSource } from "./ErpSourceNote";
import { amount, balanceText, count, printReport, searchKey, tx, type ErpAccount } from "./erp-shared";
import "./erp.css";

const PAGE = 100;

export default function ErpCustomersTab({ refreshToken, onStatement, canImport }: { refreshToken: number; onStatement: (keys: number[]) => void; canImport: boolean }) {
  const [accounts, setAccounts] = useState<ErpAccount[] | null>(null);
  const source = useErpSource(refreshToken);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [search, setSearch] = useState("");
  const [balance, setBalance] = useState("all");
  const [activity, setActivity] = useState("all");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<number>>(new Set());

  useEffect(() => {
    let active = true;
    setError("");
    api("/erp/accounts").then(rows => { if (active) { setAccounts(rows); setSelected(new Set()); } })
      .catch(reason => { if (active) setError(reason.message); });
    return () => { active = false; };
  }, [refreshToken, reload]);

  const filtered = useMemo(() => {
    const term = searchKey(search);
    return (accounts ?? []).filter(a =>
      (!term || searchKey(a.name).includes(term) || String(a.account_key) === term) &&
      (balance === "all" || (balance === "debit" ? a.balance >= 0.005 : balance === "credit" ? a.balance <= -0.005 : Math.abs(a.balance) < 0.005)) &&
      (activity === "all" || (activity === "with") === a.movements > 0));
  }, [accounts, search, balance, activity]);
  useEffect(() => { setPage(0); setSelected(new Set()); }, [search, balance, activity]);

  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const visible = filtered.slice(page * PAGE, (page + 1) * PAGE);
  const chosen = selected.size ? filtered.filter(a => selected.has(a.account_key)) : filtered;
  const toggle = (key: number) => setSelected(previous => {
    const next = new Set(previous);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const headers = [tx("رقم الحساب", "Account no."), tx("اسم الحساب", "Account name"), tx("الحركات", "Movements"),
    tx("مدين", "Debit"), tx("دائن", "Credit"), tx("الرصيد", "Balance"), tx("آخر حركة", "Last movement")];
  const cells = (a: ErpAccount) => [String(a.account_key), a.name, count(a.movements), amount(a.debit), amount(a.credit), balanceText(a.balance), a.last_date ?? "—"];

  const print = () => printReport({
    title: tx("عملاء نظام ERP", "ERP customers"),
    meta: [[tx("عدد الحسابات", "Accounts"), count(chosen.length)]],
    columns: headers.map((label, i) => ({ label, width: ["8%", "31%", "8%", "13%", "13%", "16%", "11%"][i], numeric: i >= 2 && i <= 5 })),
    rows: chosen.map(cells),
    totals: [[tx("إجمالي المدين", "Total debit"), amount(chosen.reduce((s, a) => s + a.debit, 0))],
      [tx("إجمالي الدائن", "Total credit"), amount(chosen.reduce((s, a) => s + a.credit, 0))],
      [tx("صافي الرصيد", "Net balance"), balanceText(chosen.reduce((s, a) => s + a.balance, 0))]],
  }).catch(reason => setError(reason.message));

  return <section className="panel erp-panel">
    <ErpSourceNote info={source} />
    {canImport && source?.source === "csv" && <ErpImportPanel empty={accounts?.length === 0} onImported={() => setReload(n => n + 1)} />}
    <div className="erp-toolbar">
      <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder={tx("بحث بالاسم أو الرقم", "Search name or number")} aria-label={tx("بحث بالاسم أو الرقم", "Search name or number")} />
      <select value={balance} onChange={e => setBalance(e.target.value)} aria-label={tx("الرصيد", "Balance")}>
        <option value="all">{tx("كل الأرصدة", "All balances")}</option><option value="debit">{tx("مدين", "Debit")}</option>
        <option value="credit">{tx("دائن", "Credit")}</option><option value="zero">{tx("صفر", "Zero")}</option>
      </select>
      <select value={activity} onChange={e => setActivity(e.target.value)} aria-label={tx("الحركة", "Activity")}>
        <option value="all">{tx("كل الحسابات", "All accounts")}</option><option value="with">{tx("لها حركات", "With movements")}</option>
        <option value="without">{tx("بلا حركات", "Without movements")}</option>
      </select>
      <button type="button" className="btn btn-muted" disabled={!chosen.length} onClick={print} title={selected.size ? tx("طباعة المحدد", "Print selected") : tx("طباعة النتائج", "Print results")}>
        <Printer size={16} aria-hidden /> {count(chosen.length)}
      </button>
      {selected.size > 0 && <button type="button" className="btn btn-primary" disabled={selected.size > 50} onClick={() => onStatement([...selected])}
        title={selected.size > 50 ? tx("الحد 50 عميلاً", "Limit is 50 customers") : tx("كشوفات حساب المحددين", "Statements of selected")}>
        <FileText size={16} aria-hidden /> {tx("كشوفات المحدد", "Statements")} ({count(selected.size)})</button>}
    </div>
    {error && <p role="alert" className="erp-error">{error}</p>}
    {!accounts ? !error && <p className="empty" role="status">{tx("جارٍ التحميل…", "Loading…")}</p> : !filtered.length
      ? <p className="empty">{accounts.length ? tx("لا توجد نتائج", "No results") : tx("لا توجد بيانات ERP بعد", "No ERP data yet")}</p>
      : <div className="table-wrap"><table className="erp-table">
        <thead><tr>
          <th><input type="checkbox" aria-label={tx("تحديد كل النتائج", "Select all results")} checked={selected.size === filtered.length}
            onChange={() => setSelected(selected.size === filtered.length ? new Set() : new Set(filtered.map(a => a.account_key)))} /></th>
          {headers.map(h => <th key={h}>{h}</th>)}<th><span className="erp-sr">{tx("كشف الحساب", "Statement")}</span></th>
        </tr></thead>
        <tbody>{visible.map(a => <tr key={a.account_key}>
          <td><input type="checkbox" aria-label={`${tx("تحديد", "Select")} ${a.name}`} checked={selected.has(a.account_key)} onChange={() => toggle(a.account_key)} /></td>
          {cells(a).map((value, i) => <td key={i} className={i >= 2 && i <= 6 ? "erp-num" : ""}>{value}</td>)}
          <td><button type="button" className="btn btn-plain" title={tx("كشف الحساب", "Statement")} aria-label={`${tx("كشف حساب", "Statement for")} ${a.name}`} onClick={() => onStatement([a.account_key])}><FileText size={17} /></button></td>
        </tr>)}</tbody>
      </table></div>}
    {pages > 1 && <nav className="erp-pager" aria-label={tx("صفحات الجدول", "Table pages")}>
      <button type="button" className="btn btn-muted" disabled={page === 0} onClick={() => setPage(page - 1)}>{tx("السابق", "Previous")}</button>
      <span>{page + 1} / {pages}</span>
      <button type="button" className="btn btn-muted" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>{tx("التالي", "Next")}</button>
    </nav>}
  </section>;
}
