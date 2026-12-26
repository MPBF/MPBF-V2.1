import { useEffect, useMemo, useState } from "react";
import { Check, Printer, Unlink } from "lucide-react";
import { api } from "../../lib/app-api";
import { count, printReport, searchKey, tx } from "./erp-shared";
import "./erp.css";

type Suggestion = { customer_id: string; score: number; by: "tax" | "name" };
type Account = { account_key: number; name: string; movements: number; customer_id: string | null; renamed: boolean; suggestions: Suggestion[] };
type Customer = { id: string; name: string | null; name_ar: string | null };
const PAGE = 50;
const STRONG = 0.9;

export default function ErpLinksTab({ refreshToken }: { refreshToken: number }) {
  const [data, setData] = useState<{ accounts: Account[]; customers: Customer[] } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [status, setStatus] = useState("suggested");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [choices, setChoices] = useState<Record<number, string>>({});

  useEffect(() => {
    let active = true;
    api("/erp/links").then(result => { if (active) { setData(result); setError(""); } })
      .catch(reason => { if (active) setError(reason.message); });
    return () => { active = false; };
  }, [refreshToken, reload]);
  useEffect(() => { setPage(0); setSelected(new Set()); }, [status, search]);

  const names = useMemo(() => new Map((data?.customers ?? []).map(c =>
    [c.id, `${(tx(c.name_ar ?? "", c.name ?? "") || c.name || c.name_ar || "").trim()} — ${c.id}`])), [data]);
  const ids = useMemo(() => new Map([...names].map(([id, label]) => [label, id])), [names]);
  /** What the row will save: an explicit pick, else the saved link, else the best suggestion. */
  const target = (a: Account) => {
    const typed = choices[a.account_key];
    return typed !== undefined ? ids.get(typed) ?? null : a.customer_id ?? a.suggestions[0]?.customer_id ?? null;
  };
  const pending = (a: Account) => Boolean(target(a)) && (target(a) !== a.customer_id || a.renamed);

  const filtered = useMemo(() => {
    const term = searchKey(search);
    return (data?.accounts ?? []).filter(a => {
      const linked = Boolean(a.customer_id), best = a.suggestions[0]?.score ?? 0;
      const inStatus = status === "all" || (status === "linked" ? linked : status === "review" ? a.renamed
        : status === "strong" ? !linked && best >= STRONG : status === "suggested" ? !linked && best > 0 : !linked && !best);
      return inStatus && (!term || String(a.account_key) === term ||
        searchKey(`${a.name} ${a.customer_id ? names.get(a.customer_id) : ""}`).includes(term));
    }).sort((a, b) => status === "suggested" || status === "strong" ? b.suggestions[0].score - a.suggestions[0].score : 0);
  }, [data, status, search, names]);

  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const current = Math.min(page, pages - 1);
  const visible = filtered.slice(current * PAGE, (current + 1) * PAGE);
  const chosen = filtered.filter(a => selected.has(a.account_key));
  const ready = chosen.filter(pending);

  const run = async (work: () => Promise<unknown>, keys: number[]) => {
    setBusy(true); setError("");
    try {
      await work();
      setChoices(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => !keys.includes(Number(key)))));
      setSelected(previous => new Set([...previous].filter(key => !keys.includes(key))));
      setReload(n => n + 1);
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  };
  const save = (rows: Account[]) => run(() => api("/erp/links", { method: "POST",
    body: JSON.stringify({ items: rows.map(a => ({ account_key: a.account_key, customer_id: target(a) })) }) }), rows.map(a => a.account_key));
  const unlink = (a: Account) => {
    if (window.confirm(`${tx("إلغاء ربط الحساب", "Unlink account")}: ${a.name}؟`))
      void run(() => api(`/erp/links/${a.account_key}`, { method: "DELETE" }), [a.account_key]);
  };
  const basis = (a: Account) => {
    if (a.renamed) return tx("تغير اسم الحساب، راجعه", "Account renamed, review");
    if (a.customer_id) return tx("مرتبط", "Linked");
    const match = a.suggestions.find(s => s.customer_id === target(a));
    if (match) return match.by === "tax" ? tx("الرقم الضريبي", "Tax number") : `${tx("تشابه الاسم", "Name")} ${Math.round(match.score * 100)}%`;
    return target(a) ? tx("اختيار يدوي", "Manual") : tx("بلا اقتراح", "No suggestion");
  };

  const print = () => {
    const rows = chosen.length ? chosen : filtered;
    void printReport({
      title: tx("ربط حسابات ERP بالعملاء", "ERP account links"),
      meta: [[tx("عدد الحسابات", "Accounts"), count(rows.length)]],
      columns: [{ label: tx("رقم الحساب", "Account no."), width: "11%" }, { label: tx("حساب ERP", "ERP account"), width: "38%" },
        { label: tx("العميل", "Customer"), width: "36%" }, { label: tx("الحالة", "Status"), width: "15%" }],
      // Unsaved suggestions are not printed as if they were links.
      rows: rows.map(a => [String(a.account_key), a.name, a.customer_id ? names.get(a.customer_id) ?? a.customer_id : "—",
        a.customer_id ? basis(a) : tx("غير مرتبط", "Not linked")]),
      totals: [[tx("المرتبط", "Linked"), count(rows.filter(a => a.customer_id).length)]],
    }).catch(reason => setError(reason.message));
  };

  const allSelected = filtered.length > 0 && filtered.every(a => selected.has(a.account_key));
  return <section className="panel erp-panel">
    <div className="erp-toolbar">
      <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder={tx("بحث بالحساب أو العميل", "Search account or customer")} aria-label={tx("بحث بالحساب أو العميل", "Search account or customer")} />
      <select value={status} onChange={e => setStatus(e.target.value)} aria-label={tx("حالة الربط", "Link status")}>
        <option value="suggested">{tx("مقترحة", "Suggested")}</option><option value="strong">{tx("اقتراحات قوية", "Strong suggestions")}</option>
        <option value="none">{tx("بلا اقتراح", "No suggestion")}</option><option value="linked">{tx("مرتبطة", "Linked")}</option>
        <option value="review">{tx("تحتاج مراجعة", "Needs review")}</option><option value="all">{tx("الكل", "All")}</option>
      </select>
      <button type="button" className="btn btn-primary" disabled={busy || !ready.length} onClick={() => {
        if (window.confirm(`${tx("اعتماد الربط لعدد", "Link accounts")}: ${ready.length}؟`)) void save(ready);
      }}><Check size={16} aria-hidden /> {tx("اعتماد المحدد", "Approve selected")} ({count(ready.length)})</button>
      <button type="button" className="btn btn-muted" disabled={!filtered.length} onClick={print} title={chosen.length ? tx("طباعة المحدد", "Print selected") : tx("طباعة النتائج", "Print results")}>
        <Printer size={16} aria-hidden /> {count(chosen.length || filtered.length)}
      </button>
    </div>
    {data && <p>{tx("المرتبط", "Linked")}: {count(data.accounts.filter(a => a.customer_id).length)} {tx("من", "of")} {count(data.accounts.length)}</p>}
    {error && <p role="alert" className="erp-error">{error}</p>}
    <datalist id="erp-link-customers">{[...ids.keys()].map(label => <option key={label} value={label} />)}</datalist>
    {!data ? !error && <p className="empty" role="status">{tx("جارٍ تحليل الأسماء…", "Matching names…")}</p> : !filtered.length
      ? <p className="empty">{tx("لا توجد نتائج", "No results")}</p>
      : <div className="table-wrap"><table className="erp-table">
        <thead><tr>
          <th><input type="checkbox" aria-label={tx("تحديد كل النتائج", "Select all results")} checked={allSelected}
            onChange={() => setSelected(allSelected ? new Set() : new Set(filtered.map(a => a.account_key)))} /></th>
          <th>{tx("حساب ERP", "ERP account")}</th><th>{tx("الحركات", "Movements")}</th><th>{tx("العميل", "Customer")}</th>
          <th>{tx("الأساس", "Basis")}</th><th><span className="erp-sr">{tx("إجراءات", "Actions")}</span></th>
        </tr></thead>
        <tbody>{visible.map(a => <tr key={a.account_key}>
          <td><input type="checkbox" aria-label={`${tx("تحديد", "Select")} ${a.name}`} checked={selected.has(a.account_key)}
            onChange={() => setSelected(previous => { const next = new Set(previous); if (!next.delete(a.account_key)) next.add(a.account_key); return next; })} /></td>
          <td>{a.name} <small className="erp-num">#{a.account_key}</small></td>
          <td className="erp-num">{count(a.movements)}</td>
          <td><div className="erp-pick">
            {a.suggestions.length > 1 && <select aria-label={`${tx("اقتراحات", "Suggestions for")} ${a.name}`} value={target(a) ?? ""}
              onChange={e => setChoices(previous => ({ ...previous, [a.account_key]: names.get(e.target.value) ?? "" }))}>
              {!a.suggestions.some(s => s.customer_id === target(a)) && <option value={target(a) ?? ""}>{tx("اختيار يدوي", "Manual")}</option>}
              {a.suggestions.map(s => <option key={s.customer_id} value={s.customer_id}>{names.get(s.customer_id)}</option>)}
            </select>}
            <input list="erp-link-customers" aria-label={`${tx("عميل الحساب", "Customer for")} ${a.name}`} placeholder={tx("ابحث عن عميل", "Find a customer")}
              value={choices[a.account_key] ?? (target(a) ? names.get(target(a)!) ?? "" : "")}
              onFocus={e => e.target.select()}
              onChange={e => setChoices(previous => ({ ...previous, [a.account_key]: e.target.value }))} />
          </div></td>
          <td>{basis(a)}</td>
          <td className="erp-num">
            <button type="button" className="btn btn-plain" disabled={busy || !pending(a)} title={tx("اعتماد الربط", "Approve link")} aria-label={`${tx("اعتماد ربط", "Approve link for")} ${a.name}`} onClick={() => void save([a])}><Check size={18} /></button>
            {a.customer_id && <button type="button" className="btn btn-plain" disabled={busy} title={tx("إلغاء الربط", "Unlink")} aria-label={`${tx("إلغاء ربط", "Unlink")} ${a.name}`} onClick={() => unlink(a)}><Unlink size={18} /></button>}
          </td>
        </tr>)}</tbody>
      </table></div>}
    {pages > 1 && <nav className="erp-pager" aria-label={tx("صفحات الجدول", "Table pages")}>
      <button type="button" className="btn btn-muted" disabled={current === 0} onClick={() => setPage(current - 1)}>{tx("السابق", "Previous")}</button>
      <span>{current + 1} / {pages}</span>
      <button type="button" className="btn btn-muted" disabled={current >= pages - 1} onClick={() => setPage(current + 1)}>{tx("التالي", "Next")}</button>
    </nav>}
  </section>;
}
