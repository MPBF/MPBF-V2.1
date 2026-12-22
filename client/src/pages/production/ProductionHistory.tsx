import { useEffect, useState, type FormEvent } from "react";
import { Link } from "wouter";
import type { ProductionHistoryKind, ProductionHistoryFilter, ProductionHistoryRecords, StorageLocation } from "../../../../shared/production";
import { kgHundredths } from "../../../../shared/production";
import { productionApi } from "../../lib/production-api";
import { printReceipt } from "../../lib/receipt-print";
import { FilmDurationSummary } from "./FilmDurationSummary";
import { formatNumber } from "../../lib/format-number";

type Record = ProductionHistoryRecords[ProductionHistoryKind];
type Props = {
  kind: ProductionHistoryKind; language: string; title: string; orderId?: number;
  locations?: StorageLocation[]; refresh?: unknown; defaultOpen?: boolean; presentation?: "default" | "cards";
  onForceCompleteRoll?: (roll: ProductionHistoryRecords["rolls"]) => void;
  busy?: boolean;
};
export function ProductionHistory({ kind, language, title, orderId, locations = [], refresh, defaultOpen = false, presentation = "default", onForceCompleteRoll, busy = false }: Props) {
  const en = language === "en", label = (ar: string, english: string) => en ? english : ar;
  const [open, setOpen] = useState(defaultOpen);
  const [draft, setDraft] = useState({ search: "", status: "", from: "", to: "", location: "" });
  const [filter, setFilter] = useState<ProductionHistoryFilter>({});
  const [cursors, setCursors] = useState<(number | undefined)[]>([undefined]);
  const before = cursors[cursors.length - 1];
  const [page, setPage] = useState<{ records: Record[]; next: number | null } | null>(null);
  const [loading, setLoading] = useState(false), [error, setError] = useState(""), [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true); setError(""); setPage(null);
    productionApi.history(kind, { ...filter, before, order_id: orderId, limit: 50 })
      .then(value => { if (alive) setPage(value); })
      .catch(cause => { if (alive) setError(cause instanceof Error ? cause.message : label("تعذر تحميل التاريخ", "History could not be loaded.")); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [open, kind, filter, before, orderId, retry, refresh, language]);
  const search = (event: FormEvent) => {
    event.preventDefault();
    setCursors([undefined]);
    setFilter({ search: draft.search.trim() || undefined, status: draft.status || undefined,
      from: draft.from || undefined, to: draft.to || undefined, location_id: draft.location ? Number(draft.location) : undefined });
  };
  const statuses = kind === "rolls" ? ["film", "printing", "done"] : ["pending", "active", "in_production", "completed", "cancelled", "archived"];
  const statusName = (status: string) => en ? status.replaceAll("_", " ") : ({
    film: "فيلم", printing: "طباعة", done: "جاهز", pending: "انتظار", in_production: "قيد الإنتاج",
    active: "قيد التنفيذ", completed: "مكتمل", cancelled: "ملغي", archived: "مؤرشف",
  }[status] ?? status);
  const n = (value: unknown, digits = 2) => new Intl.NumberFormat(en ? "en-US" : "ar-SA-u-nu-latn", { maximumFractionDigits: digits }).format(Number(value ?? 0));
  const receiptTotal = (items: ProductionHistoryRecords["receipts"]["items"]) => {
    const cents = items.reduce((sum, item) => sum + kgHundredths(String(item.quantity_kg)), 0n);
    return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
  };
  const local = (ar?: string | null, english?: string | null) => (en ? (english && !/[\u0600-\u06ff]/.test(english) ? english : "") : ar || english) || "—";
  const receiptItemName = (item: ProductionHistoryRecords["receipts"]["items"][number], kind: "customer" | "product") => {
    const enriched = item as typeof item & {
      customer_name?: string | null; customer_name_ar?: string | null;
      product_name?: string | null; product_name_ar?: string | null;
    };
    return kind === "customer"
      ? local(enriched.customer_name_ar, enriched.customer_name)
      : local(enriched.product_name_ar, enriched.product_name);
  };
  const receiptReceiver = (receipt: ProductionHistoryRecords["receipts"]) => {
    const enriched = receipt as typeof receipt & { receiver_name?: string | null; receiver_name_ar?: string | null };
    const name = en ? (enriched.receiver_name && !/[\u0600-\u06ff]/.test(enriched.receiver_name) ? enriched.receiver_name : "") : enriched.receiver_name_ar?.trim() || enriched.receiver_name?.trim() || "";
    return name || (receipt.created_by === null ? "—" : `#${receipt.created_by}`);
  };
  const date = (value?: string | null) => value ? new Date(value).toLocaleString(en ? "en-GB" : "ar-SA-u-ca-gregory-nu-latn", { timeZone: "Asia/Riyadh" }) : "—";
  const render = (record: Record) => {
    if (kind === "orders") {
      const order = record as ProductionHistoryRecords["orders"];
      return <article className="prod-record" key={order.id}>
        <strong className="prod-number">{order.production_order_number} · {order.order_number}</strong>
        <p>{local(order.product?.customer_name_ar, order.product?.customer_name)} · {local(order.product?.name_ar, order.product?.name)} · {statusName(order.status)}</p>
        <p>{label("وقت بدء التنفيذ", "Execution started")}: {date(order.started_at)}</p>
        {order.started_at ? <div className="prod-detail-pairs">
          {[[label("المخطط", "Planned"), order.final_quantity_kg], [label("المنتج", "Produced"), order.produced_kg],
            [label("الجاهز", "Ready"), order.ready_kg], [label("المستلم", "Received"), order.received_kg],
            [label("المتبقي للاستلام", "Remaining to receive"), order.remaining_kg], [label("الهدر", "Waste"), order.waste_kg]]
            .map(([title, value]) => <div key={title}><span>{title}</span><strong>{n(value)} kg</strong></div>)}
        </div> : <p className="prod-muted">{label("أمر قديم بلا تنفيذ مسجل؛ لا تُستنتج كمياته الفعلية من الكمية المخططة.", "Historical order without recorded execution; actual quantities are not inferred from the plan.")}</p>}
        <FilmDurationSummary durations={order.film_durations} language={language} />
        <ProductionHistory kind="rolls" title={`${label("كل الرولات", "All rolls")} · ${n(order.roll_count)}`} orderId={order.id} language={language} refresh={refresh}/>
      </article>;
    }
    if (kind === "rolls") {
      const roll = record as ProductionHistoryRecords["rolls"];
      return <div className="prod-record" key={roll.id}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <Link className="prod-number" href={`/production/rolls/${roll.id}`}>{roll.roll_number}</Link>
          {onForceCompleteRoll && roll.stage !== "done" && (
            <button
              type="button"
              className="prod-btn secondary"
              style={{ padding: "4px 10px", fontSize: "0.78rem" }}
              disabled={busy}
              onClick={() => onForceCompleteRoll(roll)}
              title={label("إقفال الرول قسرياً وجعله مكتملاً", "Force-complete this roll")}
            >
              {label("إقفال قسري", "Force close")}
            </button>
          )}
        </div>
        <p>{roll.production_order_number} · {local(roll.product.name_ar, roll.product.name)} · {statusName(roll.stage)}</p>
        <p>{n(roll.weight_kg)} kg · {date(roll.created_at)}</p></div>;
    }
    if (kind === "receipts") {
      const receipt = record as ProductionHistoryRecords["receipts"];
      if (presentation === "cards") return <article className="warehouse-receipt-history-card" key={receipt.id}>
        <header><div><strong>{receipt.voucher_number}</strong><time dateTime={receipt.created_at}>{date(receipt.created_at)}</time></div><bdi>{receiptTotal(receipt.items)} kg</bdi></header>
        <button type="button" className="prod-btn secondary" data-print-receipt={receipt.id} onClick={()=>printReceipt(receipt,language)}>{label("طباعة A4", "Print A4")}</button>
        <p className="warehouse-receipt-history-receiver">{label("المستلم", "Receiver")}: {receiptReceiver(receipt)}</p>
        {receipt.notes && <p>{receipt.notes}</p>}
        <div className="warehouse-receipt-items">{receipt.items.map((item, index) => <div className="warehouse-receipt-history-line" key={item.id}>
          <span>{String(item.line_number ?? index + 1).padStart(2, "0")}</span>
          <div><strong><bdi className="mono">{item.production_order_number ?? `#${item.production_order_id}`}</bdi></strong>
            <small data-receipt-history-customer>{label("العميل", "Customer")}: {receiptItemName(item, "customer")}</small>
            <small data-receipt-history-item>{label("الصنف", "Item")}: {receiptItemName(item, "product")}</small>
            <small>{item.item_id ?? "—"} · {local(item.location_name_ar, item.location_name)}</small>
          </div><bdi>{String(item.quantity_kg)} kg</bdi>
        </div>)}</div>
      </article>;
      return <details className="prod-voucher" key={receipt.id}><summary><strong className="prod-number">{receipt.voucher_number}</strong> · {date(receipt.created_at)} · {n(receipt.items.length)} {label("بنود", "lines")}</summary>
        <button type="button" className="prod-btn secondary" data-print-receipt={receipt.id} onClick={()=>printReceipt(receipt,language)}>{label("طباعة A4", "Print A4")}</button>
        <p>{label("المستلم", "Receiver")}: {receiptReceiver(receipt)}</p>
        {receipt.notes && <p>{receipt.notes}</p>}
         {receipt.items.map((item, index) => <div className="prod-measure" key={item.id}>
           <span>{String(item.line_number ?? index + 1).padStart(2, "0")} · {item.production_order_number} · {label("العميل", "Customer")}: {receiptItemName(item, "customer")} · {label("الصنف", "Item")}: {receiptItemName(item, "product")} · {item.item_id ?? "—"} · {local(item.location_name_ar, item.location_name)}</span>
           <strong>{String(item.quantity_kg)} kg</strong>
        </div>)}</details>;
    }
    if (kind === "inventory") {
      const balance = record as ProductionHistoryRecords["inventory"];
      if (presentation === "cards") return <article className="warehouse-inventory-card" key={balance.id}>
        <header><div><strong className="warehouse-order-number">{balance.production_order_number}</strong><small>{local(balance.location_name_ar, balance.location_name)}</small></div><bdi>{formatNumber(balance.quantity_kg)} kg</bdi></header>
        <div className="warehouse-order-product"><strong>{local(balance.product.name_ar, balance.product.name)}</strong><span>{local(balance.product.customer_name_ar, balance.product.customer_name)}</span></div>
      </article>;
      return <div className="prod-record" key={balance.id}><strong>{local(balance.product.name_ar, balance.product.name)}</strong>
        <p>{local(balance.product.customer_name_ar, balance.product.customer_name)} · {balance.production_order_number} · {balance.batch_number ?? "—"}</p>
        <p>{local(balance.location_name_ar, balance.location_name)} · {formatNumber(balance.quantity_kg)} kg · {statusName(balance.production_order_status ?? "")}</p>
      </div>;
    }
    const movement = record as ProductionHistoryRecords["movements"];
    const location = locations.find(value => value.id === movement.location_id);
    return <div className="prod-record" key={movement.id}><strong>{movement.voucher_number} · {movement.production_order_number}</strong>
      <p>#{movement.receipt_item_id} · {local(location?.name_ar, location?.name)} · {n(movement.quantity_kg)} kg · {date(movement.created_at)}</p></div>;
  };
  return <details className={`prod-card prod-history${presentation === "cards" ? " warehouse-paged-cards" : ""}`} open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="prod-card-head"><h3>{title}</h3></summary>
    {open && <div className="prod-card-body">
      <form className="prod-form-grid" onSubmit={search}>
        <label className="prod-field">{label("بحث برقم الأمر أو المنتج أو العميل أو السند", "Search order, product, customer or voucher")}<input value={draft.search} maxLength={120} onChange={event => setDraft(value => ({ ...value, search: event.target.value }))}/></label>
        {["orders", "rolls"].includes(kind) && <label className="prod-field">{label("الحالة", "Status")}<select value={draft.status} onChange={event => setDraft(value => ({ ...value, status: event.target.value }))}><option value="">{label("كل الحالات", "All statuses")}</option>{statuses.map(status => <option key={status} value={status}>{statusName(status)}</option>)}</select></label>}
        <label className="prod-field">{label(kind === "orders" || kind === "inventory" ? "بدء التنفيذ من" : "من تاريخ", kind === "orders" || kind === "inventory" ? "Execution started from" : "From date")}<input type="date" value={draft.from} onChange={event => setDraft(value => ({ ...value, from: event.target.value }))}/></label>
        <label className="prod-field">{label("إلى تاريخ", "To date")}<input type="date" min={draft.from || undefined} value={draft.to} onChange={event => setDraft(value => ({ ...value, to: event.target.value }))}/></label>
        {locations.length > 0 && <label className="prod-field">{label("الموقع", "Location")}<select value={draft.location} onChange={event => setDraft(value => ({ ...value, location: event.target.value }))}><option value="">{label("كل المواقع", "All locations")}</option>{locations.map(location => <option key={location.id} value={location.id}>{local(location.name_ar, location.name)}</option>)}</select></label>}
        <button className="prod-btn" type="submit">{label("بحث", "Search")}</button>
      </form>
      {loading && <p role="status">{label("جارٍ التحميل…", "Loading…")}</p>}
      {error && <div className="prod-error" role="alert">{error}<button className="prod-btn secondary" onClick={() => setRetry(value => value + 1)}>{label("إعادة المحاولة", "Retry")}</button></div>}
      {page && <><div className={`prod-list${presentation === "cards" ? kind === "inventory" ? " warehouse-inventory-grid" : kind === "receipts" ? " warehouse-receipt-ledger" : "" : ""}`} style={{ marginTop: 14 }}>{page.records.map(render)}{!page.records.length && <p>{label("لا توجد نتائج", "No results")}</p>}</div>
        <div className="prod-inline" style={{ marginTop: 14 }}>
          <button className="prod-btn secondary" disabled={cursors.length === 1} onClick={() => setCursors(value => value.slice(0, -1))}>{label("السابق", "Previous")}</button>
          <span>{label("صفحة", "Page")} {n(cursors.length)}</span>
          <button className="prod-btn secondary" disabled={page.next === null} onClick={() => { if (page.next !== null) setCursors(value => [...value, page.next!]); }}>{label("التالي", "Next")}</button>
        </div></>}
    </div>}
  </details>;
}