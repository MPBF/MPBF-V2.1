import { useEffect, useState, type KeyboardEvent } from "react";
import { X } from "lucide-react";
import { searchKey, tx } from "../pages/erp/erp-shared";

export type ErpOption = { account_key: number; name: string; linked: boolean };
const LIMIT = 50;

/**
 * Optional ERP account link inside the customer form. Admin only: it stays hidden when the server refuses.
 * A customer may hold several ERP accounts; nothing is saved until the form is submitted.
 */
export default function ErpAccountField({ customerId, disabled, onChange }: {
  customerId: string; disabled: boolean; onChange: (add: number[], remove: number[]) => void;
}) {
  const [options, setOptions] = useState<ErpOption[] | null>(null);
  const [hidden, setHidden] = useState(false);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/erp/link-options?customer=${encodeURIComponent(customerId)}`, { credentials: "include", signal: controller.signal })
      .then(async response => {
        if (response.status === 403) return setHidden(true);
        const body = await response.json();
        if (!response.ok || !Array.isArray(body)) throw new Error();
        setOptions(body);
        setSelected(body.filter((o: ErpOption) => o.linked).map((o: ErpOption) => o.account_key));
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [customerId]);

  if (hidden) return null;

  const needle = searchKey(query);
  const matches = (options ?? []).filter(o => !selected.includes(o.account_key)
    && (!needle || searchKey(`${o.name} ${o.account_key}`).includes(needle)));
  const shown = matches.slice(0, LIMIT);
  const index = Math.min(active, Math.max(0, shown.length - 1));

  const update = (next: number[]) => {
    setSelected(next);
    const linked = (options ?? []).filter(o => o.linked).map(o => o.account_key);
    onChange(next.filter(key => !linked.includes(key)), linked.filter(key => !next.includes(key)));
  };
  const choose = (option: ErpOption) => { update([...selected, option.account_key]); setQuery(""); setOpen(false); };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      if (shown.length) setActive((index + (event.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (open && shown[index]) choose(shown[index]);
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  };

  return <div className="field customer-modal-erp">
    <label htmlFor="customer-erp">{tx("حساب ERP (اختياري)", "ERP account (optional)")}</label>
    {selected.length > 0 && <ul>
      {selected.map(key => {
        const name = options?.find(o => o.account_key === key)?.name ?? "";
        return <li key={key}><span>{name} <bdi>({key})</bdi></span>
          <button type="button" disabled={disabled} onClick={() => update(selected.filter(k => k !== key))}
            title={tx("إلغاء الربط", "Unlink")} aria-label={`${tx("إلغاء الربط", "Unlink")}: ${name}`}><X size={14} /></button></li>;
      })}
    </ul>}
    <input id="customer-erp" type="text" role="combobox" autoComplete="off" aria-expanded={open} aria-controls="customer-erp-options"
      aria-activedescendant={open && shown[index] ? `customer-erp-${shown[index].account_key}` : undefined}
      value={query} disabled={disabled || !options}
      placeholder={failed ? tx("تعذر تحميل حسابات ERP", "ERP accounts could not be loaded")
        : !options ? tx("جارٍ التحميل…", "Loading…") : tx("ابحث بالاسم أو رقم الحساب…", "Search by name or account number…")}
      onChange={event => { setQuery(event.target.value); setActive(0); setOpen(true); }}
      onClick={() => setOpen(true)} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onKeyDown={onKeyDown} />
    {open && options && <div id="customer-erp-options" role="listbox" className="customer-modal-erp-list">
      {shown.map((option, i) => <button type="button" role="option" tabIndex={-1} key={option.account_key}
        id={`customer-erp-${option.account_key}`} aria-selected={i === index}
        onMouseDown={event => event.preventDefault()} onClick={() => choose(option)}>
        {option.name} <bdi>({option.account_key})</bdi></button>)}
      {!shown.length && <p>{tx("لا توجد حسابات غير مرتبطة مطابقة", "No matching unlinked accounts")}</p>}
      {matches.length > LIMIT && <p>{tx("اكتب لتضييق النتائج", "Type to narrow the results")}</p>}
    </div>}
  </div>;
}
