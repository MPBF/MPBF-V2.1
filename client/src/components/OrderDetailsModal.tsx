import i18n, { localizedName, translate } from "../i18n";
import { AlertCircle, CalendarDays, Factory, FileText, Printer, RefreshCw, X } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import type { OrderDetailProduct, ProductionOrderQuantities } from "../../../shared/order-details";
import { displayValue, fetchOrderDetails, formatOrderDate, numberText, orderStatusLabel, personName, productionStatusLabel, type OrderDetailsError } from "../lib/order-details";
import "./OrderDetailsModal.css";
import OrderProductionReleaseButton from "./OrderProductionReleaseButton";
import MasterBatchSwatch from "./MasterBatchSwatch";

type Props = { id: number; onClose: () => void; onPrint: () => void; canRelease?: boolean; onOrderChanged?: () => void };
type LoadState = { status: "loading" } | { status: "error"; message: string; notFound: boolean } | { status: "ready"; data: Awaited<ReturnType<typeof fetchOrderDetails>> };

const ZERO_QUANTITIES: ProductionOrderQuantities = {
  film_kg: "0.00",
  printed_kg: "0.00",
  cut_kg: "0.00",
  warehouse_kg: "0.00",
  delivered_kg: "0.00",
};

function formatProductItem(product: OrderDetailProduct | null): string {
  if (!product) return "—";
  const name = i18n.language === "en"
    ? product.item?.name || product.item?.name_ar || product.category?.name || product.category?.name_ar
    : product.item?.name_ar || product.item?.name || product.category?.name_ar || product.category?.name;
  return name || "—";
}

function formatProductSize(product: OrderDetailProduct | null): string {
  if (!product) return "—";
  if (product.size_caption && product.size_caption.trim()) return product.size_caption.trim();
  const width = product.width != null && String(product.width).trim() !== "" ? String(product.width).trim() : "";
  const left = product.left_facing != null && String(product.left_facing).trim() !== "" ? String(product.left_facing).trim() : "";
  const right = product.right_facing != null && String(product.right_facing).trim() !== "" ? String(product.right_facing).trim() : "";
  if (width) return left || right ? `${width}+${left || "0"}+${right || "0"}` : width;
  return "—";
}

function formatProductThickness(product: OrderDetailProduct | null): string {
  if (!product || product.thickness == null || String(product.thickness).trim() === "") return "—";
  const formatted = numberText(product.thickness);
  return formatted === "—" ? "—" : `${formatted} µm`;
}

function sumQuantity(values: Array<string | number | null | undefined>): string {
  let total = 0;
  for (const value of values) {
    const numeric = Number(value ?? 0);
    if (Number.isFinite(numeric)) total += numeric;
  }
  return total.toFixed(2);
}

