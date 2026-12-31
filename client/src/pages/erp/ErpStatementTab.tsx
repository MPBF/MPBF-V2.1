import { useEffect, useMemo, useState } from "react";
import { Printer } from "lucide-react";
import { api } from "../../lib/app-api";
import { amount, balanceText, count, printReport, searchKey, tx, type ErpAccount } from "./erp-shared";
import ErpSourceNote, { useErpSource } from "./ErpSourceNote";
import "./erp.css";

type Move = {
  id: number; date: string; type: string | null; voucher: string | null; description: string | null;
  opposite: string | null; debit: number; credit: number; balance: number;
};
type Statement = { account: { account_key: number; name: string }; opening: number; debit: number; credit: number; closing: number; rows: Move[] };
const PAGE = 200;
const label = (a: { name: string; account_key: number }) => `${a.name.trim()} — ${a.account_key}`;

export default function ErpStatementTab({ refreshToken, accountKey, onAccount }: {
  refreshToken: number; accountKey: number | null; onAccount: (key: number | null) => void;
}) {
  const source = useErpSource(refreshToken);
  const thisYear = new Date().getFullYear();
  const [accounts, setAccounts] = useState<ErpAccount[]>([]);
  const [text, setText] = useState("");
  const [period, setPeriod] = useState(String(thisYear));
  const [from, setFrom] = useState(`${thisYear}-01-01`);
  const [to, setTo] = useState(`${thisYear}-12-31`);
  const [statement, setStatement] = useState<Statement | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [type, setType] = useState("");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const invalid = Boolean(from && to && from > to);

  useEffect(() => {
    let active = true;
    api("/erp/accounts").then(rows => { if (active) setAccounts(rows); }).catch(reason => { if (active) setError(reason.message); });
    return () => { active = false; };
  }, [refreshToken]);
  useEffect(() => {
    const found = accounts.find(a => a.account_key === accountKey);
    if (found) setText(label(found));
  }, [accounts, accountKey]);
  useEffect(() => {
    let active = true;
    setStatement(null); setError(""); setType(""); setSearch("");
    if (!accountKey || invalid) { setLoading(false); return; }
    setLoading(true);
    const query = new URLSearchParams({ account: String(accountKey) });
    if (from) query.set("from", from);
    if (to) query.set("to", to);
    api(`/erp/statement?${query}`).then(result => { if (active) setStatement(result); })
      .catch(reason => { if (active) setError(reason.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [accountKey, from, to, invalid, refreshToken]);
  useEffect(() => { setPage(0); setSelected(new Set()); }, [statement, search, type]);

  const choosePeriod = (value: string) => {
    setPeriod(value);
    if (value === "custom") return;
    setFrom(value === "all" ? "" : `${value}-01-01`);
    setTo(value === "all" ? "" : `${value}-12-31`);
  };
  const types = useMemo(() => [...new Set((statement?.rows ?? []).map(r => r.type?.trim()).filter(Boolean) as string[])].sort(), [statement]);
  const filtered = useMemo(() => {
    const term = searchKey(search);
    return (statement?.rows ?? []).filter(r => (!type || r.type?.trim() === type) &&
      (!term || searchKey([r.voucher, r.opposite, r.type, r.date].join(" ")).includes(term)));
  }, [statement, search, type]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const chosen = selected.size ? filtered.filter(r => selected.has(r.id)) : filtered;
  const partial = Boolean(statement) && chosen.length !== statement!.rows.length;
  const headers = [tx("التاريخ", "Date"), tx("رقم السند", "Voucher"), tx("النوع", "Type"),
    tx("الحساب المقابل", "Opposite account"), tx("مدين", "Debit"), tx("دائن", "Credit"), tx("الرصيد", "Balance")];
  const cells = (r: Move) => [r.date, r.voucher ?? "—", r.type ?? "—", r.opposite ?? "—",
    amount(r.debit), amount(r.credit), balanceText(r.balance)];

  const print = () => statement && printReport({
    title: tx("كشف حساب", "Account statement"),
    meta: [[tx("الحساب", "Account"), label(statement.account)],
      [tx("من", "From"), from || tx("بداية السجل", "Beginning")], [tx("إلى", "To"), to || tx("آخر حركة", "Latest")],
      ...(partial ? [[tx("ملاحظة", "Note"), tx("حركات مختارة فقط", "Selected movements only")] as [string, string]] : [])],
    columns: headers.map((h, i) => ({ label: h, width: ["11%", "13%", "15%", "24%", "11%", "12%", "14%"][i], numeric: i >= 4, nowrap: i === 0, left: i === 1 })),
    rows: chosen.map(cells),
    totals: partial
      ? [[tx("مدين المحدد", "Selected debit"), amount(chosen.reduce((s, r) => s + r.debit, 0))],
        [tx("دائن المحدد", "Selected credit"), amount(chosen.reduce((s, r) => s + r.credit, 0))]]
      : [[tx("الرصيد السابق", "Opening balance"), balanceText(statement.opening)], [tx("إجمالي المدين", "Total debit"), amount(statement.debit)],
        [tx("إجمالي الدائن", "Total credit"), amount(statement.credit)], [tx("الرصيد الختامي", "Closing balance"), balanceText(statement.closing)]],
  }).catch(reason => setError(reason.message));

  return <section className="panel erp-panel">
    <ErpSourceNote info={source} />
    <div className="erp-toolbar">
      <label className="erp-grow">{tx("الحساب", "Account")}
        <input type="search" list="erp-accounts" value={text} placeholder={tx("اكتب الاسم أو الرقم ثم اختر", "Type a name or number, then pick")}
          onChange={e => { setText(e.target.value); const key = accounts.find(a => label(a) === e.target.value)?.account_key ?? null; if (key !== accountKey) onAccount(key); }} />
        <datalist id="erp-accounts">{accounts.map(a => <option key={a.account_key} value={label(a)} />)}</datalist>
      </label>
      <label>{tx("الفترة", "Period")}
        <select value={period} onChange={e => choosePeriod(e.target.value)}>
          <option value="all">{tx("كل الفترة", "All time")}</option>
          {Array.from({ length: thisYear - 2014 }, (_, i) => String(thisYear - i)).map(y => <option key={y} value={y}>{y}</option>)}
          <option value="custom">{tx("فترة مخصصة", "Custom")}</option>
        </select>
      </label>
      <label>{tx("من", "From")}<input type="date" value={from} onChange={e => { setFrom(e.target.value); setPeriod("custom"); }} /></label>
      <label>{tx("إلى", "To")}<input type="date" value={to} onChange={e => { setTo(e.target.value); setPeriod("custom"); }} /></label>
    </div>
    {invalid && <p role="alert" className="erp-error">{tx("تاريخ البداية بعد تاريخ النهاية", "Start date is after end date")}</p>}
    {error && <p role="alert" className="erp-error">{error}</p>}
    {loading && <p className="empty" role="status">{tx("جارٍ التحميل…", "Loading…")}</p>}
    {!accountKey && !error && <p className="empty">{tx("اختر الحساب لعرض الكشف", "Choose an account to view its statement")}</p>}
    {statement && <>
      <dl className="erp-totals">
        {([[tx("الرصيد السابق", "Opening"), balanceText(statement.opening)], [tx("مدين", "Debit"), amount(statement.debit)],
          [tx("دائن", "Credit"), amount(statement.credit)], [tx("الرصيد الختامي", "Closing"), balanceText(statement.closing)]]).map(([k, v]) =>
          <div key={k}><dt>{k}</dt><dd><bdi>{v}</bdi></dd></div>)}
      </dl>
      <div className="erp-toolbar">
        <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder={tx("بحث في الحركات", "Search movements")} aria-label={tx("بحث في الحركات", "Search movements")} />
        <select value={type} onChange={e => setType(e.target.value)} aria-label={tx("نوع الحركة", "Movement type")}>
          <option value="">{tx("كل الأنواع", "All types")}</option>{types.map(t => <option key={t}>{t}</option>)}
        </select>
        <button type="button" className="btn btn-primary" onClick={print} title={partial ? tx("طباعة المحدد", "Print selected") : tx("طباعة كشف الحساب", "Print statement")}>
          <Printer size={16} aria-hidden /> {tx("طباعة", "Print")} ({count(chosen.length)})
        </button>
      </div>
      {!filtered.length ? <p className="empty">{tx("لا توجد حركات", "No movements")}</p> : <div className="table-wrap"><table className="erp-table">
        <thead><tr>
          <th><input type="checkbox" aria-label={tx("تحديد كل النتائج", "Select all results")} checked={selected.size === filtered.length}
            onChange={() => setSelected(selected.size === filtered.length ? new Set() : new Set(filtered.map(r => r.id)))} /></th>
          {headers.map((h, i) => <th key={h} className={i === 1 ? "erp-left" : ""}>{h}</th>)}
        </tr></thead>
        <tbody>{filtered.slice(page * PAGE, (page + 1) * PAGE).map(r => <tr key={r.id}>
          <td><input type="checkbox" aria-label={`${tx("تحديد", "Select")} ${r.date} ${r.voucher ?? ""}`} checked={selected.has(r.id)}
            onChange={() => setSelected(previous => { const next = new Set(previous); if (!next.delete(r.id)) next.add(r.id); return next; })} /></td>
          {cells(r).map((value, i) => <td key={i} className={i === 1 ? "erp-left" : i === 0 || i >= 4 ? "erp-num" : ""}>{value}</td>)}
        </tr>)}</tbody>
      </table></div>}
      {pages > 1 && <nav className="erp-pager" aria-label={tx("صفحات الجدول", "Table pages")}>
        <button type="button" className="btn btn-muted" disabled={page === 0} onClick={() => setPage(page - 1)}>{tx("السابق", "Previous")}</button>
        <span>{page + 1} / {pages}</span>
        <button type="button" className="btn btn-muted" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>{tx("التالي", "Next")}</button>
      </nav>}
    </>}
  </section>;
}
