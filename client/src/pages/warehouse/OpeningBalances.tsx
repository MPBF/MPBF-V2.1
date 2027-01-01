import { Ban, ChevronDown, Plus, Printer, Trash2 } from "lucide-react";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";

import { kgHundredths } from "../../../../shared/production";
import type { IntakeCustomer, IntakeProduct, OpeningBalance } from "../../../../shared/stock-intake";
import { openingVoucherHtml } from "../../lib/opening-voucher-print";
import { confirmedProductionRejection, productionRequest } from "../../lib/production-api";
import { loadReportBranding } from "../../lib/report-branding";
import SearchSelect from "./SearchSelect";

type Line = { key: number; customer: string; product: string; quantity: string };
const latin = (value: string) => value.replace(/[٠-٩]/g, d => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
  .replace(/[۰-۹]/g, d => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))).replace(/٫/g, ".");
const validKg = (value: string) => /^\d{1,12}(\.\d{1,2})?$/.test(value) && Number(value) > 0;
const kg = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 2 });
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh" }).format(new Date());
const blank = (key: number): Line => ({ key, customer: "", product: "", quantity: "" });

export default function OpeningBalances({ language, onSaved }: { language: string; onSaved: () => void }) {
  const en = language === "en";
  const t = (ar: string, english: string) => en ? english : ar;
  const named = (ar: string | null, english: string | null) => (en ? english : ar || english) || "—";

  const [date, setDate] = useState(today);
  const [number, setNumber] = useState("…");
  const [lines, setLines] = useState<Line[]>([blank(1)]);
  const [notes, setNotes] = useState("");
  const [customers, setCustomers] = useState<IntakeCustomer[]>([]);
  const [products, setProducts] = useState<Record<string, IntakeProduct[]>>({});
  const [openings, setOpenings] = useState<OpeningBalance[]>([]);
  const [filter, setFilter] = useState("");
  const [status, setStatus] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [expanded, setExpanded] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const nextKey = useRef(2);
  const requested = useRef(new Set<string>());
  const requestId = useRef("");
  const draft = JSON.stringify([date, notes, lines]);
  // The same key is sent again after a lost response, so nothing is saved twice.
  useEffect(() => { requestId.current = ""; }, [draft]);

  const fail = (cause: unknown) => setError(cause instanceof Error ? cause.message : t("تعذر تنفيذ العملية", "The operation failed"));
  const load = useCallback(() => {
    void productionRequest<OpeningBalance[]>("/intake/openings").then(setOpenings).catch(fail);
    void productionRequest<{ voucher_number: string }>("/intake/opening-number").then(result => setNumber(result.voucher_number)).catch(fail);
  }, []);
  useEffect(() => {
    load();
    void productionRequest<IntakeCustomer[]>("/intake/customers").then(setCustomers).catch(fail);
  }, [load]);

  const update = (key: number, change: Partial<Line>) => {
    setSaved(""); setError("");
    setLines(current => current.map(line => line.key === key ? { ...line, ...change } : line));
  };
  const chooseCustomer = (key: number, customer: string) => {
    update(key, { customer, product: "" });
    if (requested.current.has(customer)) return;
    requested.current.add(customer);
    void productionRequest<IntakeProduct[]>(`/intake/products?customer_id=${encodeURIComponent(customer)}`)
      .then(result => setProducts(current => ({ ...current, [customer]: result })))
      .catch(cause => { requested.current.delete(customer); fail(cause); });
  };
  const addLine = () => setLines(current => [...current, { ...blank(nextKey.current++), customer: current.at(-1)?.customer ?? "" }]);

  const customerOptions = customers.map(customer => ({ value: customer.id, label: `${named(customer.name_ar, customer.name)} (${customer.id})` }));
  const productLabel = (product: IntakeProduct) => [named(product.item_name_ar, product.item_name), product.size_caption,
    product.thickness && `${Number(product.thickness)} µm`, en ? product.color : product.color_ar || product.color, `#${product.id}`].filter(Boolean).join(" · ");
  const total = lines.reduce((sum, line) => sum + (validKg(line.quantity) ? Number(kgHundredths(line.quantity)) : 0), 0) / 100;

  const print = async (numbers: string[]) => {
    // Opened before awaiting so the browser does not block it.
    const popup = window.open("", "_blank");
    if (!popup) return setError(t("اسمح بالنوافذ المنبثقة للطباعة", "Allow pop-ups to print"));
    try {
      const [brand, records] = await Promise.all([loadReportBranding(en ? "en" : "ar"), productionRequest<OpeningBalance[]>("/intake/openings")]);
      popup.opener = null;
      popup.document.write(openingVoucherHtml(numbers.map(value => records.filter(row => row.voucher_number === value)).filter(group => group.length), brand, language));
      popup.document.close();
      setTimeout(() => { popup.focus(); popup.print(); }, 300);
    } catch (cause) { popup.close(); fail(cause); }
  };

  const save = async () => {
    if (busy) return;
    const filled = lines.filter(line => line.product || line.quantity);
    if (!filled.length || filled.some(line => !line.customer || !line.product || !validKg(line.quantity)))
      return setError(t("أكمل العميل والمنتج والكمية في كل سطر", "Complete customer, product and quantity on every line"));
    if (!date) return setError(t("حدد تاريخ السند", "Set the voucher date"));
    const sum = filled.reduce((value, line) => value + Number(line.quantity), 0);
    if (!window.confirm(`${t("حفظ السند؟ عدد الأسطر:", "Save the voucher? Lines:")} ${filled.length} — ${kg(sum)} kg`)) return;
    setBusy(true); setError("");
    requestId.current ||= crypto.randomUUID();
    try {
      const result = await productionRequest<{ voucher_number: string }>("/intake/openings", {
        request_id: requestId.current, date, ...(notes.trim() ? { notes: notes.trim() } : {}),
        items: filled.map(line => ({ customer_product_id: Number(line.product), quantity_kg: line.quantity })),
      });
      requestId.current = "";
      setSaved(result.voucher_number);
      setLines([blank(nextKey.current++)]); setNotes("");
      load(); onSaved();
    } catch (cause) {
      if (confirmedProductionRejection(cause)) requestId.current = "";
      fail(cause);
    } finally { setBusy(false); }
  };

  const voidLine = async (row: OpeningBalance) => {
    if (busy || !window.confirm(`${t("إلغاء هذا السطر من", "Cancel this line of")} ${row.voucher_number}؟`)) return;
    setBusy(true); setError("");
    try {
      await productionRequest(`/intake/openings/${row.id}/void`, { request_id: crypto.randomUUID() });
      load(); onSaved();
    } catch (cause) { fail(cause); }
    finally { setBusy(false); }
  };

  const groups = new Map<string, OpeningBalance[]>();
  for (const row of openings) groups.set(row.voucher_number, [row, ...(groups.get(row.voucher_number) ?? [])]);
  const term = filter.trim().toLocaleLowerCase();
  const listed = [...groups.entries()].filter(([voucher, rows]) => {
    const live = rows.some(row => !row.voided_at);
    if (status && (status === "posted") !== live) return false;
    return !term || [voucher, rows[0].voucher_date, ...rows.flatMap(row => [row.customer_name, row.customer_name_ar, row.item_name, row.item_name_ar, row.size_caption])]
      .join(" ").toLocaleLowerCase().includes(term);
  });
  const picked = listed.map(([voucher]) => voucher).filter(voucher => selected.includes(voucher));

  return <div className="opening">
    <section className="opening-card" aria-label={t("سند رصيد افتتاحي", "Opening balance voucher")}>
      <div className="opening-head">
        <label><span>{t("رقم السند", "Voucher number")}</span><output dir="ltr">{number}</output></label>
        <label><span>{t("التاريخ", "Date")}</span><input type="date" value={date} max={today()} onChange={event => { setDate(event.target.value); setSaved(""); }} /></label>
        <label className="opening-notes"><span>{t("ملاحظات", "Notes")}</span><input value={notes} maxLength={2000} onChange={event => setNotes(event.target.value)} /></label>
      </div>
      <table className="opening-lines">
        <thead><tr><th>#</th><th>{t("العميل", "Customer")}</th><th>{t("منتج العميل", "Customer product")}</th><th>{t("الكمية (كجم)", "Quantity (kg)")}</th><th></th></tr></thead>
        <tbody>{lines.map((line, index) => {
          const list = products[line.customer] ?? [];
          const product = list.find(entry => String(entry.id) === line.product);
          const used = new Set(lines.filter(entry => entry.key !== line.key).map(entry => entry.product));
          return <tr key={line.key}>
            <td>{index + 1}</td>
            <td><SearchSelect options={customerOptions} value={line.customer} onChange={value => chooseCustomer(line.key, value)}
              label={`${t("العميل", "Customer")} ${index + 1}`} placeholder={t("اختر العميل", "Select customer")} empty={t("لا توجد نتائج", "No results")} /></td>
            <td><SearchSelect options={list.map(entry => ({ value: String(entry.id), label: productLabel(entry), disabled: used.has(String(entry.id)) }))}
              value={line.product} onChange={value => update(line.key, { product: value })} disabled={!line.customer}
              label={`${t("منتج العميل", "Customer product")} ${index + 1}`} placeholder={t("اختر المنتج", "Choose product")} empty={t("لا توجد نتائج", "No results")} />
              {!!product?.open_orders && <small className="opening-warning">⚠ {t("له أوامر إنتاج نشطة، استلم منها", "has active production orders; receive from them")} ({product.open_orders})</small>}</td>
            <td><input inputMode="decimal" value={line.quantity} aria-label={`${t("الكمية (كجم)", "Quantity (kg)")} ${index + 1}`}
              onChange={event => update(line.key, { quantity: latin(event.target.value) })} /></td>
            <td><button type="button" className="opening-icon" title={t("حذف السطر", "Remove line")} aria-label={`${t("حذف السطر", "Remove line")} ${index + 1}`}
              disabled={lines.length === 1} onClick={() => setLines(current => current.filter(entry => entry.key !== line.key))}><Trash2 /></button></td>
          </tr>;
        })}</tbody>
        <tfoot><tr><td colSpan={3}><button type="button" className="prod-btn quiet" disabled={lines.length >= 100} onClick={addLine}><Plus />{t("إضافة سطر", "Add line")}</button></td>
          <td><strong dir="ltr">{kg(total)} kg</strong></td><td></td></tr></tfoot>
      </table>
      {error && <div className="prod-error" role="alert"><span>{error}</span></div>}
      <div className="opening-actions">
        <button type="button" className="prod-btn" disabled={busy} onClick={() => void save()}>{t("حفظ السند", "Save voucher")}</button>
        {saved && <><span className="stock-intake-done" role="status">{t("حُفظ السند", "Saved voucher")} <bdi>{saved}</bdi></span>
          <button type="button" className="prod-btn secondary" onClick={() => void print([saved])}><Printer />{t("طباعة السند", "Print voucher")}</button></>}
      </div>
    </section>

    {groups.size > 0 && <section className="opening-card">
      <div className="opening-actions">
        <input type="search" value={filter} onChange={event => setFilter(event.target.value)} placeholder={t("بحث في السندات", "Search vouchers")} aria-label={t("بحث في السندات", "Search vouchers")} />
        <select value={status} onChange={event => setStatus(event.target.value)} aria-label={t("الحالة", "Status")}>
          <option value="">{t("كل الحالات", "All statuses")}</option><option value="posted">{t("معتمد", "Posted")}</option><option value="voided">{t("ملغى", "Cancelled")}</option>
        </select>
        <button type="button" className="prod-btn quiet" disabled={!picked.length} onClick={() => void print(picked)}><Printer />{t("طباعة المحدد", "Print selected")} ({picked.length})</button>
      </div>
      <div className="opening-scroll"><table className="opening-list">
        <thead><tr><th><input type="checkbox" aria-label={t("تحديد الكل", "Select all")} checked={listed.length > 0 && picked.length === listed.length}
          onChange={() => setSelected(picked.length === listed.length ? [] : listed.map(([voucher]) => voucher))} /></th>
          <th>{t("السند", "Voucher")}</th><th>{t("التاريخ", "Date")}</th><th>{t("العميل", "Customer")}</th><th>kg</th><th></th></tr></thead>
        <tbody>{listed.map(([voucher, rows]) => {
          const live = rows.filter(row => !row.voided_at);
          const names = [...new Set(rows.map(row => named(row.customer_name_ar, row.customer_name)))];
          const isOpen = expanded === voucher;
          return <Fragment key={voucher}>
            <tr className={live.length ? "" : "voided"}>
              <td><input type="checkbox" aria-label={voucher} checked={selected.includes(voucher)}
                onChange={() => setSelected(current => current.includes(voucher) ? current.filter(value => value !== voucher) : [...current, voucher])} /></td>
              <td><button type="button" className="opening-toggle" aria-expanded={isOpen} onClick={() => setExpanded(isOpen ? "" : voucher)}><bdi>{voucher}</bdi><ChevronDown /></button></td>
              <td><bdi>{rows[0].voucher_date}</bdi></td>
              <td>{names[0]}{names.length > 1 ? ` +${names.length - 1}` : ""}</td>
              <td>{kg(live.reduce((sum, row) => sum + Number(row.quantity_kg), 0))}</td>
              <td><button type="button" className="opening-icon" title={t("طباعة السند", "Print voucher")} aria-label={`${t("طباعة السند", "Print voucher")} ${voucher}`} onClick={() => void print([voucher])}><Printer /></button></td>
            </tr>
            {isOpen && rows.map(row => <tr key={row.id} className={`opening-detail${row.voided_at ? " voided" : ""}`}>
              <td></td><td>{row.line_number}</td><td colSpan={2}>{named(row.customer_name_ar, row.customer_name)} · {named(row.item_name_ar, row.item_name)} · <bdi>{row.size_caption ?? "—"}</bdi></td>
              <td>{kg(Number(row.quantity_kg))}</td>
              <td>{row.voided_at ? t("ملغى", "Cancelled") : row.voidable && <button type="button" className="opening-icon" title={t("إلغاء السطر", "Cancel line")} aria-label={`${t("إلغاء السطر", "Cancel line")} ${row.line_number}`} disabled={busy} onClick={() => void voidLine(row)}><Ban /></button>}</td>
            </tr>)}
          </Fragment>;
        })}</tbody>
      </table></div>
    </section>}
  </div>;
}
