import { PackagePlus, PackageCheck, Printer, Search, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

import { hasProductionPermission, kgHundredths, type ProductionUser } from "../../../../shared/production";
import type { CompletedStage, DirectReceiptResult, IntakeOrder, IntakeProduct, OpeningBalance } from "../../../../shared/stock-intake";
import { confirmedProductionRejection, productionRequest } from "../../lib/production-api";
import { loadReportBranding } from "../../lib/report-branding";
import "./stock-intake.css";

type Line = { product: IntakeProduct; quantity: string };
type Mode = "" | "direct" | "opening";

const latin = (value: string) => value.replace(/[٠-٩]/g, d => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
  .replace(/[۰-۹]/g, d => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))).replace(/٫/g, ".");
const validKg = (value: string) => /^\d{1,12}(\.\d{1,2})?$/.test(value) && Number(value) > 0;
const kg = (value: string | number) => Number(value).toLocaleString("en-US", { maximumFractionDigits: 2 });
const escapeHtml = (value: string) => value.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export default function StockIntake({ user, language, onSaved }: { user: ProductionUser; language: string; onSaved: () => void }) {
  const en = language === "en";
  const t = (ar: string, english: string) => en ? english : ar;
  const canDirect = hasProductionPermission(user, "receive_unrecorded_production");
  const canOpening = hasProductionPermission(user, "manage_finished_warehouse");
  const named = (ar: string | null, english: string | null) => (en ? english : ar || english) || "—";
  const stageName = (stage: CompletedStage) => ({ cutting: t("القص", "Cutting"), printing: t("الطباعة", "Printing"), film: t("الفيلم", "Film"), required: t("الكمية المطلوبة", "Required quantity") })[stage];

  const [mode, setMode] = useState<Mode>("");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [orders, setOrders] = useState<IntakeOrder[]>([]);
  const [order, setOrder] = useState<IntakeOrder | null>(null);
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const [close, setClose] = useState(false);
  const [products, setProducts] = useState<IntakeProduct[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [notes, setNotes] = useState("");
  const [openings, setOpenings] = useState<OpeningBalance[]>([]);
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<Set<number>>(new Set());
  // The same key is sent again after a lost response, so nothing is saved twice.
  const requestId = useRef("");
  const draftKey = `${mode}|${order?.id}|${quantity}|${reason}|${close}|${notes}|${lines.map(l => `${l.product.id}:${l.quantity}`)}`;
  useEffect(() => { requestId.current = ""; }, [draftKey]);

  const fail = (cause: unknown) => setError(cause instanceof Error ? cause.message : t("تعذر تنفيذ العملية", "The operation failed"));
  const send = async <T,>(path: string, body: Record<string, unknown>) => {
    requestId.current ||= crypto.randomUUID();
    try {
      const result = await productionRequest<T>(path, { ...body, request_id: requestId.current });
      requestId.current = "";
      return result;
    } catch (cause) {
      if (confirmedProductionRejection(cause)) requestId.current = "";
      throw cause;
    }
  };

  const loadOpenings = useCallback(() => {
    void productionRequest<OpeningBalance[]>("/intake/openings").then(setOpenings).catch(fail);
  }, []);
  const generation = useRef(0);
  const find = useCallback(async (kind: Mode, term: string) => {
    if (!kind) return;
    const current = ++generation.current;
    try {
      const result = await productionRequest<any[]>(`/intake/${kind === "direct" ? "orders" : "products"}?search=${encodeURIComponent(term.trim())}`);
      if (current !== generation.current) return;
      kind === "direct" ? setOrders(result) : setProducts(result);
    } catch (cause) { if (current === generation.current) fail(cause); }
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => void find(mode, search), 300);
    return () => clearTimeout(timer);
  }, [mode, search, find]);

  const open = (next: Mode) => {
    setMode(current => current === next ? "" : next);
    setSearch(""); setError(""); setMessage(""); setOrder(null); setLines([]); setNotes("");
    if (next === "opening") loadOpenings();
  };
  const choose = (next: IntakeOrder) => { setOrder(next); setQuantity(""); setReason(""); setClose(false); setError(""); setMessage(""); };

  // Preview only; the server recalculates from the records when it saves.
  const totalReceived = order ? Number(order.received_kg) + (validKg(quantity) ? Number(quantity) : 0) : 0;
  const waste = order ? Math.max(0, Math.round((Number(order.basis_kg) - totalReceived) * 100) / 100) : 0;

  const saveDirect = async (event: FormEvent) => {
    event.preventDefault();
    if (!order || busy) return;
    if (quantity ? !validKg(quantity) : !(close && Number(order.received_kg) > 0)) return setError(t("أدخل كمية صحيحة بالكيلو", "Enter a valid kg quantity"));
    if (!reason) return setError(t("اختر السبب", "Choose the reason"));
    const over = totalReceived > Number(order.final_quantity_kg);
    const summary = [
      `${order.production_order_number}: ${t("استلام", "Receive")} ${kg(quantity || 0)} kg`,
      over ? t("تنبيه: المستلم أكبر من الكمية النهائية للأمر", "Warning: received exceeds the order's final quantity") : "",
      close ? `${t("سيُقفل الأمر ويُحتسب هدرًا:", "The order will close; recorded waste:")} ${kg(waste)} kg` : "",
    ].filter(Boolean).join("\n");
    if (!window.confirm(summary)) return;
    setBusy(true); setError("");
    try {
      const result = await send<DirectReceiptResult>("/intake/direct-receipts", {
        production_order_id: order.id, ...(quantity ? { quantity_kg: quantity } : {}), reason, close,
      });
      setMessage([result.voucher_number && `${t("حُفظ السند", "Saved voucher")} ${result.voucher_number}`,
        result.closed && `${t("أُقفل الأمر · الهدر", "Order closed · waste")} ${kg(result.waste_kg ?? 0)} kg`].filter(Boolean).join(" — "));
      setOrder(null);
      onSaved();
      await find("direct", search);
    } catch (cause) { fail(cause); }
    finally { setBusy(false); }
  };

  const saveOpenings = async () => {
    if (!lines.length || busy) return;
    if (lines.some(line => !validKg(line.quantity))) return setError(t("أدخل كمية صحيحة لكل منتج", "Enter a valid quantity for every product"));
    const total = lines.reduce((sum, line) => sum + kgHundredths(line.quantity), 0n);
    if (!window.confirm(`${t("حفظ رصيد افتتاحي لعدد منتجات:", "Save opening balances for products:")} ${lines.length} — ${kg(Number(total) / 100)} kg`)) return;
    setBusy(true); setError("");
    try {
      const result = await send<{ vouchers: string[] }>("/intake/openings", {
        ...(notes.trim() ? { notes: notes.trim() } : {}),
        items: lines.map(line => ({ customer_product_id: line.product.id, quantity_kg: line.quantity })),
      });
      setMessage(`${t("تم الحفظ:", "Saved:")} ${result.vouchers.join("، ")}`);
      setLines([]); setNotes("");
      loadOpenings(); onSaved();
    } catch (cause) { fail(cause); }
    finally { setBusy(false); }
  };

  const voidOpening = async (row: OpeningBalance) => {
    if (busy || !window.confirm(`${t("إلغاء الرصيد الافتتاحي", "Cancel opening balance")} ${row.voucher_number}؟`)) return;
    setBusy(true); setError("");
    try {
      await productionRequest(`/intake/openings/${row.id}/void`, { request_id: crypto.randomUUID() });
      loadOpenings(); onSaved();
    } catch (cause) { fail(cause); }
    finally { setBusy(false); }
  };

  const term = filter.trim().toLowerCase();
  const listed = openings.filter(row => !term || [row.voucher_number, row.customer_name, row.customer_name_ar, row.item_name, row.item_name_ar, row.size_caption]
    .join(" ").toLowerCase().includes(term));
  const picked = listed.filter(row => selected.has(row.id));

  const print = async () => {
    const target = window.open("", "_blank");
    if (!target) return setError(t("اسمح بالنوافذ المنبثقة للطباعة", "Allow pop-ups to print"));
    try {
      const brand = await loadReportBranding(en ? "en" : "ar");
      const factory = en ? brand.companyNameEn || brand.companyNameAr : brand.companyNameAr || brand.companyNameEn;
      const title = t("الأرصدة الافتتاحية للمنتجات التامة", "Finished-goods opening balances");
      const cells = (tag: string, values: string[]) => `<tr>${values.map(value => `<${tag}>${escapeHtml(value)}</${tag}>`).join("")}</tr>`;
      const rows = (picked.length ? picked : listed.filter(row => !row.voided_at));
      target.document.write(`<!doctype html><html dir="${en ? "ltr" : "rtl"}" lang="${en ? "en" : "ar"}"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>@page{size:A4;margin:10mm}body{font:11px sans-serif}header{display:flex;align-items:center;gap:10px}img{height:48px}table{width:100%;border-collapse:collapse}th,td{border:1px solid #999;padding:3px;text-align:center}thead{display:table-header-group}</style></head>
<body><header><img src="${brand.logoSrc}" alt=""><h2>${escapeHtml(factory)} — ${escapeHtml(title)}</h2></header><table><thead>${cells("th", [t("السند", "Voucher"), t("العميل", "Customer"), t("الصنف", "Product item"), t("المقاس", "Size"), t("الكمية (كجم)", "Quantity (kg)"), t("الحالة", "Status")])}</thead><tbody>${rows.map(row => cells("td",
        [row.voucher_number, named(row.customer_name_ar, row.customer_name), named(row.item_name_ar, row.item_name), row.size_caption ?? "—", kg(row.quantity_kg), row.voided_at ? t("ملغى", "Cancelled") : t("معتمد", "Posted")])).join("")}</tbody></table></body></html>`);
      target.document.close();
      setTimeout(() => { target.focus(); target.print(); }, 300);
    } catch (cause) { target.close(); fail(cause); }
  };

  if (!canDirect && !canOpening) return null;
  return <section className="stock-intake">
    <div className="stock-intake-bar">
      {canDirect && <button type="button" className={`prod-btn ${mode === "direct" ? "" : "secondary"}`} aria-expanded={mode === "direct"} onClick={() => open("direct")}><PackageCheck />{t("استلام مباشر من أمر إنتاج", "Direct receipt from production order")}</button>}
      {canOpening && <button type="button" className={`prod-btn ${mode === "opening" ? "" : "secondary"}`} aria-expanded={mode === "opening"} onClick={() => open("opening")}><PackagePlus />{t("رصيد افتتاحي", "Opening balance")}</button>}
    </div>
    {error && <div className="prod-error" role="alert"><span>{error}</span></div>}
    {message && <p className="stock-intake-done" role="status">{message}</p>}
    {mode && <>
      <label className="stock-intake-search"><Search aria-hidden /><input type="search" value={search} onChange={event => setSearch(event.target.value)}
        aria-label={t("بحث", "Search")} placeholder={mode === "direct" ? t("ابحث برقم الأمر أو العميل أو الصنف", "Order number, customer or item") : t("ابحث بالعميل أو الصنف أو المقاس", "Customer, item or size")} /></label>
    </>}

    {mode === "direct" && !order && <ul className="stock-intake-results">
      {orders.map(row => <li key={row.id}><button type="button" onClick={() => choose(row)}>
        <strong>{row.production_order_number} · {named(row.customer_name_ar, row.customer_name)}</strong>
        <small>{named(row.item_name_ar, row.item_name)} · <bdi>{row.size_caption ?? "—"}</bdi> · {t("مطلوب", "Requested")} {kg(row.quantity_kg)} · {t("مستلم", "Received")} {kg(row.received_kg)}</small>
      </button></li>)}
      {!orders.length && <li className="stock-intake-empty">{t("لا توجد أوامر نشطة مطابقة", "No matching active orders")}</li>}
    </ul>}
    {mode === "direct" && order && <form className="stock-intake-form" onSubmit={saveDirect}>
      <header><strong>{order.production_order_number} · {named(order.customer_name_ar, order.customer_name)}</strong>
        <button type="button" className="prod-btn quiet" onClick={() => setOrder(null)} aria-label={t("تغيير الأمر", "Change order")}><X /></button></header>
      <dl>
        <div><dt>{t("المطلوب", "Requested")}</dt><dd>{kg(order.quantity_kg)}</dd></div>
        <div><dt>{t("آخر مرحلة مكتملة", "Latest completed stage")}</dt><dd>{stageName(order.basis)} · {kg(order.basis_kg)}</dd></div>
        <div><dt>{t("مستلم سابقًا", "Already received")}</dt><dd>{kg(order.received_kg)}</dd></div>
      </dl>
      <label className="prod-field"><span>{t("الكمية المستلمة (كجم)", "Received weight (kg)")}</span>
        <input inputMode="decimal" value={quantity} onChange={event => setQuantity(latin(event.target.value))} /></label>
      <label className="prod-field"><span>{t("السبب", "Reason")}</span>
        <select value={reason} onChange={event => setReason(event.target.value)}>
          <option value="">{t("اختر السبب", "Choose a reason")}</option>
          {[["لم يسجل العامل الإنتاج", "Production was not recorded"], ["لم تسجل مرحلة من المراحل", "A stage was not recorded"], ["إنتاج قبل بدء استخدام النظام", "Produced before the system was used"]]
            .map(([ar, english]) => <option key={ar} value={ar}>{t(ar, english)}</option>)}
        </select></label>
      <label className="stock-intake-close"><input type="checkbox" checked={close} onChange={event => setClose(event.target.checked)} /> {t("إقفال أمر الإنتاج", "Close the production order")}</label>
      {close && <p className="stock-intake-waste">{t("الهدر المحتسب:", "Waste to record:")} <bdi>{kg(waste)} kg</bdi></p>}
      <button type="submit" className="prod-btn" disabled={busy}>{t("حفظ", "Save")}</button>
    </form>}

    {mode === "opening" && <>
      {search.trim() && <ul className="stock-intake-results">
        {products.map(product => <li key={product.id}><button type="button" disabled={lines.some(line => line.product.id === product.id) || lines.length >= 100}
          onClick={() => setLines(current => [...current, { product, quantity: "" }])}>
          <strong>{named(product.customer_name_ar, product.customer_name)} · <bdi>{product.size_caption ?? "—"}</bdi></strong>
          <small>{named(product.item_name_ar, product.item_name)} · #{product.id}{product.open_orders ? ` · ⚠ ${t("له أوامر إنتاج نشطة، استلم منها", "has active production orders; receive from them")} (${product.open_orders})` : ""}</small>
        </button></li>)}
        {!products.length && <li className="stock-intake-empty">{t("لا توجد منتجات مطابقة", "No matching products")}</li>}
      </ul>}
      {lines.length > 0 && <div className="stock-intake-form">
        {lines.map((line, index) => <div className="stock-intake-line" key={line.product.id}>
          <span>{named(line.product.customer_name_ar, line.product.customer_name)} · {named(line.product.item_name_ar, line.product.item_name)} · <bdi>{line.product.size_caption ?? "—"}</bdi></span>
          <input inputMode="decimal" value={line.quantity} placeholder="kg" aria-label={`${t("الكمية", "Quantity")} ${line.product.id}`}
            onChange={event => setLines(current => current.map((entry, i) => i === index ? { ...entry, quantity: latin(event.target.value) } : entry))} />
          <button type="button" className="prod-btn quiet" aria-label={t("حذف السطر", "Remove line")} onClick={() => setLines(current => current.filter((_, i) => i !== index))}><X /></button>
        </div>)}
        <label className="prod-field"><span>{t("ملاحظات", "Notes")}</span><input value={notes} maxLength={2000} onChange={event => setNotes(event.target.value)} /></label>
        <button type="button" className="prod-btn" disabled={busy} onClick={() => void saveOpenings()}>{t("حفظ الأرصدة", "Save balances")} ({lines.length})</button>
      </div>}
      {openings.length > 0 && <>
        <div className="stock-intake-bar">
          <input type="search" value={filter} onChange={event => setFilter(event.target.value)} placeholder={t("بحث في الأرصدة الافتتاحية", "Search opening balances")} aria-label={t("بحث في الأرصدة الافتتاحية", "Search opening balances")} />
          <button type="button" className="prod-btn quiet" disabled={!listed.length} onClick={() => void print()}><Printer />{t("طباعة", "Print")}{picked.length ? ` (${picked.length})` : ""}</button>
        </div>
        <div className="stock-intake-scroll"><table>
          <thead><tr><th><input type="checkbox" aria-label={t("تحديد الكل", "Select all")} checked={listed.length > 0 && picked.length === listed.length}
            onChange={() => setSelected(picked.length === listed.length ? new Set() : new Set(listed.map(row => row.id)))} /></th>
            <th>{t("السند", "Voucher")}</th><th>{t("العميل / الصنف", "Customer / item")}</th><th>{t("المقاس", "Size")}</th><th>kg</th><th></th></tr></thead>
          <tbody>{listed.map(row => <tr key={row.id} className={row.voided_at ? "voided" : ""}>
            <td><input type="checkbox" aria-label={row.voucher_number} checked={selected.has(row.id)} onChange={() => setSelected(current => { const next = new Set(current); if (!next.delete(row.id)) next.add(row.id); return next; })} /></td>
            <td><bdi>{row.voucher_number}</bdi></td><td>{named(row.customer_name_ar, row.customer_name)}<small>{named(row.item_name_ar, row.item_name)}</small></td>
            <td><bdi>{row.size_caption ?? "—"}</bdi></td><td>{kg(row.quantity_kg)}</td>
            <td>{row.voided_at ? t("ملغى", "Cancelled") : row.voidable && canOpening && <button type="button" className="prod-btn quiet" disabled={busy} onClick={() => void voidOpening(row)}>{t("إلغاء", "Cancel")}</button>}</td>
          </tr>)}</tbody>
        </table></div>
      </>}
    </>}
  </section>;
}