export default function OrderDetailsModal({ id, onClose, onPrint, canRelease = false, onOrderChanged }: Props) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const dialogRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const requestId = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);

  const load = () => {
    controllerRef.current?.abort();
    const thisRequest = ++requestId.current;
    const controller = new AbortController();
    controllerRef.current = controller;
    setState({ status: "loading" });
    fetchOrderDetails(id, controller.signal).then((data) => {
      if (requestId.current === thisRequest) setState({ status: "ready", data });
    }).catch((error: unknown) => {
      if (controller.signal.aborted || requestId.current !== thisRequest) return;
      const typed = error as Partial<OrderDetailsError>;
      setState({ status: "error", message: error instanceof Error ? error.message : translate("تعذر تحميل تفاصيل الطلب."), notFound: typed.status === 404 });
    });
  };

  useEffect(() => {
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    load();
    const timer = window.setTimeout(() => dialogRef.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus(), 20);
    return () => {
      controllerRef.current?.abort();
      requestId.current += 1;
      window.clearTimeout(timer);
      returnFocusRef.current?.focus();
    };
    // Fetch is tied to the mounted order record.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== "Tab" || !dialogRef.current) return;
    const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>('button:not(:disabled), [href], [tabindex="0"]')]
      .filter((element) => element.offsetParent !== null);
    if (!focusable.length) {
      event.preventDefault();
      dialogRef.current.focus();
      return;
    }
    if (event.shiftKey && (document.activeElement === focusable[0] || !dialogRef.current.contains(document.activeElement))) {
      event.preventDefault();
      focusable[focusable.length - 1].focus();
    } else if (!event.shiftKey && (document.activeElement === focusable[focusable.length - 1] || !dialogRef.current.contains(document.activeElement))) {
      event.preventDefault();
      focusable[0].focus();
    }
  };

  const data = state.status === "ready" ? state.data : null;
  const order = data?.order;
  const kgUnit = translate("كجم");

  const stageTotals = data && data.production_orders.length > 1 ? {
    requested_kg: data.totals.requested_kg,
    film_kg: sumQuantity(data.production_orders.map((po) => po.quantities?.film_kg)),
    printed_kg: sumQuantity(data.production_orders.map((po) => po.quantities?.printed_kg)),
    cut_kg: sumQuantity(data.production_orders.map((po) => po.quantities?.cut_kg)),
    warehouse_kg: sumQuantity(data.production_orders.map((po) => po.quantities?.warehouse_kg)),
    delivered_kg: sumQuantity(data.production_orders.map((po) => po.quantities?.delivered_kg)),
  } : null;

  return <div className="odm-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <section className="odm-dialog" ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="odm-title" tabIndex={-1} onKeyDown={onKeyDown}>
      <header className="odm-header">
        <div className="odm-heading-mark"><FileText size={20} aria-hidden="true" /></div>
        <div className="odm-title-wrap">
          <h2 id="odm-title">{order?.order_number ? translate("طلب رقم {{number}}", { number: order.order_number }) : translate("تفاصيل الطلب")}</h2>
        </div>
        <div className="odm-head-actions">
          {order && <OrderProductionReleaseButton id={id} status={order.status} enabled={canRelease} onReleased={() => { load(); onOrderChanged?.(); }} />}
          <button
            className="odm-print-button"
            type="button"
            onClick={onPrint}
            disabled={!data}
            title={translate("معاينة الطباعة")}
            aria-label={translate("فتح معاينة الطباعة في تبويب جديد")}
          >
            <Printer size={17} /> <span>{translate("طباعة")}</span>
          </button>
          <button
            className="odm-icon-button"
            type="button"
            onClick={onClose}
            title={translate("إغلاق")}
            aria-label={translate("إغلاق التفاصيل")}
          >
            <X size={19} />
          </button>
        </div>
      </header>

      <main className="odm-content" aria-live="polite">
        {state.status === "loading" && <div className="odm-loading" role="status">
          <div className="odm-skeleton odm-skeleton-summary" />
          <div className="odm-skeleton-grid">{Array.from({ length: 3 }, (_, index) => <div className="odm-skeleton" key={index} />)}</div>
          <div className="odm-skeleton odm-skeleton-large" />
          <span>{translate("جارٍ جلب بيانات الطلب…")}</span>
        </div>}

        {state.status === "error" && <div className="odm-error-state" role="alert">
          <div className="odm-error-icon"><AlertCircle size={23} /></div>
          <h3>{state.notFound ? translate("الطلب غير موجود") : translate("تعذر تحميل التفاصيل")}</h3>
          <p>{state.message}</p>
          {!state.notFound && <button className="odm-retry" type="button" onClick={load}><RefreshCw size={15} />{" "}{translate("إعادة المحاولة")}</button>}
        </div>}

        {data && order && <>
          <section className="odm-summary-strip" aria-label={translate("ملخص الطلب")}>
            <div className="odm-summary-item">
              <span>{translate("العميل")}</span>
              <strong>{localizedName(data.customer?.name_ar, data.customer?.name)}</strong>
            </div>
            <div className="odm-summary-item">
              <span>{translate("الحالة")}</span>
              <strong className="odm-status">{orderStatusLabel(order.status)}</strong>
            </div>
            <div className="odm-summary-item">
              <span>{translate("تاريخ الطلب")}</span>
              <strong><CalendarDays size={14} aria-hidden="true" /> {formatOrderDate(order.created_at)}</strong>
            </div>
            <div className="odm-summary-item">
              <span>{translate("موعد التسليم")}</span>
              <strong><CalendarDays size={14} aria-hidden="true" /> {formatOrderDate(order.delivery_date)}</strong>
            </div>
          </section>

          <section className="odm-section">
            <div className="odm-section-head">
              <div>
                <span className="odm-section-icon"><Factory size={16} aria-hidden="true" /></span>
                <div>
                  <h3>{translate("العميل والمسؤولون")}</h3>
                  <p>{translate("بيانات العميل ومن أنشأ الطلب ويتابعه")}</p>
                </div>
              </div>
            </div>
            <div className="odm-people-grid">
              <article className="odm-person-card">
                <span>{translate("العميل")}</span>
                <strong>{localizedName(data.customer?.name_ar, data.customer?.name)}</strong>
                <small>{localizedName(data.customer?.name, data.customer?.name_ar)}</small>
              </article>
              <article className="odm-person-card">
                <span>{translate("منشئ الطلب")}</span>
                <strong>{personName(data.creator)}</strong>
                <small>{data.creator?.username || (data.creator?.id != null ? `#${data.creator.id}` : "—")}</small>
              </article>
              <article className="odm-person-card">
                <span>{translate("مندوب المبيعات")}</span>
                <strong>{personName(data.sales_representative)}</strong>
                <small>{data.sales_representative?.username || (data.sales_representative?.id != null ? `#${data.sales_representative.id}` : "—")}</small>
              </article>
            </div>
            {order.notes && order.notes.trim() && (
              <div className="odm-order-note">
                <span>{translate("ملاحظات الطلب")}:</span>{" "}
                <strong>{order.notes.trim()}</strong>
              </div>
            )}
          </section>

          <section className="odm-section odm-production-section">
            <div className="odm-section-head odm-production-heading">
              <div>
                <span className="odm-section-icon"><Factory size={16} aria-hidden="true" /></span>
                <div>
                  <h3>{translate("أوامر الإنتاج")}</h3>
                </div>
              </div>
              <span className="odm-count">{data.production_orders.length}{" "}{translate("أوامر")}</span>
            </div>

            {data.production_orders.length === 0 ? (
              <div className="odm-empty-production">{translate("لا توجد أوامر إنتاج مرتبطة بهذا الطلب.")}</div>
            ) : (
              <div className="odm-production-list">
                {data.production_orders.map((production, index) => {
                  const product = production.product;
                  const q = production.quantities ?? ZERO_QUANTITIES;
                  const colorName = product?.color ? localizedName(product.color.name_ar, product.color.name, "") : "";
                  const rawMaterial = product?.raw_material?.trim() || "";
                  const colorMaterialText = [colorName, rawMaterial].filter(Boolean).join(" · ") || "—";

                  return (
                    <article className="odm-production-card" key={`${production.id}-${index}`}>
                      <header className="odm-po-head">
                        <span className="odm-production-index">{String(index + 1).padStart(2, "0")}</span>
                        <strong className="odm-po-number" dir="ltr">{displayValue(production.production_order_number)}</strong>
                        <span className="odm-po-status">{productionStatusLabel(production.status)}</span>
                      </header>

                      <dl className="odm-po-specs">
                        <div className="odm-po-spec">
                          <dt>{translate("الصنف")}</dt>
                          <dd>{formatProductItem(product)}</dd>
                        </div>
                        <div className="odm-po-spec">
                          <dt>{translate("المقاس")}</dt>
                          <dd dir="ltr">{formatProductSize(product)}</dd>
                        </div>
                        <div className="odm-po-spec">
                          <dt>{translate("السماكة")}</dt>
                          <dd dir="ltr">{formatProductThickness(product)}</dd>
                        </div>
                        <div className="odm-po-spec">
                          <dt>{translate("اللون والمادة")}</dt>
                          <dd className="odm-po-color-material">
                            {product?.color && (
                              <MasterBatchSwatch
                                color={product.color}
                                size={18}
                                className="odm-color-chip"
                                label={colorName || translate("غير محدد")}
                              />
                            )}
                            <span>{colorMaterialText}</span>
                          </dd>
                        </div>
                      </dl>

                      <dl className="odm-po-quantities" aria-label={translate("الكميات")}>
                        <div className="odm-po-qty is-requested">
                          <dt>{translate("الكمية المطلوبة")}</dt>
                          <dd dir="ltr"><strong>{numberText(production.quantity_kg)}</strong> <small>{kgUnit}</small></dd>
                        </div>
                        <div className="odm-po-qty">
                          <dt>{translate("الفيلم")}</dt>
                          <dd dir="ltr"><strong>{numberText(q.film_kg)}</strong> <small>{kgUnit}</small></dd>
                        </div>
                        <div className="odm-po-qty">
                          <dt>{translate("المطبوع")}</dt>
                          <dd dir="ltr"><strong>{numberText(q.printed_kg)}</strong> <small>{kgUnit}</small></dd>
                        </div>
                        <div className="odm-po-qty">
                          <dt>{translate("المقطع")}</dt>
                          <dd dir="ltr"><strong>{numberText(q.cut_kg)}</strong> <small>{kgUnit}</small></dd>
                        </div>
                        <div className="odm-po-qty">
                          <dt>{translate("المخزن")}</dt>
                          <dd dir="ltr"><strong>{numberText(q.warehouse_kg)}</strong> <small>{kgUnit}</small></dd>
                        </div>
                        <div className="odm-po-qty">
                          <dt>{translate("المسلم")}</dt>
                          <dd dir="ltr"><strong>{numberText(q.delivered_kg)}</strong> <small>{kgUnit}</small></dd>
                        </div>
                      </dl>
                    </article>
                  );
                })}

                {stageTotals && (
                  <div className="odm-po-totals" aria-label={translate("إجمالي الكميات")}>
                    <span className="odm-po-totals-label">{translate("الإجمالي")}</span>
                    <dl className="odm-po-quantities">
                      <div className="odm-po-qty is-requested">
                        <dt>{translate("الكمية المطلوبة")}</dt>
                        <dd dir="ltr"><strong>{numberText(stageTotals.requested_kg)}</strong> <small>{kgUnit}</small></dd>
                      </div>
                      <div className="odm-po-qty">
                        <dt>{translate("الفيلم")}</dt>
                        <dd dir="ltr"><strong>{numberText(stageTotals.film_kg)}</strong> <small>{kgUnit}</small></dd>
                      </div>
                      <div className="odm-po-qty">
                        <dt>{translate("المطبوع")}</dt>
                        <dd dir="ltr"><strong>{numberText(stageTotals.printed_kg)}</strong> <small>{kgUnit}</small></dd>
                      </div>
                      <div className="odm-po-qty">
                        <dt>{translate("المقطع")}</dt>
                        <dd dir="ltr"><strong>{numberText(stageTotals.cut_kg)}</strong> <small>{kgUnit}</small></dd>
                      </div>
                      <div className="odm-po-qty">
                        <dt>{translate("المخزن")}</dt>
                        <dd dir="ltr"><strong>{numberText(stageTotals.warehouse_kg)}</strong> <small>{kgUnit}</small></dd>
                      </div>
                      <div className="odm-po-qty">
                        <dt>{translate("المسلم")}</dt>
                        <dd dir="ltr"><strong>{numberText(stageTotals.delivered_kg)}</strong> <small>{kgUnit}</small></dd>
                      </div>
                    </dl>
                  </div>
                )}
              </div>
            )}
          </section>
        </>}
      </main>

      <footer className="odm-footer">
        <span>{translate(canRelease ? "تفاصيل الطلب" : "عرض للقراءة فقط")}</span>
        <button type="button" className="odm-close-footer" onClick={onClose}>{translate("إغلاق")}</button>
      </footer>
    </section>
  </div>;
}
