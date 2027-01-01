import { PackagePlus, PackageCheck, Search, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

import { hasProductionPermission, type ProductionUser } from "../../../../shared/production";
import type { CompletedStage, DirectReceiptResult, IntakeOrder } from "../../../../shared/stock-intake";
import { confirmedProductionRejection, productionRequest } from "../../lib/production-api";
import OpeningBalances from "./OpeningBalances";
import "./stock-intake.css";

type Mode = "" | "direct" | "opening";

const latin = (value: string) => value.replace(/[٠-٩]/g, d => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
  .replace(/[۰-۹]/g, d => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))).replace(/٫/g, ".");
const validKg = (value: string) => /^\d{1,12}(\.\d{1,2})?$/.test(value) && Number(value) > 0;
const kg = (value: string | number) => Number(value).toLocaleString("en-US", { maximumFractionDigits: 2 });
export default function StockIntake({ user, language, onSaved }: { user: ProductionUser; language: string; onSaved: () => void }) {
  const en = language === "en";
  const t = (ar: string, english: string) => en ? english : ar;
  const canDirect = hasProductionPermission(user, "receive_unrecorded_production");
  const canOpening = hasProductionPermission(user, "manage_finished_warehouse");
  const named = (ar: string | null, english: string | null) => (en ? english : ar || english) || "—";
  const stageName = (stage: CompletedStage) => ({ cutting: t("القص", "Cutting"), printing: t("الطباعة", "Printing"), film: t("الفيلم", "Film"), required: t("الكمية المطلوبة", "Required quantity") })[stage];

  const [mode, setMode] = useState<Mode>("");
  // Mounted on first use and kept, so an unsaved voucher survives switching away.
  const opened = useRef(false);
  if (mode === "opening") opened.current = true;
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [orders, setOrders] = useState<IntakeOrder[]>([]);
  const [order, setOrder] = useState<IntakeOrder | null>(null);
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const [close, setClose] = useState(false);
  // The same key is sent again after a lost response, so nothing is saved twice.
  const requestId = useRef("");
  const draftKey = `${order?.id}|${quantity}|${reason}|${close}`;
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

  const generation = useRef(0);
  const find = useCallback(async (term: string) => {
    const current = ++generation.current;
    try {
      const result = await productionRequest<IntakeOrder[]>(`/intake/orders?search=${encodeURIComponent(term.trim())}`);
      if (current === generation.current) setOrders(result);
    } catch (cause) { if (current === generation.current) fail(cause); }
  }, []);
  useEffect(() => {
    if (mode !== "direct") return;
    const timer = setTimeout(() => void find(search), 300);
    return () => clearTimeout(timer);
  }, [mode, search, find]);

  const open = (next: Mode) => {
    setMode(current => current === next ? "" : next);
    setSearch(""); setError(""); setMessage(""); setOrder(null);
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
      await find(search);
    } catch (cause) { fail(cause); }
    finally { setBusy(false); }
  };

  if (!canDirect && !canOpening) return null;
  return <section className="stock-intake">
    <div className="stock-intake-bar">
      {canDirect && <button type="button" className={`prod-btn ${mode === "direct" ? "" : "secondary"}`} aria-expanded={mode === "direct"} onClick={() => open("direct")}><PackageCheck />{t("استلام مباشر من أمر إنتاج", "Direct receipt from production order")}</button>}
      {canOpening && <button type="button" className={`prod-btn ${mode === "opening" ? "" : "secondary"}`} aria-expanded={mode === "opening"} onClick={() => open("opening")}><PackagePlus />{t("سند رصيد افتتاحي", "Opening balance voucher")}</button>}
    </div>
    {error && <div className="prod-error" role="alert"><span>{error}</span></div>}
    {message && <p className="stock-intake-done" role="status">{message}</p>}
    {mode === "direct" && <label className="stock-intake-search"><Search aria-hidden /><input type="search" value={search} onChange={event => setSearch(event.target.value)}
        aria-label={t("بحث", "Search")} placeholder={t("ابحث برقم الأمر أو العميل أو الصنف", "Order number, customer or item")} /></label>}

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

    {canOpening && <div hidden={mode !== "opening"}>{opened.current && <OpeningBalances language={language} onSaved={onSaved} />}</div>}
  </section>;
}
