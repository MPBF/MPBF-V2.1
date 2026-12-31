import { Download, Eye, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { api } from "../../lib/app-api";

import { amount, count, searchKey, statementBalance, tx, type ErpAccount } from "./erp-shared";
import ErpSourceNote, { useErpSource } from "./ErpSourceNote";
import ErpStatementPreview from "./ErpStatementPreview";
import { MAX_ACCOUNTS, customerName, downloadStatements, prepareStatements, type Move, type PreparedStatements, type Statement } from "./statement-document";
import "./erp.css";

const PAGE = 200;
const label = (a: { name: string; account_key: number }) => `${a.name.trim()} — ${a.account_key}`;

export default function ErpStatementTab({ refreshToken, accountKeys, onAccounts }: {
  refreshToken: number; accountKeys: number[]; onAccounts: (keys: number[]) => void;
}) {
  const source = useErpSource(refreshToken);
  const thisYear = new Date().getFullYear();
  const [accounts, setAccounts] = useState<ErpAccount[]>([]);
  const [text, setText] = useState("");
  const [period, setPeriod] = useState(String(thisYear));
  const [from, setFrom] = useState(`${thisYear}-01-01`);
  const [to, setTo] = useState(`${thisYear}-12-31`);
  const [statements, setStatements] = useState<Statement[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [type, setType] = useState("");
  const [sign, setSign] = useState("all");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [userName, setUserName] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<PreparedStatements | null>(null);
  const invalid = Boolean(from && to && from > to);
  const keys = accountKeys.slice(0, MAX_ACCOUNTS);
  const keyList = keys.join(",");
  const many = keys.length > 1;
  const statement = !many ? statements[0] : undefined;

  useEffect(() => {
    let active = true;
    api("/erp/accounts").then(rows => { if (active) setAccounts(rows); }).catch(reason => { if (active) setError(reason.message); });
    return () => { active = false; };
  }, [refreshToken]);
  useEffect(() => {
    let active = true;
    api("/me").then(result => { if (active) setUserName(result.user?.display_name_ar || result.user?.display_name || result.user?.username || ""); }).catch(() => {});
    return () => { active = false; };
  }, []);
  useEffect(() => () => preview?.dispose(), [preview]);
  useEffect(() => {
    let active = true;
    setStatements([]); setError(""); setType(""); setSearch(""); setSign("all"); setPreview(null);
    if (!keyList || invalid) { setLoading(false); return; }
    setLoading(true);
    const load = async () => {
      const results: Statement[] = [], wanted = keyList.split(",");
      // A few at a time, so a large selection does not flood the server.
      for (let i = 0; i < wanted.length && active; i += 4)
        results.push(...await Promise.all(wanted.slice(i, i + 4).map(account => {
          const query = new URLSearchParams({ account, ...(from && { from }), ...(to && { to }) });
          return api(`/erp/statement?${query}`) as Promise<Statement>;
        })));
      if (active) setStatements(results);
    };
    load().catch(reason => { if (active) setError(reason.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [keyList, from, to, invalid, refreshToken]);
  useEffect(() => { setPage(0); setSelected(new Set()); }, [statements, search, type, sign]);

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
  const listed = useMemo(() => {
    const term = searchKey(search);
    return (many ? statements : []).filter(s =>
      (!term || searchKey(`${customerName(s)} ${s.account.name} ${s.account.account_key}`).includes(term)) &&
      (sign === "all" || (sign === "debit" ? s.closing >= 0.005 : sign === "credit" ? s.closing <= -0.005 : Math.abs(s.closing) < 0.005)));
  }, [many, statements, search, sign]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const chosen = selected.size ? filtered.filter(r => selected.has(r.id)) : filtered;
  const documents: Statement[] = many
    ? selected.size ? listed.filter(s => selected.has(s.account.account_key)) : listed
    : statement && chosen.length ? [{ ...statement, rows: chosen, partial: chosen.length !== statement.rows.length }]
      : statement && !statement.rows.length ? [statement] : [];

  const pdfName = () => `${tx("كشف-حساب", "statement")}-${documents.length === 1 ? documents[0].account.account_key : `${documents.length}-${tx("عملاء", "customers")}`}-${to || new Date().toISOString().slice(0, 10)}.pdf`;
  const produce = async (action: "preview" | "pdf") => {
    setBusy(true); setError("");
    try {
      const prepared = await prepareStatements(documents, { from, to, userName });
      if (action === "preview") setPreview(prepared);
      else try { await downloadStatements(prepared, pdfName()); } finally { prepared.dispose(); }
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  };
  const addAccount = (value: string) => {
    const found = accounts.find(a => label(a) === value)?.account_key;
    if (found === undefined) return setText(value);
    setText("");
    if (!keys.includes(found)) onAccounts([...keys, found]);
  };
  const toggle = (id: number) => setSelected(previous => { const next = new Set(previous); if (!next.delete(id)) next.add(id); return next; });
  const actions = <>
    <button type="button" className="btn btn-primary" disabled={busy || !documents.length} onClick={() => void produce("preview")}>
      <Eye size={16} aria-hidden /> {tx("معاينة وطباعة", "Preview and print")} ({count(documents.length)})</button>
    <button type="button" className="btn btn-muted" disabled={busy || !documents.length} onClick={() => void produce("pdf")} title={tx("تصدير PDF", "Export PDF")}>
      <Download size={16} aria-hidden /> PDF</button>
  </>;

  const headers = [tx("التاريخ", "Date"), tx("رقم السند", "Voucher"), tx("النوع", "Type"),
    tx("الحساب المقابل", "Opposite account"), tx("مدين", "Debit"), tx("دائن", "Credit"), tx("الرصيد", "Balance")];
  const cells = (r: Move) => [r.date, r.voucher ?? "—", r.type ?? "—", r.opposite ?? "—",
    amount(r.debit), amount(r.credit), statementBalance(r.balance)];

  return <section className="panel erp-panel">
    <ErpSourceNote info={source} />
    <div className="erp-toolbar">
      <label className="erp-grow">{tx("العملاء (يمكن اختيار أكثر من عميل)", "Customers (choose one or more)")}
        <input type="search" list="erp-accounts" value={text} disabled={keys.length >= MAX_ACCOUNTS} placeholder={tx("اكتب الاسم أو الرقم ثم اختر", "Type a name or number, then pick")}
          onChange={e => addAccount(e.target.value)} />
        <datalist id="erp-accounts">{accounts.filter(a => !keys.includes(a.account_key)).map(a => <option key={a.account_key} value={label(a)} />)}</datalist>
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
    {keys.length > 0 && <ul className="erp-chips" aria-label={tx("العملاء المختارون", "Chosen customers")}>
      {keys.map(key => {
        const name = accounts.find(a => a.account_key === key)?.name ?? `#${key}`;
        return <li key={key}><span>{name}</span>
          <button type="button" onClick={() => onAccounts(keys.filter(k => k !== key))} aria-label={`${tx("إزالة", "Remove")} ${name}`} title={tx("إزالة", "Remove")}><X size={14} aria-hidden /></button></li>;
      })}
      {many && <li><button type="button" onClick={() => onAccounts([])}>{tx("مسح الكل", "Clear all")}</button></li>}
    </ul>}
    {accountKeys.length > MAX_ACCOUNTS && <p role="alert" className="erp-error">{tx("يُعرض أول 50 عميلاً فقط", "Only the first 50 customers are shown")}</p>}
    {invalid && <p role="alert" className="erp-error">{tx("تاريخ البداية بعد تاريخ النهاية", "Start date is after end date")}</p>}
    {error && <p role="alert" className="erp-error">{error}</p>}
    {(loading || busy) && <p className="empty" role="status">{busy ? tx("جارٍ تجهيز الكشف…", "Preparing statement…") : tx("جارٍ التحميل…", "Loading…")}</p>}
    {!keys.length && !error && <p className="empty">{tx("اختر عميلاً أو أكثر لعرض الكشف", "Choose one or more customers to view statements")}</p>}
    {many && statements.length > 0 && <>
      <div className="erp-toolbar">
        <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder={tx("بحث بالعميل أو الحساب", "Search customer or account")} aria-label={tx("بحث بالعميل أو الحساب", "Search customer or account")} />
        <select value={sign} onChange={e => setSign(e.target.value)} aria-label={tx("الرصيد", "Balance")}>
          <option value="all">{tx("كل الأرصدة", "All balances")}</option><option value="debit">{tx("مدين", "Debit")}</option>
          <option value="credit">{tx("دائن", "Credit")}</option><option value="zero">{tx("صفر", "Zero")}</option>
        </select>
        {actions}
      </div>
      {!listed.length ? <p className="empty">{tx("لا توجد نتائج", "No results")}</p> : <div className="erp-scroll"><table className="erp-table">
        <thead><tr>
          <th><input type="checkbox" aria-label={tx("تحديد كل النتائج", "Select all results")} checked={selected.size === listed.length}
            onChange={() => setSelected(selected.size === listed.length ? new Set() : new Set(listed.map(s => s.account.account_key)))} /></th>
          <th>{tx("العميل", "Customer")}</th><th>{tx("رقم الحساب", "Account no.")}</th><th>{tx("الرصيد الافتتاحي", "Opening balance")}</th>
          <th>{tx("مدين", "Debit")}</th><th>{tx("دائن", "Credit")}</th><th>{tx("الرصيد الختامي", "Closing balance")}</th>
        </tr></thead>
        <tbody>{listed.map(s => <tr key={s.account.account_key}>
          <td><input type="checkbox" aria-label={`${tx("تحديد", "Select")} ${customerName(s)}`} checked={selected.has(s.account.account_key)} onChange={() => toggle(s.account.account_key)} /></td>
          <td className="erp-red">{customerName(s)}</td><td className="erp-num">{s.account.account_key}</td>
          <td className="erp-num">{statementBalance(s.opening)}</td><td className="erp-num">{amount(s.debit)}</td><td className="erp-num">{amount(s.credit)}</td>
          <td className="erp-num erp-red">{statementBalance(s.closing)}</td>
        </tr>)}</tbody>
      </table></div>}
    </>}
    {statement && <>
      <p className="erp-customer"><span>{tx("اسم العميل", "Customer")}:</span> <strong className="erp-red">{customerName(statement)}</strong></p>
      <dl className="erp-totals">
        {([[tx("الرصيد الافتتاحي", "Opening balance"), statementBalance(statement.opening)], [tx("مدين", "Debit"), amount(statement.debit)],
          [tx("دائن", "Credit"), amount(statement.credit)], [tx("الرصيد الختامي", "Closing balance"), statementBalance(statement.closing), "erp-red"]]).map(([k, v, tone]) =>
          <div key={k}><dt>{k}</dt><dd className={tone}><bdi>{v}</bdi></dd></div>)}
      </dl>
      <div className="erp-toolbar">
        <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder={tx("بحث في الحركات", "Search movements")} aria-label={tx("بحث في الحركات", "Search movements")} />
        <select value={type} onChange={e => setType(e.target.value)} aria-label={tx("نوع الحركة", "Movement type")}>
          <option value="">{tx("كل الأنواع", "All types")}</option>{types.map(t => <option key={t}>{t}</option>)}
        </select>
        {actions}
      </div>
      {!filtered.length ? <p className="empty">{tx("لا توجد حركات", "No movements")}</p> : <div className="erp-scroll"><table className="erp-table erp-ledger">
        <thead><tr>
          <th><input type="checkbox" aria-label={tx("تحديد كل النتائج", "Select all results")} checked={selected.size === filtered.length}
            onChange={() => setSelected(selected.size === filtered.length ? new Set() : new Set(filtered.map(r => r.id)))} /></th>
          {headers.map((h, i) => <th key={h} className={i === 1 ? "erp-left erp-voucher" : i === 3 ? "erp-opposite" : ""}>{h}</th>)}
        </tr></thead>
        <tbody>{filtered.slice(page * PAGE, (page + 1) * PAGE).map(r => <tr key={r.id}>
          <td><input type="checkbox" aria-label={`${tx("تحديد", "Select")} ${r.date} ${r.voucher ?? ""}`} checked={selected.has(r.id)}
            onChange={() => toggle(r.id)} /></td>
          {cells(r).map((value, i) => <td key={i} className={i === 1 ? "erp-left erp-voucher" : i === 3 ? "erp-opposite" : i === 6 ? "erp-num erp-red" : i === 0 || i >= 4 ? "erp-num" : ""}>{value}</td>)}
        </tr>)}</tbody>
      </table></div>}
      {pages > 1 && <nav className="erp-pager" aria-label={tx("صفحات الجدول", "Table pages")}>
        <button type="button" className="btn btn-muted" disabled={page === 0} onClick={() => setPage(page - 1)}>{tx("السابق", "Previous")}</button>
        <span>{page + 1} / {pages}</span>
        <button type="button" className="btn btn-muted" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>{tx("التالي", "Next")}</button>
      </nav>}
    </>}
    {preview && <ErpStatementPreview html={preview.html} pages={preview.pages.length} onClose={() => setPreview(null)}
      onDownload={() => void downloadStatements(preview, pdfName()).catch(reason => setError(reason.message))} />}
  </section>;
}
