import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Activity, CheckCircle2, ChevronRight, Factory, FilterX, LayoutGrid, ListOrdered, Lock, Plus, Printer, RefreshCw, Search, Settings2, Table2, X } from "lucide-react";
import { Link } from "wouter";
import FilmOperatorOrders from "./FilmOperatorOrders";
import RollOperatorOrders from "./RollOperatorOrders";
import RollLabelControls from "./RollLabelControls";
import FinishedInventory from "../warehouse/FinishedInventory";
import { PlanningQueuesTab } from "./PlanningQueuesTab";
import { printPlanningTable } from "../../lib/planning-print";
import "./roll-labels.css";
import {
  canStartFilmProductionOrder, eligibleForCutting, hasProductionPermission, machineStage,
  type FilmInput, type ProductionMachine, type ProductionOrderRecord, type ProductionRollDetail, type ProductionRollRecord,
  type ProductionStage, type ProductionState, type ProductionUser, type ProductionReceipt, type ReceiptInput,
} from "../../../../shared/production";
import { confirmedProductionRejection, productionApi } from "../../lib/production-api";
import { availableProductionViews, canOpenProductionView } from "../../lib/production-navigation";
import { availablePlanningViews, canOpenPlanningView } from "../../lib/planning-navigation";
import { PlanningHeader, PlanningNavigation } from "./PlanningChrome";
import { availableWarehouseViews, canOpenWarehouseView, initialWarehousePath } from "../../lib/warehouse-navigation";
import { productionActorName } from "../../lib/production-actors";
import { formatWholeNumber } from "../../lib/format-number";
import "./production.css";
import "./planning.css";
import "../warehouse/warehouse-cards.css";
import { ProductionHistory } from "./ProductionHistory";
import { FilmDurationSummary } from "./FilmDurationSummary";
import { ReceiptVoucherModal, type ReceiptDraft } from "../warehouse/ReceiptVoucherModal";
import { normalizeReceiptQuantity } from "../../../../shared/receipt-draft";
import { printReceipt } from "../../lib/receipt-print";

export type ProductionView = "management" | "planning" | "film" | "printing" | "cutting" | "hall" | "warehouse" | "roll";
export type ProductionPageProps = { user: ProductionUser; view: ProductionView; rollId?: string; moduleContext?: "production" | "warehouse" | "planning" };

const executableOrder = (status: string) => status === "for_production" || status === "in_production";
const unstartableProductionStatuses = new Set(["completed", "archived", "cancelled"]);
const activeMachine = (machine: ProductionMachine) => String(machine.status).toLowerCase() === "active";
const latinDigits = (value: string) => value.replace(/[٠-٩]/g, digit => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit))).replace(/[۰-۹]/g, digit => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit))).replace(/٫/g, ".").replace(/٬/g, ",");
const number = (value: string | number | null | undefined, language: string, digits = 2) => {
  if (value === null || value === undefined || value === "") return "—";
  const n = Number(latinDigits(String(value)));
  return Number.isFinite(n) ? new Intl.NumberFormat(language === "ar" ? "ar-SA-u-nu-latn" : "en-GB", { maximumFractionDigits: digits }).format(n) : "—";
};
const date = (value: string | null | undefined, language: string, time = false) => value ? new Intl.DateTimeFormat(language === "ar" ? "ar-SA-u-ca-gregory-nu-latn" : "en-GB", { dateStyle: "medium", ...(time ? { timeStyle: "short" as const } : {}), timeZone: "Asia/Riyadh" }).format(new Date(value)) : "—";
const idempotencyKey = () => {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  if (typeof crypto === "undefined" || typeof crypto.getRandomValues !== "function") throw new Error("secureUnavailable");
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(value => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
};

const messages: Record<string, [string, string]> = {
  monitoring: ["مراقبة الإنتاج", "Production monitoring"],
  planning: ["التخطيط والمراقبة", "Planning and monitoring"],
  planningTab: ["التخطيط", "Planning"],
  mixing: ["خلط مواد الخام", "Raw material mixing"],
  raw: ["صالة الخام", "Raw materials hall"],
  deliveries: ["تسليم العملاء", "Customer deliveries"],
  title: ["تشغيل الإنتاج", "Production operations"], intro: ["كل رول يسير في مساره؛ والدفعات تصل للمخزون عند استلامها.", "Each roll moves on its own; batches enter stock when received."],
  management: ["إدارة الإنتاج", "Production management"], film: ["تشغيل الفيلم", "Film operations"], printing: ["تشغيل الطباعة", "Printing operations"], cutting: ["تشغيل القص", "Cutting operations"], hall: ["صالة الإنتاج", "Production hall"], warehouse: ["المنتجات التامة", "Finished products"], roll: ["سجل الرول", "Roll record"],
  reload: ["تحديث البيانات", "Refresh data"], retry: ["إعادة المحاولة", "Retry"], failedLoad: ["تعذر تحميل بيانات الإنتاج.", "Production data could not be loaded."], loading: ["جارٍ تحميل بيانات الإنتاج", "Loading production data"], noRows: ["لا توجد سجلات لعرضها الآن", "There are no records to show right now"], unrecorded: ["غير مسجل", "Unrecorded"], ready: ["جاهز", "Ready"], running: ["قيد التشغيل", "In progress"], started: ["بدأ الإنتاج", "Production started"], start: ["بدء الإنتاج", "Start production"], noEligible: ["لا توجد أوامر مؤهلة لهذه المرحلة.", "No orders are eligible for this stage."],
  order: ["أمر الإنتاج", "Production order"], customerOrder: ["طلب العميل", "Customer order"], customerStatus: ["حالة طلب العميل", "Customer order status"], productionStatus: ["حالة أمر الإنتاج", "Production-order status"], stage: ["مرحلة الأمر", "Order stage"], rollStage: ["مرحلة الرول", "Roll stage"], product: ["المنتج", "Product"], planned: ["المخطط النهائي", "Final planned"], produced: ["المنتج فعلياً", "Produced actual"], readyKg: ["الجاهز", "Ready"], received: ["المستلم", "Received"], waste: ["الهدر", "Waste"], remaining: ["المتبقي للاستلام", "Receivable"], rolls: ["الرولات", "Rolls"], created: ["تم الحفظ بنجاح.", "Saved successfully."], saving: ["جارٍ الحفظ…", "Saving…"], readonly: ["عرض فقط — لا تتوفر صلاحية التشغيل.", "Read only — operation permission is not granted."],
  incomplete: ["غير مكتمل", "Incomplete"], receiptComplete: ["مكتمل", "Complete"], readyOrders: ["الأوامر الجاهزة للاستلام", "Orders ready for receipt"], orderReadyState: ["حالة الاستلام", "Receipt status"],
  startedAt: ["بدأ في", "Started"], closedAt: ["إغلاق الفيلم", "Film closure"], filmClosed: ["الفيلم مغلق", "Film closed"], historical: ["أمر تاريخي بلا سجلات تنفيذ؛ لا تُعرض أوزان فعلية.", "Historical order without execution records; actual weights are not reported."], filmReadyExplanation: ["الخطة معتمدة وجاهزة. يبدأ التنفيذ عند اختيار «بدء الإنتاج».", "The plan is released and ready. Execution begins when an operator selects Start production."],
  productionIncomplete: ["الإنتاج غير مكتمل", "Production incomplete"], productionComplete: ["الإنتاج مكتمل", "Production complete"],
  addRoll: ["تسجيل رول", "Register roll"], weight: ["وزن الفيلم (كجم)", "Film weight (kg)"], machine: ["ماكينة التشغيل", "Operating machine"], chooseMachine: ["اختر ماكينة", "Choose machine"], changeMachine: ["تغيير الماكينة", "Change machine"], lastRoll: ["آخر رول — إغلاق الفيلم", "This is the final roll — close film"], inline: ["طباعة إنلاين", "Inline printing"], noMachine: ["لا توجد ماكينة نشطة مناسبة.", "No active compatible machine is available."], machineSaved: ["تم حفظ اختيار الماكينة لهذا المشغل.", "Machine choice saved for this operator."],
  printRoll: ["تسجيل الطباعة", "Record printing"], cutRoll: ["إكمال القص", "Complete cutting"], netWeight: ["الوزن الصافي بعد القص (كجم)", "Net weight after cutting (kg)"], completed: ["مكتمل", "Complete"], queue: ["توزيع الطابور", "Queue assignment"], stageSelect: ["المرحلة", "Stage"], position: ["الترتيب", "Position"], assign: ["إضافة للطابور", "Add to queue"], queueList: ["طوابير الماكينات", "Machine queues"], remove: ["إزالة", "Remove"], up: ["أعلى", "Move up"], down: ["أسفل", "Move down"], noQueue: ["لا توجد أوامر موزعة على الطوابير.", "No orders are assigned to queues."],
  eligibleWeight: ["الوزن الجاهز غير المستلم", "Ready, not yet received"], receiveBatch: ["استلام دفعة", "Receive batch"], storage: ["موقع التخزين", "Storage location"], quantity: ["كمية الاستلام (كجم)", "Receipt quantity (kg)"], notes: ["ملاحظات السند", "Voucher notes"], packaging: ["بيانات التعبئة اختيارية", "Optional packaging details"], rollGrams: ["وزن الرول (جرام)", "Roll weight (grams)"], rollsUnit: ["رولات في الوحدة", "Rolls per unit"], units: ["عدد الوحدات", "Units"], addLine: ["إضافة أمر للاستلام", "Add order to receipt"], saveReceipt: ["حفظ سند الاستلام", "Save receipt"], location: ["الموقع", "Location"], saveLocation: ["حفظ الموقع", "Save location"], locationName: ["اسم الموقع", "Location name"], locationAr: ["الاسم بالعربية", "Arabic name"], locationEn: ["الاسم بالإنجليزية", "English name"], active: ["نشط", "Active"], inactive: ["غير نشط", "Inactive"], locations: ["مواقع التخزين", "Storage locations"], balances: ["أرصدة المواد التامة", "Finished-goods balances"], movements: ["حركات المخزون", "Inventory movements"], vouchers: ["سندات الاستلام المحفوظة", "Saved receipt vouchers"], noLocations: ["أضف موقع تخزين قبل حفظ سند.", "Add a storage location before saving a voucher."], unknownRoll: ["الرول غير موجود أو لا تملك صلاحية عرضه.", "The roll does not exist or you do not have permission to view it."],
  qr: ["رمز QR خاص داخل النظام", "Private in-system QR code"], createdAt: ["تاريخ التسجيل", "Registered at"], filmMachine: ["ماكينة الفيلم", "Film machine"], printMachine: ["ماكينة الطباعة", "Printing machine"], cutMachine: ["ماكينة القص", "Cutting machine"], net: ["صافي الوزن", "Net weight"], goManagement: ["إدارة الإنتاج", "Production management"], errorGeneric: ["تعذر تنفيذ العملية. أعد المحاولة دون إدخالها مرة أخرى.", "The operation failed. Retry without entering it again."], enterPositive: ["أدخل قيمة موجبة صحيحة.", "Enter a valid positive value."], locationCreated: ["تم حفظ الموقع.", "Location saved."], receiptCreated: ["تم حفظ سند الاستلام.", "Receipt saved."], startConfirm: ["بدء أمر الإنتاج؟", "Start this production order?"], permission: ["لا تتوفر صلاحية لهذا العرض.", "You do not have permission to view this page."], noRolls: ["لا توجد رولات مؤهلة حالياً.", "No rolls are eligible right now."], chooseOrder: ["اختر أمراً", "Choose an order"], historyStatus: ["حالة السند", "Voucher status"], movementDate: ["وقت الحركة", "Movement time"],
  cancel: ["إلغاء", "Cancel"], edit: ["تعديل", "Edit"], waiting: ["انتظار", "Waiting"], on_hold: ["معلّق", "On hold"], for_production: ["جاهز للإنتاج", "Ready for production"], in_production: ["قيد الإنتاج", "In production"], paused: ["متوقف", "Paused"], cancelled: ["ملغي", "Cancelled"], delivered: ["مسلّم", "Delivered"], archived: ["مؤرشف", "Archived"], pending: ["قيد الانتظار", "Pending"], done: ["مكتمل", "Complete"],
  ordersUnit: ["أوامر", "orders"], rollsUnitCount: ["رولات", "rolls"], queueEntries: ["دخول الطابور", "queue entries"], activeLocations: ["مواقع نشطة", "active locations"], balanceUnits: ["أرصدة", "balances"], movementUnits: ["حركات", "movements"], voucherUnits: ["سندات", "vouchers"], secureUnavailable: ["تعذر إنشاء معرّف آمن للعملية. لا تُعد إرسالها يدوياً.", "A secure operation identifier could not be created. Do not resubmit manually."], actorId: ["معرّف المشغل", "Operator ID"], filmActor: ["سجلها", "Registered by"], printActor: ["طبعها", "Printed by"], cutActor: ["قصها", "Cut by"], printDate: ["وقت الطباعة", "Printed at"], cutDate: ["وقت القص", "Cut at"], allRolls: ["كل الرولات المسجلة", "All registered rolls"], noOrderRolls: ["لا توجد رولات مسجلة لهذا الأمر بعد.", "No rolls have been registered for this order yet."],
};
const text = (key: string, language: string) => messages[key]?.[language === "en" ? 1 : 0] ?? key;
const localized = (ar: string | null | undefined, en: string | null | undefined, language: string, fallback = "—") => {
  const a = (ar ?? "").trim(), e = (en ?? "").trim();
  const safeEnglish = /[\u0600-\u06ff]/.test(e) ? "" : e;
  return (language === "en" ? safeEnglish : a || safeEnglish) || fallback;
};
const orderProduct = (order: ProductionOrderRecord, language: string) =>
  localized(order.product?.name_ar, order.product?.name, language, localized(order.product?.customer_name_ar, order.product?.customer_name, language, text("unrecorded", language)));
const customerName = (order: ProductionOrderRecord, language: string) => localized(order.product?.customer_name_ar, order.product?.customer_name, language);
const machineName = (machine: ProductionMachine | undefined, language: string) => machine ? localized(machine.name_ar, machine.name, language, machine.id) : "—";
const pickerMachineName = (machine: ProductionMachine, language: string) => {
  const name = (language === "en" ? machine.name : machine.name_ar || machine.name)?.trim() ?? "";
  return (language === "en" && /[\u0600-\u06ff]/.test(name) ? "" : name) || text("unrecorded", language);
};

function useProductionState(allowed: boolean, view: ProductionView) {
  const [snapshot, setSnapshot] = useState<{ view: ProductionView; state: ProductionState } | null>(null);
  const generation = useRef(0);
  const [loading, setLoading] = useState(allowed);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const request = ++generation.current;
    if (!allowed) { setLoading(false); return; }
    setLoading(true); setError("");
    try {
      const state = await productionApi.state(view === "planning" ? "management" : view);
      if (request === generation.current) setSnapshot({ view, state });
    } catch (cause) { if (request === generation.current) setError(cause instanceof Error ? cause.message : ""); }
    finally { if (request === generation.current) setLoading(false); }
  }, [allowed, view]);
  useEffect(() => { void load(); return () => { generation.current++; }; }, [load]);
  useEffect(() => {
    if (!allowed || (view !== "hall" && view !== "warehouse")) return;
    const refreshIfVisible = () => { if (document.visibilityState === "visible") void load(); };
    const timer = window.setInterval(refreshIfVisible, 15000);
    document.addEventListener("visibilitychange", refreshIfVisible);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", refreshIfVisible); };
  }, [allowed, load, view]);
  return { state: allowed && snapshot?.view === view ? snapshot.state : null, loading, error, reload: load };
}

function Header({ view, language, refreshing, onRefresh, machineSlotRef, children, moduleContext }: { view: ProductionView; language: string; refreshing: boolean; onRefresh: () => void; machineSlotRef: (node: HTMLDivElement | null) => void; children?: ReactNode; moduleContext: "production" | "warehouse" | "planning" }) {
  const isOperatorView = view === "film" || view === "printing" || view === "cutting";
  const heading = moduleContext === "warehouse" ? (language === "en" ? "Warehouse" : "المستودع") : moduleContext === "planning" ? text("planning", language) : text(view, language);
  return <header className={`prod-heading${isOperatorView ? " operator-header" : ""}`}>
    <div className="prod-heading-copy"><div className="prod-eyebrow" lang="en">MPBF / FLOOR CONTROL</div><h2>{heading}</h2><p>{moduleContext === "warehouse" ? (language === "en" ? "Receiving, finished products and movement history." : "الاستلام والمنتجات التامة وحركاتها.") : view === "management" ? text("intro", language) : text("title", language)}</p></div>
    <div className="prod-heading-controls">
      <button className="prod-btn quiet prod-header-refresh" data-production-header-refresh
        aria-label={text("reload", language)} title={text("reload", language)}
        onClick={onRefresh} disabled={refreshing}><RefreshCw /><span className="prod-header-refresh-label">{text("reload", language)}</span></button>
      {children}
      <div className="prod-header-machine-slot" data-production-machine-slot ref={machineSlotRef} />
    </div>
    <div className="prod-mark" lang="en"><i aria-hidden="true" /><span>ROLL<br />TRACE / 01</span></div>
  </header>;
}
function Card({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return <section className="prod-card"><div className="prod-card-head"><h3>{title}</h3>{action}</div><div className="prod-card-body">{children}</div></section>;
}
function ErrorBanner({ message, retry, language }: { message: string; retry?: () => void; language: string }) {
  return <div className="prod-error" role="alert"><span>{message || text("errorGeneric", language)}</span>{retry && <button className="prod-btn quiet" onClick={retry}><RefreshCw />{text("retry", language)}</button>}</div>;
}
function Empty({ title, detail }: { title: string; detail?: string }) {
  return <div className="prod-empty"><strong>{title}</strong>{detail}</div>;
}
function Loading({ language }: { language: string }) {
  return <div className="prod-loading" aria-label={text("loading",language)}><div className="prod-skeleton" /><div className="prod-skeleton" /><div className="prod-skeleton" /></div>;
}
function Metric({ label, value, unit = "kg" }: { label: string; value: string; unit?: string }) {
  return <div className="prod-stat"><span>{label}</span><strong>{value}</strong>{unit !== "kg" && <span>{unit}</span>}</div>;
}

function useWrite(reload: () => Promise<void>, language: string) {
  const [saving, setSaving] = useState(false), [error, setError] = useState(""), [success, setSuccess] = useState(""), [uncertain, setUncertain] = useState(false);
  const [warning, setWarning] = useState("");
  const savedOperation = useRef<{ fingerprint: string; requestId: string; action: (requestId: string) => Promise<unknown>; feedback: string; onSuccess?: () => void } | null>(null);
  const savingRef = useRef(false);
  const run = useCallback(async (operation: NonNullable<typeof savedOperation.current>) => {
    if (savingRef.current) return false;
    savingRef.current = true;
    setSaving(true); setError(""); setSuccess(""); setWarning(""); setUncertain(false);
    try {
      if (!operation.requestId) {
        try { operation.requestId = idempotencyKey(); }
        catch { throw new Error(text("secureUnavailable", language)); }
      }
      const result = await operation.action(operation.requestId);
      const uncovered = (result as {mix_tracking?: {uncovered_kg?: string}} | null)?.mix_tracking?.uncovered_kg;
      if (uncovered && Number(uncovered)>0) {
        setWarning(language==="en"
          ? `Roll saved. ${number(uncovered,language)} kg is not covered by recorded mixes. Production is allowed; review mixing records.`
          : `تم حفظ الرول. ${number(uncovered,language)} كجم غير مغطاة بخلطات مسجلة. الإنتاج مسموح؛ راجع سجل الخلط.`);
      }
      window.dispatchEvent(new Event("production-data-changed"));
      operation.onSuccess?.();
      setSuccess(text(operation.feedback, language));
      await reload();
      savedOperation.current = null;
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : text("errorGeneric", language));
      setUncertain(!confirmedProductionRejection(cause));
      return false;
    } finally { savingRef.current = false; setSaving(false); }
  }, [language, reload]);
  const perform = useCallback(async (payload: unknown, action: (requestId: string) => Promise<unknown>, feedback = "created", onSuccess?: () => void) => {
    const fingerprint = JSON.stringify(payload);
    if (savingRef.current) return false;
    const current = savedOperation.current;
    const operation = current?.fingerprint === fingerprint
      ? { ...current, action, feedback, onSuccess }
      : { fingerprint, requestId: "", action, feedback, onSuccess };
    savedOperation.current = operation;
    return run(operation);
  }, [run]);
  const retry = useCallback(async () => {
    const operation = savedOperation.current;
    if (!operation) return false;
    return run(operation);
  }, [run]);
  const fail = (message: string) => { setError(message); setSuccess(""); setUncertain(false); };
  return { saving, error, success, warning, perform, retry, fail, uncertain };
}

function OrderSummary({ order, language, showFilmDuration = true, compactDuration = false }: { order: ProductionOrderRecord; language: string; showFilmDuration?: boolean; compactDuration?: boolean }) {
  return <>
    <div className="prod-order-main">
    <h3><span className="prod-number">{order.production_order_number}</span></h3>
    <div className="prod-order-meta">{text("customerOrder", language)} <span className="prod-number">{order.order_number}</span> · {customerName(order, language)} · {orderProduct(order, language)}</div>
    <div className="prod-chips" style={{ marginTop: 8 }}>
      <span className="prod-chip" title={`${text("customerStatus",language)}: ${text(order.order_status,language)}`}>{!compactDuration&&`${text("customerStatus", language)}: `}{text(order.order_status,language)}</span>
      <span className="prod-chip warm" title={`${text("productionStatus",language)}: ${text(order.status,language)}`}>{!compactDuration&&`${text("productionStatus", language)}: `}{text(order.status,language)}</span>
      {order.stage && <span className="prod-chip muted" title={`${text("stage",language)}: ${text(order.stage,language)}`}>{!compactDuration&&`${text("stage", language)}: `}{text(order.stage,language)}</span>}
    </div>
    {showFilmDuration && (compactDuration ? <details className="prod-management-duration">
      <summary>{language==="en"?"Film production duration":"مدة إنتاج الفيلم"}</summary>
      <FilmDurationSummary durations={order.film_durations} language={language} />
    </details> : <FilmDurationSummary durations={order.film_durations} language={language} />)}
    </div>
  </>;
}
function OrderActuals({ order, language }: { order: ProductionOrderRecord; language: string }) {
  if (!order.started_at) return <div className="prod-callout" style={{ gridColumn: "1/-1", margin: 0 }}>{text(canStartFilmProductionOrder(order) ? "filmReadyExplanation" : "historical", language)}</div>;
  return <>
    <div className="prod-measure"><span>{text("planned", language)}</span><strong>{number(order.final_quantity_kg, language)} kg</strong></div>
    <div className="prod-measure"><span>{text("produced", language)}</span><strong>{number(order.produced_kg, language)} kg</strong></div>
    <div className="prod-measure"><span>{text("readyKg", language)} / {text("received", language)}</span><strong>{number(order.ready_kg, language)} / {number(order.received_kg, language)} kg</strong></div>
    <div className="prod-measure"><span>{text("waste", language)}</span><strong>{number(order.waste_kg, language)} kg</strong></div>
    <div className="prod-measure"><span>{text("remaining", language)}</span><strong>{number(order.remaining_kg, language)} kg</strong></div>
  </>;
}

function Management({ state, user, language, reload }: { state: ProductionState; user: ProductionUser; language: "ar" | "en"; reload: () => Promise<void> }) {
  const en = language === "en";
  const t = (ar: string, english: string) => (en ? english : ar);
  const canManage = hasProductionPermission(user, "manage_production");
  const write = useWrite(reload, language);
  const [searchQuery, setSearchQuery] = useState("");
  const [sectionFilter, setSectionFilter] = useState<"all" | "active" | "unstarted">("all");
  const [stageFilter, setStageFilter] = useState("");
  const [sortBy, setSortBy] = useState<"recent" | "progress_desc" | "progress_asc" | "qty_desc">("recent");
  const [displayMode, setDisplayMode] = useState<"cards" | "table">("cards");
  const [selectedOrderIds, setSelectedOrderIds] = useState<Set<number>>(new Set());

  const machineById = useMemo(() => new Map(state.machines.map(machine => [machine.id, machine])), [state.machines]);
  const queuesByOrderId = useMemo(() => {
    const map = new Map<number, typeof state.queues>();
    for (const q of state.queues) {
      const list = map.get(q.production_order_id) ?? [];
      list.push(q);
      map.set(q.production_order_id, list);
    }
    return map;
  }, [state.queues]);

  const progressOf = (order: ProductionOrderRecord) => {
    const planned = Number(order.final_quantity_kg ?? 0);
    const produced = Number(order.produced_kg ?? 0);
    if (!Number.isFinite(planned) || planned <= 0) return 0;
    return Math.max(0, Math.min(100, Math.round((produced / planned) * 100)));
  };

  const allActive = useMemo(() => state.orders.filter(order => order.started_at), [state.orders]);
  const allUnrecorded = useMemo(() => state.orders.filter(order => !order.started_at), [state.orders]);

  const totalsSummary = useMemo(() => {
    const plannedKg = allActive.reduce((sum, o) => sum + (Number(o.final_quantity_kg) || 0), 0);
    const producedKg = allActive.reduce((sum, o) => sum + (Number(o.produced_kg) || 0), 0);
    const pct = plannedKg > 0 ? Math.min(100, Math.round((producedKg / plannedKg) * 100)) : 0;
    return {
      running: allActive.filter(o => !o.completed_at).length,
      waitingStart: allUnrecorded.filter(o => canStartFilmProductionOrder(o)).length,
      plannedKg,
      producedKg,
      pct,
    };
  }, [allActive, allUnrecorded]);

  const matchesFilters = useCallback((order: ProductionOrderRecord) => {
    if (stageFilter) {
      if (stageFilter === "done") {
        if (!order.completed_at && order.stage !== "done") return false;
      } else if (order.stage !== stageFilter) {
        return false;
      }
    }
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      const hay = [
        order.production_order_number,
        order.order_number,
        order.product?.customer_name_ar,
        order.product?.customer_name,
        order.product?.name_ar,
        order.product?.name,
        order.batch_number,
      ].filter(Boolean).join(" ").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }, [stageFilter, searchQuery]);

  const sortOrders = useCallback((list: ProductionOrderRecord[]) => {
    const copy = [...list];
    if (sortBy === "progress_desc") copy.sort((a, b) => progressOf(b) - progressOf(a));
    else if (sortBy === "progress_asc") copy.sort((a, b) => progressOf(a) - progressOf(b));
    else if (sortBy === "qty_desc") copy.sort((a, b) => (Number(b.final_quantity_kg) || 0) - (Number(a.final_quantity_kg) || 0));
    return copy;
  }, [sortBy]);

  const activeOrders = useMemo(() => sortOrders(allActive.filter(matchesFilters)), [allActive, matchesFilters, sortOrders]);
  const unrecorded = useMemo(() => sortOrders(allUnrecorded.filter(matchesFilters)), [allUnrecorded, matchesFilters, sortOrders]);

  const visibleOrders = useMemo(() => {
    if (sectionFilter === "active") return activeOrders;
    if (sectionFilter === "unstarted") return unrecorded;
    return [...activeOrders, ...unrecorded];
  }, [sectionFilter, activeOrders, unrecorded]);

  useEffect(() => {
    const valid = new Set(state.orders.map(o => o.id));
    setSelectedOrderIds(prev => {
      const next = new Set([...prev].filter(id => valid.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [state.orders]);

  const start = (order: ProductionOrderRecord) => {
    if (!canManage || !canStartFilmProductionOrder(order)) return;
    if (!window.confirm(text("startConfirm", language))) return;
    void write.perform({ op: "start", order: order.id }, requestId => productionApi.start(order.id, requestId), "started");
  };
  const closeFilmForOrder = (order: ProductionOrderRecord) => {
    if (!canManage || !order.started_at || order.film_closed_at || (order.roll_count ?? 0) <= 0) return;
    const msg = en
      ? `Close film for ${order.production_order_number}? No more film rolls can be added, and if all rolls are already finished the order will complete.`
      : `إغلاق مرحلة الفيلم لأمر الإنتاج ${order.production_order_number}؟ لن يمكن إضافة رولات فيلم جديدة، وإذا كانت كل الرولات مكتملة سيكتمل الأمر تلقائياً.`;
    if (!window.confirm(msg)) return;
    void write.perform({ op: "close-film", order: order.id }, requestId => productionApi.closeFilm(order.id, requestId), "created");
  };
  const forceCloseProductionOrder = (order: ProductionOrderRecord) => {
    if (!canManage || unstartableProductionStatuses.has(order.status)) return;
    const msg = en
      ? `Force-complete production order ${order.production_order_number}?\nAll open rolls, film closure, and queues for this production order will be marked completed without fabricating missing weights.`
      : `تأكيد الإقفال القسري لأمر الإنتاج ${order.production_order_number} وجعله مكتملاً؟\nسيتم إغلاق الفيلم وإقفال جميع الرولات المفتوحة وإزالة الطوابير التابعة له دون تلفيق أي أوزان غير مسجلة.`;
    if (!window.confirm(msg)) return;
    void write.perform({ op: "force-complete-order", order: order.id }, requestId => productionApi.forceCompleteProductionOrder(order.id, requestId), "created");
  };
  const forceCloseRoll = (roll: ProductionRollRecord) => {
    if (!canManage || roll.stage === "done") return;
    const msg = en
      ? `Force-complete roll ${roll.roll_number}?\nIts stage will be set to done without inventing unrecorded printing/cutting data.`
      : `تأكيد الإقفال القسري للرول ${roll.roll_number} وجعله مكتملاً؟\nسيتم تحويل مرحلته إلى مكتمل دون إضافة بيانات طباعة أو قص غير مسجلة.`;
    if (!window.confirm(msg)) return;
    void write.perform({ op: "force-complete-roll", roll: roll.id }, requestId => productionApi.forceCompleteRoll(roll.id, requestId), "created");
  };

  const hasFilters = Boolean(searchQuery.trim() || sectionFilter !== "all" || stageFilter || sortBy !== "recent");
  const clearFilters = () => { setSearchQuery(""); setSectionFilter("all"); setStageFilter(""); setSortBy("recent"); };

  const toggleSelectAllOrders = () => {
    if (visibleOrders.length > 0 && visibleOrders.every(o => selectedOrderIds.has(o.id))) {
      setSelectedOrderIds(new Set());
    } else {
      setSelectedOrderIds(new Set(visibleOrders.map(o => o.id)));
    }
  };
  const toggleOrderRow = (id: number) => {
    setSelectedOrderIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handlePrintOrders = () => {
    const target = selectedOrderIds.size > 0
      ? visibleOrders.filter(o => selectedOrderIds.has(o.id))
      : visibleOrders;
    const totalPlanned = target.reduce((s, o) => s + (Number(o.final_quantity_kg) || 0), 0);
    const totalProduced = target.reduce((s, o) => s + (Number(o.produced_kg) || 0), 0);
    void printPlanningTable({
      title: t("تقرير إدارة أوامر الإنتاج", "Production Orders Management Report"),
      subtitle: `${t("إجمالي الأوامر", "Total orders")}: ${number(target.length, language, 0)}`,
      language,
      orientation: "landscape",
      summary: [
        { label: t("الأوامر بالتقرير", "Orders in report"), value: number(target.length, language, 0) },
        { label: t("المخطط النهائي", "Final planned"), value: `${number(totalPlanned, language)} kg` },
        { label: t("المنتج فعلياً", "Produced actual"), value: `${number(totalProduced, language)} kg` },
        { label: t("قيد التشغيل", "Running"), value: number(totalsSummary.running, language, 0) },
      ],
      columns: [
        { label: text("order", language), mono: true },
        { label: text("customerOrder", language), mono: true },
        { label: t("العميل", "Customer") },
        { label: text("product", language) },
        { label: text("stage", language) },
        { label: text("planned", language), align: "end", mono: true },
        { label: text("produced", language), align: "end", mono: true },
        { label: text("waste", language), align: "end", mono: true },
        { label: t("الإنجاز", "Progress"), align: "center", mono: true },
        { label: t("الطابور", "Queue") },
        { label: t("الحالة", "Status") },
      ],
      rows: target.map(order => {
        const qs = queuesByOrderId.get(order.id) ?? [];
        const qText = qs.length
          ? qs.map(q => `${machineName(machineById.get(q.machine_id), language)} #${q.position}`).join("، ")
          : "—";
        return [
          order.production_order_number,
          order.order_number,
          customerName(order, language),
          orderProduct(order, language),
          order.stage ? text(order.stage, language) : "—",
          `${number(order.final_quantity_kg, language)} kg`,
          order.started_at ? `${number(order.produced_kg, language)} kg` : text("unrecorded", language),
          order.started_at ? `${number(order.waste_kg, language)} kg` : "—",
          order.started_at ? `${progressOf(order)}%` : "—",
          qText,
          text(order.status, language),
        ];
      }),
    });
  };

  const renderQueueBadge = (order: ProductionOrderRecord) => {
    const qs = queuesByOrderId.get(order.id) ?? [];
    if (!qs.length) return null;
    const first = qs[0];
    const mName = machineName(machineById.get(first.machine_id), language);
    return (
      <span className="plan-order-queue-chip" title={qs.map(q => `${text(q.stage, language)}: ${machineName(machineById.get(q.machine_id), language)} #${q.position}`).join(" | ")}>
        <ListOrdered aria-hidden="true" />
        <span>{mName} #{first.position}{qs.length > 1 ? ` +${qs.length - 1}` : ""}</span>
      </span>
    );
  };

  return <>
    {(write.error || write.success) && (write.error ? <ErrorBanner message={write.error} language={language} retry={() => void write.retry()} /> : <div className="prod-success" role="status">{write.success}</div>)}

    {/* Enhanced KPI Strip */}
    <div className="plan-kpi-grid plan-kpi-grid-5">
      <div className="plan-kpi">
        <span className="plan-kpi-label">{text("order", language)}</span>
        <strong className="prod-number">{number(state.totals?.orders ?? state.orders.length, language, 0)}</strong>
        <small>{t("قيد التشغيل", "Running")}: {number(totalsSummary.running, language, 0)} · {t("جاهز للبدء", "Ready")}: {number(totalsSummary.waitingStart, language, 0)}</small>
      </div>
      <div className="plan-kpi">
        <span className="plan-kpi-label">{t("إنجاز الأوامر النشطة", "Active completion")}</span>
        <strong className="prod-number">{totalsSummary.pct}%</strong>
        <div className="plan-progress-bar" aria-hidden="true"><div style={{ width: `${totalsSummary.pct}%` }} /></div>
      </div>
      <div className="plan-kpi">
        <span className="plan-kpi-label">{t("المنتج / المخطط", "Produced / Planned")}</span>
        <strong className="prod-number">{number(totalsSummary.producedKg, language, 0)} / {number(totalsSummary.plannedKg, language, 0)} kg</strong>
        <small>{t("للأوامر التي بدأ تنفيذها", "For started orders")}</small>
      </div>
      <div className="plan-kpi">
        <span className="plan-kpi-label">{text("rolls", language)}</span>
        <strong className="prod-number">{number(state.totals?.rolls ?? state.rolls.length, language, 0)}</strong>
        <small>{text("rollsUnitCount", language)}</small>
      </div>
      <Link href="/planning/plan" className="plan-kpi plan-kpi-link" title={t("الانتقال إلى تبويب التخطيط وتوزيع الطابور", "Open Planning & Queue Distribution tab")}>
        <span className="plan-kpi-label"><ListOrdered aria-hidden="true" />{text("queue", language)}</span>
        <strong className="prod-number">{number(state.queues.length, language, 0)}</strong>
        <small>{t("فتح أداة التوزيع ←", "Open queue planner →")}</small>
      </Link>
    </div>

    {/* Fast Search, Dropdown Filters & Display/Print Bar */}
    <div className="plan-toolbar-card">
      <div className="plan-filter-bar">
        <div className="plan-search-box">
          <Search aria-hidden="true" />
          <input
            type="search"
            value={searchQuery}
            maxLength={120}
            placeholder={t("بحث سريع برقم الأمر، طلب العميل، العميل أو المنتج…", "Quick search order, customer or product…")}
            onChange={e => setSearchQuery(e.target.value)}
            aria-label={t("بحث في أوامر الإنتاج", "Search production orders")}
          />
        </div>
        <select value={sectionFilter} onChange={e => setSectionFilter(e.target.value as "all" | "active" | "unstarted")} aria-label={t("القسم", "Section")}>
          <option value="all">{t("كل الأوامر", "All orders")} ({number(activeOrders.length + unrecorded.length, language, 0)})</option>
          <option value="active">{t("قيد التنفيذ", "Started")} ({number(activeOrders.length, language, 0)})</option>
          <option value="unstarted">{t("بانتظار البدء", "Unstarted")} ({number(unrecorded.length, language, 0)})</option>
        </select>
        <select value={stageFilter} onChange={e => setStageFilter(e.target.value)} aria-label={t("المرحلة", "Stage")}>
          <option value="">{t("كل المراحل", "All stages")}</option>
          <option value="film">{text("film", language)}</option>
          <option value="printing">{text("printing", language)}</option>
          <option value="cutting">{text("cutting", language)}</option>
          <option value="done">{text("completed", language)}</option>
        </select>
        <select value={sortBy} onChange={e => setSortBy(e.target.value as typeof sortBy)} aria-label={t("الترتيب", "Sort")}>
          <option value="recent">{t("الترتيب الافتراضي", "Default order")}</option>
          <option value="progress_desc">{t("الأعلى إنجازاً", "Highest progress")}</option>
          <option value="progress_asc">{t("الأقل إنجازاً", "Lowest progress")}</option>
          <option value="qty_desc">{t("الأكبر كمية", "Largest quantity")}</option>
        </select>
        {hasFilters && (
          <button type="button" className="prod-btn quiet plan-clear-btn" onClick={clearFilters} title={t("مسح الفلاتر", "Clear filters")}>
            <FilterX aria-hidden="true" />
            {t("مسح", "Clear")}
          </button>
        )}
      </div>
      <div className="plan-toolbar-actions">
        <div className="plan-view-toggle" role="group" aria-label={t("طريقة العرض", "Display mode")}>
          <button type="button" className={displayMode === "cards" ? "active" : ""} onClick={() => setDisplayMode("cards")} title={t("عرض البطاقات (3 في الصف)", "Compact cards view")}>
            <LayoutGrid aria-hidden="true" />
            <span>{t("بطاقات", "Cards")}</span>
          </button>
          <button type="button" className={displayMode === "table" ? "active" : ""} onClick={() => setDisplayMode("table")} title={t("عرض جدولي قابل للتحديد والطباعة", "Selectable & printable table view")}>
            <Table2 aria-hidden="true" />
            <span>{t("جدول", "Table")}</span>
          </button>
        </div>
        <button type="button" className="prod-btn secondary" onClick={handlePrintOrders} disabled={visibleOrders.length === 0} title={t("طباعة تقرير A4 بشعار المصنع", "Print A4 report with factory branding")}>
          <Printer aria-hidden="true" />
          {selectedOrderIds.size > 0
            ? `${t("طباعة المحدد", "Print selected")} (${number(selectedOrderIds.size, language, 0)})`
            : t("طباعة A4", "Print A4")}
        </button>
      </div>
    </div>

    {displayMode === "table" ? (
      <section className="prod-card plan-card">
        <div className="prod-card-head plan-card-head">
          <h3>{t("جدول أوامر الإنتاج", "Production Orders Table")}</h3>
          <span className="plan-count-badge">{number(visibleOrders.length, language, 0)} {text("ordersUnit", language)}</span>
        </div>
        <div className="prod-card-body">
          {visibleOrders.length > 0 ? (
            <div className="prod-table-wrap plan-table-wrap">
              <table className="prod-table plan-a4-table">
                <thead>
                  <tr>
                    <th className="plan-col-check">
                      <input type="checkbox" checked={visibleOrders.length > 0 && visibleOrders.every(o => selectedOrderIds.has(o.id))} onChange={toggleSelectAllOrders} aria-label={t("تحديد الكل", "Select all")} />
                    </th>
                    <th>{text("order", language)}</th>
                    <th>{t("العميل والمنتج", "Customer & product")}</th>
                    <th>{text("stage", language)}</th>
                    <th>{t("المخطط / المنتج", "Planned / Produced")}</th>
                    <th>{t("الطابور", "Queue")}</th>
                    <th>{t("الحالة", "Status")}</th>
                    <th className="plan-col-actions">{t("إجراء", "Action")}</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleOrders.map(order => {
                    const pct = progressOf(order);
                    const isSelected = selectedOrderIds.has(order.id);
                    return (
                      <tr key={order.id} className={isSelected ? "is-selected" : undefined}>
                        <td className="plan-col-check">
                          <input type="checkbox" checked={isSelected} onChange={() => toggleOrderRow(order.id)} aria-label={`${t("تحديد", "Select")} ${order.production_order_number}`} />
                        </td>
                        <td>
                          <div className="plan-cell-stack">
                            <strong className="prod-number">{order.production_order_number}</strong>
                            <small className="prod-number">{order.order_number}</small>
                          </div>
                        </td>
                        <td>
                          <div className="plan-cell-stack">
                            <strong>{customerName(order, language)}</strong>
                            <small>{orderProduct(order, language)}</small>
                          </div>
                        </td>
                        <td>{order.stage ? <span className={`plan-stage-badge stage-${order.stage}`}>{text(order.stage, language)}</span> : "—"}</td>
                        <td>
                          {order.started_at ? (
                            <div className="plan-progress-cell">
                              <div className="plan-progress-nums prod-number">
                                <span>{number(order.produced_kg, language)} / {number(order.final_quantity_kg, language)} kg</span>
                                <b>{pct}%</b>
                              </div>
                              <div className="plan-progress-bar" aria-hidden="true"><div style={{ width: `${pct}%` }} /></div>
                            </div>
                          ) : (
                            <span className="prod-number">{number(order.final_quantity_kg, language)} kg</span>
                          )}
                        </td>
                        <td>{renderQueueBadge(order) ?? <span className="prod-muted">—</span>}</td>
                        <td><span className={`plan-status-pill status-${order.status}`}>{text(order.status, language)}</span></td>
                        <td className="plan-col-actions">
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                            {canManage && canStartFilmProductionOrder(order) && (
                              <button type="button" className="prod-btn plan-quick-add-btn" disabled={write.saving} onClick={() => start(order)} title={text("start", language)}>
                                <Factory aria-hidden="true" />
                                {t("بدء", "Start")}
                              </button>
                            )}
                            {canManage && order.started_at && !order.film_closed_at && (order.roll_count ?? 0) > 0 && (
                              <button type="button" className="prod-btn secondary plan-quick-add-btn" disabled={write.saving} onClick={() => closeFilmForOrder(order)} title={t("إغلاق مرحلة الفيلم", "Close film stage")}>
                                <Lock aria-hidden="true" />
                                {t("إغلاق الفيلم", "Close film")}
                              </button>
                            )}
                            {canManage && !unstartableProductionStatuses.has(order.status) && (
                              <button type="button" className="prod-btn secondary plan-quick-add-btn" disabled={write.saving} onClick={() => forceCloseProductionOrder(order)} title={t("إقفال أمر الإنتاج قسرياً وجعله مكتملاً", "Force-complete production order")}>
                                <CheckCircle2 aria-hidden="true" />
                                {t("إقفال قسري", "Force close")}
                              </button>
                            )}
                            {!canManage && <span className="prod-muted">—</span>}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : <Empty title={text("noRows", language)} />}
        </div>
      </section>
    ) : (
      <>
        {sectionFilter !== "unstarted" && <>
          <div className="prod-section-title">
            <h3>{text("started", language)} · {text("order", language)} <span className="plan-count-badge">{number(activeOrders.length, language, 0)}</span></h3>
          </div>
          <div className="prod-list prod-management-list">
            {activeOrders.length ? activeOrders.map(order => {
              const pct = progressOf(order);
              return <article className="prod-order prod-management-order prod-management-active" key={order.id}>
                <OrderSummary order={order} language={language} compactDuration />
                <div className="plan-card-progress-row">
                  <div className="plan-progress-bar" aria-hidden="true"><div style={{ width: `${pct}%` }} /></div>
                  <strong className="prod-number">{pct}%</strong>
                  {renderQueueBadge(order)}
                </div>
                <div className="prod-management-metrics">
                  <OrderActuals order={order} language={language} />
                  <div className="prod-measure"><span>{text("filmClosed", language)}</span><strong>{order.film_closed_at ? text("completed", language) : text("running", language)}</strong><small className="prod-muted">{date(order.film_closed_at, language, true)}</small></div>
                </div>
                {canManage && !unstartableProductionStatuses.has(order.status) && (
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
                    {!order.film_closed_at && (order.roll_count ?? 0) > 0 && (
                      <button type="button" className="prod-btn secondary" disabled={write.saving} onClick={() => closeFilmForOrder(order)} title={t("إغلاق مرحلة الفيلم", "Close film stage")}>
                        <Lock aria-hidden="true" />{t("إغلاق الفيلم", "Close film")}
                      </button>
                    )}
                    <button type="button" className="prod-btn secondary" disabled={write.saving} onClick={() => forceCloseProductionOrder(order)} title={t("إقفال أمر الإنتاج قسرياً وجعله مكتملاً", "Force-complete production order")}>
                      <CheckCircle2 aria-hidden="true" />{t("إقفال قسري", "Force close")}
                    </button>
                  </div>
                )}
                <ProductionHistory kind="rolls" title={`${text("allRolls",language)} · ${number(order.roll_count??0,language,0)}`} orderId={order.id} language={language} refresh={state} onForceCompleteRoll={canManage ? forceCloseRoll : undefined} busy={write.saving}/>
              </article>;
            }) : <Empty title={text("noRows", language)} />}
          </div>
        </>}

        {sectionFilter !== "active" && <>
          <div className="prod-section-title">
            <h3>{text("start", language)} · {text("order", language)} <span className="plan-count-badge">{number(unrecorded.length, language, 0)}</span></h3>
          </div>
          <div className="prod-list prod-management-list">
            {unrecorded.length ? unrecorded.map(order => <article className="prod-order prod-management-order prod-management-unstarted" key={order.id}>
              <OrderSummary order={order} language={language} compactDuration />
              {renderQueueBadge(order) && <div className="plan-card-progress-row">{renderQueueBadge(order)}</div>}
              <div className="prod-management-metrics">
                <div className="prod-measure"><span>{text("planned", language)}</span><strong>{number(order.final_quantity_kg, language)} kg</strong></div>
                <div className="prod-measure"><span>{text("produced", language)}</span><strong>{text("unrecorded", language)}</strong></div>
                <div className="prod-measure"><span>{text("productionStatus", language)}</span><strong>{text(order.status,language)}</strong></div>
              </div>
              {canManage && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
                  {canStartFilmProductionOrder(order) && <button className="prod-btn" disabled={write.saving} onClick={() => start(order)}><Factory />{text("start", language)}</button>}
                  {!unstartableProductionStatuses.has(order.status) && (
                    <button type="button" className="prod-btn secondary" disabled={write.saving} onClick={() => forceCloseProductionOrder(order)} title={t("إقفال أمر الإنتاج قسرياً وجعله مكتملاً", "Force-complete production order")}>
                      <CheckCircle2 aria-hidden="true" />{t("إقفال قسري", "Force close")}
                    </button>
                  )}
                </div>
              )}
            </article>) : <Empty title={text("noRows", language)} />}
          </div>
        </>}
      </>
    )}

    <ProductionHistory kind="orders" title={language==="en"?"Order history":"تاريخ أوامر الإنتاج"} language={language} refresh={state}/>
    <ProductionHistory kind="rolls" title={text("allRolls",language)} language={language} refresh={state} onForceCompleteRoll={canManage ? forceCloseRoll : undefined} busy={write.saving}/>
  </>;
}

function MachinePicker({ userId, stage, machines, language, selected, onSelect }: { userId:number;stage:ProductionStage;machines:ProductionMachine[];language:string;selected:string;onSelect:(id:string)=>void }) {
  const [changing,setChanging] = useState(false);
  const storageKey = `mpbf-production-machine:${userId}:${stage}`;
  useEffect(() => {
    const saved = window.localStorage.getItem(storageKey);
    if (saved && machines.some(machine => machine.id === saved)) onSelect(saved);
    else if (machines.length) { window.localStorage.setItem(storageKey, machines[0].id); onSelect(machines[0].id); }
  }, [storageKey, machines, onSelect]);
  const select = (id: string) => {
    window.localStorage.setItem(storageKey,id); onSelect(id); setChanging(false);
  };
  const chosen = machines.find(machine => machine.id === selected);
  if (!machines.length) return <div className="prod-callout">{text("noMachine",language)}</div>;
  if (!changing) {
    const name = chosen ? pickerMachineName(chosen, language) : text("chooseMachine", language);
    const accessibleName = chosen ? `${text("changeMachine", language)}: ${name}` : text("chooseMachine", language);
    return <div className="prod-machine-picker">
      <button type="button" className="prod-btn quiet prod-machine-change" data-production-machine-change
        aria-label={accessibleName} title={accessibleName} onClick={() => setChanging(true)}>
        <Settings2 aria-hidden="true" /><span>{name}</span>
      </button>
    </div>;
  }
  return <div className="prod-field prod-machine-select"><label htmlFor={`machine-${stage}`}>{text("chooseMachine",language)}</label><select id={`machine-${stage}`} value={selected} onChange={event=>select(event.target.value)}><option value="">{text("chooseMachine",language)}</option>{machines.map(machine=><option key={machine.id} value={machine.id}>{pickerMachineName(machine,language)}</option>)}</select></div>;
}

function OperatorBoard({ state,user,stage,language,reload,machineSlot }: {state:ProductionState;user:ProductionUser;stage:ProductionStage;language:string;reload:()=>Promise<void>;machineSlot:HTMLDivElement|null}) {
  const permission = stage === "film" ? "operate_film" : stage === "printing" ? "operate_printing" : "operate_cutting";
  const canOperate = hasProductionPermission(user,permission);
  const write=useWrite(reload,language);
  const [selectedMachine,setSelectedMachine]=useState("");
  const [weights,setWeights]=useState<Record<number,string>>({});
  const [last,setLast]=useState<Record<number,boolean>>({});
  const [inline,setInline]=useState<Record<number,boolean>>({});
  const operatorDraft = useRef({ weights, last, inline, selectedMachine });
  operatorDraft.current = { weights, last, inline, selectedMachine };
  const filmDraft = (id:number) => {
    const current = operatorDraft.current;
    return JSON.stringify({ weight:current.weights[id]??"", last:!!current.last[id], inline:!!current.inline[id], machine:current.selectedMachine });
  };
  const machines=useMemo(()=>state.machines.filter(machine=>activeMachine(machine)&&machineStage(machine.type)===stage),[state.machines,stage]);
  const priority = (id:number) => state.queues.find(queue => queue.production_order_id===id&&queue.stage===stage&&queue.machine_id===selectedMachine)?.position ?? Number.MAX_SAFE_INTEGER;
  const orders=stage==="film" ? state.orders.filter(order=>!!order.started_at&&!order.film_closed_at&&executableOrder(order.order_status)).sort((a,b)=>priority(a.id)-priority(b.id)||a.id-b.id) : [];
  const readyFilmOrders=stage==="film" ? state.orders.filter(canStartFilmProductionOrder) : [];
  const printRolls=stage==="printing" ? state.rolls.filter(roll=>roll.is_printed&&!roll.printed_at&&roll.stage!=="done") : [];
  const executableParentIds = useMemo(()=>new Set(state.orders.filter(order => executableOrder(order.order_status)).map(order => order.id)),[state.orders]);
  const printRollsEligible=printRolls.filter(roll=>executableParentIds.has(roll.production_order_id));
  const cutRolls=stage==="cutting" ? state.rolls.filter(roll=>eligibleForCutting(roll)&&executableParentIds.has(roll.production_order_id)) : [];
  const rolls=(stage==="printing"?printRollsEligible:cutRolls).sort((a,b)=>priority(a.production_order_id)-priority(b.production_order_id)||a.id-b.id);
  const inlinePrinter=(machineId:string)=>{
    const linkedId=machines.find(machine=>machine.id===machineId)?.inline_printer_id;
    return linkedId&&state.machines.some(machine=>machine.id===linkedId&&activeMachine(machine)&&machineStage(machine.type)==="printing");
  };
  const recordFilm=(order:ProductionOrderRecord)=>{
    const weight=latinDigits(weights[order.id]??"").trim();
    if(!Number.isFinite(Number(weight))||Number(weight)<=0){write.fail(text("enterPositive",language));return;}
    const input:FilmInput={request_id:"",machine_id:selectedMachine,weight_kg:weight,is_last_roll:!!last[order.id],inline_printed:!!inline[order.id]};
    const submittedDraft = filmDraft(order.id);
    void write.perform({op:"film",order:order.id,weight,machine:selectedMachine,last:!!last[order.id],inline:!!inline[order.id]},requestId=>productionApi.film(order.id,{...input,request_id:requestId}),"created",()=>{
      if(filmDraft(order.id)!==submittedDraft)return;
      setWeights(values=>({...values,[order.id]:""}));setLast(values=>({...values,[order.id]:false}));setInline(values=>({...values,[order.id]:false}));
    });
  };
  const recordRoll=(roll:ProductionRollRecord)=>{
    if(stage==="printing") void write.perform({op:"print",roll:roll.id,machine:selectedMachine},requestId=>productionApi.print(roll.id,selectedMachine,requestId));
    else {
      const net=latinDigits(weights[roll.id]??"").trim();
      if(!Number.isFinite(Number(net))||Number(net)<=0||Number(net)>Number(roll.weight_kg)){write.fail(text("enterPositive",language));return;}
      const submittedWeight=weights[roll.id]??"", submittedMachine=selectedMachine;
      void write.perform({op:"cut",roll:roll.id,machine:selectedMachine,net},requestId=>productionApi.cut(roll.id,selectedMachine,net,requestId),"created",()=>{
        if((operatorDraft.current.weights[roll.id]??"")===submittedWeight&&operatorDraft.current.selectedMachine===submittedMachine)setWeights(values=>({...values,[roll.id]:""}));
      });
    }
  };
  const startFilm=(order:ProductionOrderRecord)=>{
    if(!canOperate||!canStartFilmProductionOrder(order)) return;
    if(!window.confirm(text("startConfirm",language))) return;
    void write.perform({op:"start",order:order.id},requestId=>productionApi.start(order.id,requestId).catch(async error=>{
      await reload();
      throw error;
    }),"started");
  };
  const canForceCloseFilm = stage === "film" && hasProductionPermission(user, "manage_production");
  const closeFilmEarly = (order: ProductionOrderRecord) => {
    if (!canForceCloseFilm) return;
    const remaining = Math.max(0, Number(order.final_quantity_kg ?? 0) - Number(order.produced_kg ?? 0));
    const remainingText = formatWholeNumber(remaining);
    const confirmMsg = language === "en"
      ? `Close film stage for production order ${order.production_order_number} without completing the remaining ${remainingText} kg? No more film rolls can be added after closing.`
      : `هل تريد إنهاء مرحلة الفيلم لأمر الإنتاج ${order.production_order_number} دون إكمال الكمية المتبقية (${remainingText} كجم)؟ لن يمكن إضافة رولات فيلم جديدة بعد الإنهاء.`;
    if (!window.confirm(confirmMsg)) return;
    void write.perform({ op: "close-film", order: order.id }, requestId => productionApi.closeFilm(order.id, requestId), "saved");
  };
  const machinePicker=<MachinePicker userId={user.id} stage={stage} machines={machines} language={language} selected={selectedMachine} onSelect={setSelectedMachine}/>;
  return <>
    {(write.error||write.success)&&(write.error?<ErrorBanner message={write.error} language={language} retry={()=>void write.retry()}/>:<div className="prod-success" role="status">{write.success}</div>)}
    {write.warning && <div className="prod-callout" role="status">{write.warning}</div>}
    {machineSlot&&createPortal(machinePicker,machineSlot)}
    {!canOperate&&<div className="prod-callout" style={{marginTop:14}}>{text("readonly",language)}</div>}
    {stage==="film" ? <FilmOperatorOrders
      orders={[...orders,...readyFilmOrders].sort((a,b)=>priority(a.id)-priority(b.id)||a.id-b.id)}
      rolls={state.rolls}
      readyIds={new Set(readyFilmOrders.map(order=>order.id))}
      language={language} canOperate={canOperate} canForceCloseFilm={canForceCloseFilm} saving={write.saving} selectedMachine={selectedMachine}
      weights={weights} last={last} inline={inline} inlinePrinterAvailable={!!inlinePrinter(selectedMachine)}
      text={key=>text(key,language)} number={value=>formatWholeNumber(value==null?value:latinDigits(String(value)))}
      productName={order=>orderProduct(order,language)}
      creatorName={roll=>productionActorName(roll.created_actor,roll.created_by,language)} date={value=>date(value,language)}
      onWeight={(id,value)=>setWeights(values=>({...values,[id]:value}))}
      onLast={(id,value)=>setLast(values=>({...values,[id]:value}))}
      onInline={(id,value)=>setInline(values=>({...values,[id]:value}))}
      onRecord={recordFilm} onStart={startFilm} onCloseFilm={closeFilmEarly}
    />:
    <RollOperatorOrders
      key={stage}
      stage={stage} orders={state.orders} rolls={rolls} language={language}
      canOperate={canOperate} saving={write.saving} selectedMachine={selectedMachine} weights={weights}
      text={key=>text(key,language)}
      number={value=>formatWholeNumber(value==null?value:latinDigits(String(value)))}
      productName={order=>orderProduct(order,language)}
      creatorName={roll=>productionActorName(roll.created_actor,roll.created_by,language)} date={value=>date(value,language)}
      onWeight={(id,value)=>setWeights(values=>({...values,[id]:value}))} onRecord={recordRoll}
    />}
  </>;
}

const emptyDraft = (orderId=""):ReceiptDraft=>({orderId,quantity:""});
const kgHundredths=(value:string|number|null|undefined):bigint=>{
  const raw=latinDigits(String(value??""));
  if(!/^\d+(?:\.\d{1,2})?$/.test(raw))return 0n;
  const [whole,fraction=""]=raw.split(".");
  return BigInt(whole)*100n+BigInt(fraction.padEnd(2,"0"));
};
function Hall({state,user,language,reload}:{state:ProductionState;user:ProductionUser;language:string;reload:()=>Promise<void>}) {
  const canReceive=hasProductionPermission(user,"receive_production"), write=useWrite(reload,language);
  const [drafts,setDrafts]=useState<ReceiptDraft[]>([emptyDraft()]),[notes,setNotes]=useState(""),[selected,setSelected]=useState<number[]>([]);
  const [receiptOpen,setReceiptOpen]=useState(false),[savedReceipt,setSavedReceipt]=useState<ProductionReceipt|null>(null),[formError,setFormError]=useState<"" | { ar: string; en: string }>("");
  const receiptOpener=useRef<HTMLButtonElement|null>(null);
  const closeReceipt=useCallback(()=>setReceiptOpen(false),[]);
  const receiptDraft=useRef("");
  receiptDraft.current=JSON.stringify({drafts,notes});
  const eligible=state.orders.filter(order=>Number(order.remaining_kg)>0);
  const addLine=()=>{setSavedReceipt(null);setDrafts(rows=>rows.length<100?[...rows,emptyDraft()]:rows);};
  const submit=(event:FormEvent)=>{
    event.preventDefault();
    if(drafts.length>100){setFormError({en:"A voucher can contain at most 100 lines.",ar:"يمكن أن يحتوي السند على 100 سطر كحد أقصى."});return;}
    const normalized: { orderId: string; quantity: string }[] = [];
    for (let index = 0; index < drafts.length; index++) {
      const row = drafts[index];
      if (!row.orderId) {
        setFormError({en:`Choose a production order in line ${index+1}.`,ar:`اختر أمر الإنتاج في السطر ${index+1}.`});
        return;
      }
      try {
        normalized.push({ orderId: row.orderId, quantity: normalizeReceiptQuantity(row.quantity) });
      } catch (cause) {
        const reason = cause as Error & { message_ar?: string; message_en?: string };
        setFormError({en:reason.message_en||"Enter a valid positive quantity in kg.",ar:reason.message_ar||"أدخل كمية صحيحة وموجبة بالكيلوجرام."});
        return;
      }
    }
    const totalsByOrder=new Map<string,bigint>();
    normalized.forEach(row=>totalsByOrder.set(row.orderId,(totalsByOrder.get(row.orderId)??0n)+kgHundredths(row.quantity)));
    const exceeded=[...totalsByOrder].find(([orderId,total])=>total>kgHundredths(eligible.find(order=>String(order.id)===orderId)?.remaining_kg));
    if(exceeded){const order=eligible.find(item=>String(item.id)===exceeded[0]);setFormError({en:`Receipt quantity exceeds the available ${order?.production_order_number??"order"} balance.`,ar:`كمية الاستلام تتجاوز المتاح للأمر ${order?.production_order_number??""}.`});return;}
    setFormError("");
    const items=normalized.map(row=>({
      production_order_id:Number(row.orderId),
      quantity_kg:row.quantity,
    }));
    const input:ReceiptInput={request_id:"",notes:notes.trim()||undefined,items};
    const submittedDraft=receiptDraft.current;
    void write.perform({op:"receive",items,notes:input.notes},async requestId=>{
      const receipt=await productionApi.receive({...input,request_id:requestId}) as ProductionReceipt;
      setSavedReceipt(receipt);
      return receipt;
    },"receiptCreated",()=>{
      if(receiptDraft.current===submittedDraft){setDrafts([emptyDraft()]);setNotes("");setSelected([]);}
    });
  };
  const setRow=(index:number,key:keyof ReceiptDraft,value:string)=>{setSavedReceipt(null);setFormError("");setDrafts(rows=>rows.map((row,i)=>i===index?{...row,[key]:value}:row));};
  const readyOrders=eligible.filter(order=>Number(order.ready_kg)>0||Number(order.received_kg)>0);
  const lockReceipt=write.uncertain;
  const receiveSelected=()=>{
    const ids=selected.filter(id=>eligible.some(order=>order.id===id));
    if(!ids.length){setFormError("");setReceiptOpen(true);return;}
    const dirty=drafts.some(row=>row.orderId||row.quantity)||Boolean(notes);
    const draftIds=new Set(drafts.map(row=>Number(row.orderId)).filter(Boolean));
    if(dirty&&ids.length===draftIds.size&&ids.every(id=>draftIds.has(id))){setReceiptOpen(true);return;}
    if(dirty&&!window.confirm(language==="en"?"Replace the unsaved receipt draft with the selected orders?":"استبدال مسودة سند الاستلام غير المحفوظة بالأوامر المحددة؟"))return;
    setDrafts(ids.map(id=>emptyDraft(String(id))));setNotes("");setSavedReceipt(null);setFormError("");setReceiptOpen(true);
  };
  const setSelectedOrder=(id:number,checked:boolean)=>setSelected(items=>checked?[...new Set([...items,id])]:items.filter(value=>value!==id));
  return <>
    {(write.error||write.success)&&(write.error?<ErrorBanner message={write.error} language={language} retry={()=>void write.retry()}/>:<div className="prod-success" role="status">{write.success}</div>)}
    <div className="prod-grid warehouse-summary"><Metric label={text("eligibleWeight",language)} value={`${number(eligible.reduce((total,order)=>total+Number(order.remaining_kg),0),language)} kg`}/><Metric label={text("order",language)} value={number(eligible.length,language,0)} unit={text("ordersUnit",language)}/><Metric label={text("vouchers",language)} value={number(state.totals?.receipts??0,language,0)} unit={text("voucherUnits",language)}/></div>
    <section className="warehouse-hall-section">
      <div className="warehouse-section-heading"><div><span className="warehouse-section-kicker" lang="en">CUTTING → RECEIVING</span><h3>{text("readyOrders",language)}</h3></div><span>{number(readyOrders.length,language,0)} {text("ordersUnit",language)}</span></div>
      {readyOrders.length ? <div className="warehouse-hall-grid">
        {readyOrders.map(order=>{
          const complete=Boolean(order.completed_at);
          return <article className="warehouse-order-card" key={order.id}>
            <header><div><span className="warehouse-order-number">{order.production_order_number}</span><small>{order.order_number}</small></div><span className={`warehouse-order-state${complete?" complete":""}`} title={`${text("productionStatus",language)}: ${text(complete?"productionComplete":"productionIncomplete",language)}`} aria-label={`${text("productionStatus",language)}: ${text(complete?"productionComplete":"productionIncomplete",language)}`}>{text(complete?"completed":"incomplete",language)}</span></header>
            <div className="warehouse-order-product"><strong>{orderProduct(order,language)}</strong><span>{customerName(order,language)}</span></div>
            {canReceive&&<label className="warehouse-order-select"><input type="checkbox" data-hall-select={order.id} checked={selected.includes(order.id)} disabled={write.saving||lockReceipt} onChange={event=>setSelectedOrder(order.id,event.target.checked)}/><span>{language==="en"?"Select for receipt":"تحديد للاستلام"}</span></label>}
            <div className="warehouse-order-metrics">
              <div><span>{text("readyKg",language)}</span><strong>{number(order.ready_kg,language)} <small>kg</small></strong></div>
              <div><span>{text("received",language)}</span><strong>{number(order.received_kg,language)} <small>kg</small></strong></div>
              <div className="remaining"><span>{text("remaining",language)}</span><strong>{number(order.remaining_kg,language)} <small>kg</small></strong></div>
            </div>
          </article>;
        })}
      </div> : <Empty title={text("noEligible",language)}/>}
    </section>
     <Card title={text("receiveBatch",language)} action={canReceive?<div className="warehouse-receipt-actions"><button data-receipt-launcher data-hall-receive-selected className="prod-btn" type="button" disabled={write.saving||lockReceipt} onClick={event=>{receiptOpener.current=event.currentTarget;receiveSelected();}}>{language==="en"?"New receipt voucher":"سند استلام مواد تامة"}</button><button className="prod-btn quiet" type="button" disabled={!selected.length||write.saving||lockReceipt} onClick={()=>setSelected([])}>{language==="en"?"Clear selection":"مسح التحديد"}</button></div>:undefined}>
      {canReceive ? <>{eligible.length===0&&<div className="prod-section-title"><Empty title={text("noEligible",language)}/></div>}</>:<div className="prod-muted">{text("readonly",language)}</div>}
    </Card>
    {canReceive&&receiptOpen&&<ReceiptVoucherModal
      onPrint={receipt=>printReceipt(receipt,language)}
      language={language}
      eligible={eligible}
      drafts={drafts}
      notes={notes}
      saving={write.saving}
      locked={lockReceipt}
      error={formError ? (language === "en" ? formError.en : formError.ar) : write.error}
      savedReceipt={savedReceipt}
      openerRef={receiptOpener}
      onDraftChange={setRow}
      onAddLine={addLine}
      onRemoveLine={index=>{setSavedReceipt(null);setFormError("");setDrafts(rows=>rows.filter((_,i)=>i!==index));}}
      onNotesChange={value=>{setSavedReceipt(null);setFormError("");setNotes(value);}}
      onSubmit={submit}
      onRetry={write.error&&!formError?()=>void write.retry():undefined}
      onClose={closeReceipt}
      customerLabel={order=>customerName(order,language)}
      currentReceiverLabel={language === "en"
        ? ([user.display_name, user.username].find(name => name?.trim() && !/\p{Script=Arabic}/u.test(name)) ?? `#${user.id}`)
        : user.display_name_ar?.trim() || user.display_name?.trim() || user.username?.trim() || `#${user.id}`}
      number={number}
    />}
  </>;
}

function Warehouse({state,user,language,reload}:{state:ProductionState;user:ProductionUser;language:string;reload:()=>Promise<void>}) {
  const locations=state.locations;
  return <>
    <div className="warehouse-summary">
      <div className="prod-grid"><Metric label={text("balances",language)} value={number(state.totals?.inventory??0,language,0)} unit={text("balanceUnits",language)}/><Metric label={text("movements",language)} value={number(state.totals?.movements??0,language,0)} unit={text("movementUnits",language)}/><Metric label={text("vouchers",language)} value={number(state.totals?.receipts??0,language,0)} unit={text("voucherUnits",language)}/></div>
      <div className="prod-grid"><Metric label={language==="en"?"Total inventory weight":"إجمالي وزن المخزون"} value={`${number(state.totals?.inventory_kg??0,language)} kg`}/></div>
    </div>
     <FinishedInventory user={user} language={language} refresh={state} reload={reload}/>
     <ProductionHistory kind="receipts" title={text("vouchers",language)} language={language} locations={locations} refresh={state} presentation="cards"/>
    <ProductionHistory kind="movements" title={text("movements",language)} language={language} locations={locations} refresh={state}/>
  </>;
}

function HallView({state,user,language,reload}:{state:ProductionState;user:ProductionUser;language:string;reload:()=>Promise<void>}) {
  const permission=hasProductionPermission(user,"view_production_hall","receive_production");
  if(!permission)return <Empty title={text("permission",language)}/>;
  return <Hall state={state} user={user} language={language} reload={reload}/>;
}
function RollDetail({rollId,user,language,state,moduleContext}:{rollId:string;user:ProductionUser;language:string;state:ProductionState|null;moduleContext:"production"|"warehouse"}) {
  const [roll,setRoll]=useState<ProductionRollDetail|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState(""),[qr,setQr]=useState(""),[qrUrl,setQrUrl]=useState("");
  const [attempt,setAttempt]=useState(0),[forcing,setForcing]=useState(false);
  const canManage = hasProductionPermission(user, "manage_production");
  const allowed=moduleContext === "warehouse"
    ? canOpenWarehouseView(user,"hall") || canOpenWarehouseView(user,"warehouse")
    : hasProductionPermission(user,"view_production","manage_production","operate_film","operate_printing","operate_cutting","view_production_hall","receive_production","view_finished_inventory","manage_finished_warehouse");
  useEffect(()=>{let alive=true; if(!allowed){setLoading(false);return;}setLoading(true);productionApi.roll(rollId).then(value=>{if(alive){setRoll(value);setError("");}}).catch(cause=>{if(alive)setError(cause instanceof Error?cause.message:text("unknownRoll",language));}).finally(()=>{if(alive)setLoading(false);});return()=>{alive=false;};},[allowed,rollId,language,attempt]);
  useEffect(()=>{let alive=true;setQr("");setQrUrl("");if(!roll)return;void productionApi.qr(roll.id).then(value=>{if(alive){setQr(value.image);setQrUrl(value.url);}}).catch(cause=>{if(alive)setError(cause instanceof Error?cause.message:text("errorGeneric",language));});return()=>{alive=false;};},[roll,language]);
  const handleForceCompleteRoll = async () => {
    if (!roll || !canManage || roll.stage === "done" || forcing) return;
    const msg = language === "en"
      ? `Force-complete roll ${roll.roll_number}? Its stage will be marked done without inventing unrecorded printing/cutting data.`
      : `تأكيد الإقفال القسري للرول ${roll.roll_number} وجعله مكتملاً؟ سيتم تحويل مرحلته إلى مكتمل دون إضافة بيانات طباعة أو قص غير مسجلة.`;
    if (!window.confirm(msg)) return;
    setForcing(true); setError("");
    try {
      await productionApi.forceCompleteRoll(roll.id, idempotencyKey());
      setAttempt(v => v + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : text("errorGeneric", language));
    } finally {
      setForcing(false);
    }
  };
  if(!allowed)return <Empty title={text("permission",language)}/>;
  if(loading)return <Loading language={language}/>;
  if(error)return <ErrorBanner message={error} language={language} retry={()=>setAttempt(value=>value+1)}/>;
  if(!roll)return <Empty title={text("unknownRoll",language)}/>;
  const machineById=new Map((state?.machines??[]).map(machine=>[machine.id,machine]));
  const parent=state?.orders.find(order=>order.id===roll.production_order_id);
  return <div className="prod-roll-detail"><Card title={`${text("roll",language)} · ${roll.roll_number}`}>
    <div className="prod-detail-pairs">
      <div><span>{text("order",language)}</span><strong className="prod-number">{roll.production_order_number}</strong></div>
      <div><span>{text("customerOrder",language)}</span><strong>{roll.order_number??parent?.order_number??"—"}</strong></div>
      <div><span>{text("customerStatus",language)}</span><strong>{text(roll.order_status??parent?.order_status??"—",language)}</strong></div>
      <div><span>{text("productionStatus",language)}</span><strong>{text(roll.production_order_status??parent?.status??"—",language)}</strong></div>
      <div><span>{text("stage",language)}</span><strong>{text(roll.production_stage??parent?.stage??"—",language)}</strong></div>
      <div><span>{text("batch",language)}</span><strong>{roll.batch_number??parent?.batch_number??"—"}</strong></div>
      <div><span>{text("product",language)}</span><strong>{localized(roll.product.name_ar,roll.product.name,language)}</strong></div>
      <div><span>{language==="en"?"Customer":"العميل"}</span><strong>{localized(roll.product.customer_name_ar,roll.product.customer_name,language)}</strong></div>
      <div><span>{text("weight",language)}</span><strong>{number(roll.weight_kg,language)} kg</strong></div>
      <div><span>{text("rollStage",language)}</span><strong>{text(roll.stage,language)}</strong></div>
      <div><span>{text("createdAt",language)}</span><strong>{date(roll.created_at,language,true)}</strong></div>
      <div><span>{text("filmActor",language)}</span><strong>{productionActorName(roll.created_actor,roll.created_by,language)}</strong><small className="prod-muted">{text("actorId",language)}: {roll.created_by===null?text("unrecorded",language):`#${roll.created_by}`}</small></div>
      <div><span>{text("filmMachine",language)}</span><strong>{machineName(machineById.get(roll.film_machine_id),language)}</strong></div>
      <div><span>{text("printActor",language)}</span><strong>{productionActorName(roll.printed_actor,roll.printed_by,language)}</strong><small className="prod-muted">{text("actorId",language)}: {roll.printed_by===null?text("unrecorded",language):`#${roll.printed_by}`}</small></div>
      <div><span>{text("printDate",language)}</span><strong>{date(roll.printed_at,language,true)}</strong></div>
      <div><span>{text("printMachine",language)}</span><strong>{machineName(roll.printing_machine_id?machineById.get(roll.printing_machine_id):undefined,language)}</strong></div>
      <div><span>{text("cutActor",language)}</span><strong>{productionActorName(roll.cut_actor,roll.cut_by,language)}</strong><small className="prod-muted">{text("actorId",language)}: {roll.cut_by===null?text("unrecorded",language):`#${roll.cut_by}`}</small></div>
      <div><span>{text("cutDate",language)}</span><strong>{date(roll.cut_completed_at,language,true)}</strong></div>
      <div><span>{text("cutMachine",language)}</span><strong>{machineName(roll.cutting_machine_id?machineById.get(roll.cutting_machine_id):undefined,language)}</strong></div>
      <div><span>{text("net",language)}</span><strong>{roll.net_weight_kg?`${number(roll.net_weight_kg,language)} kg`:"—"}</strong></div>
      <div><span>{text("waste",language)}</span><strong>{number(roll.waste_kg,language)} kg</strong></div>
    </div>
    <FilmDurationSummary durations={roll.film_duration ? [roll.film_duration] : []} language={language} />
    <div className="prod-savebar">
      <RollLabelControls rolls={[roll]} language={language} single />
      {canManage && roll.stage !== "done" && (
        <button type="button" className="prod-btn secondary" disabled={forcing} onClick={() => void handleForceCompleteRoll()} title={language === "en" ? "Force-complete this roll" : "إقفال الرول قسرياً وجعله مكتملاً"}>
          <CheckCircle2 aria-hidden="true" />
          {language === "en" ? "Force close" : "إقفال قسري"}
        </button>
      )}
    </div>
  </Card><aside className="prod-qr"><strong>{text("qr",language)}</strong>{qr?<img src={qr} alt={text("qr",language)}/>:<div className="prod-skeleton" style={{height:190,marginTop:12}}/>}<small>{qrUrl}</small></aside></div>;
}

export default function ProductionPage({user,view,rollId,moduleContext="production"}:ProductionPageProps) {
  const {i18n}=useTranslation();
  const language=i18n.language==="en"?"en":"ar";
  const [machineSlot,setMachineSlot]=useState<HTMLDivElement|null>(null);
  const allowed = moduleContext === "planning"
    ? (view === "management" || view === "planning") && canOpenPlanningView(user, view)
    : moduleContext === "warehouse"
    ? view === "roll"
      ? canOpenWarehouseView(user,"hall") || canOpenWarehouseView(user,"warehouse")
      : (view === "hall" || view === "warehouse") && canOpenWarehouseView(user,view)
    : view !== "management" && view !== "planning" && canOpenProductionView(user, view);
  const visibleViews = moduleContext === "planning" ? availablePlanningViews(user) : moduleContext === "warehouse" ? availableWarehouseViews(user) : availableProductionViews(user);
  const returnPath = moduleContext === "warehouse" ? initialWarehousePath(user) : null;
  const stateScope = view === "planning" ? "management" : view;
  const data=useProductionState(allowed,stateScope);
  const state=data.state;
  const planningTabIcon = (destination: string) =>
    destination === "management" ? <Factory /> : destination === "planning" ? <ListOrdered /> : <Activity />;
  const planningTabLabel = (destination: string) =>
    destination === "planning" ? text("planningTab", language) : text(destination, language);
  return <section className={`production production-app${moduleContext === "planning" ? " planning-page" : ""}${moduleContext === "warehouse" ? " warehouse-context" : ""}`}>
    {moduleContext === "planning" ? <>
      <PlanningHeader title={text("planning", language)} description={text("intro", language)} refreshLabel={text("reload", language)} onRefresh={() => void data.reload()} refreshing={data.loading} />
      <PlanningNavigation label={text("planning", language)} tabs={visibleViews.map(({ view: destination, href }) => ({
        href,
        label: planningTabLabel(destination),
        active: view === destination,
        icon: planningTabIcon(destination),
        badge: destination === "planning" && state ? state.queues.length : undefined,
      }))} />
    </> : <>
      <Header view={view} language={language} refreshing={data.loading} onRefresh={()=>void data.reload()} machineSlotRef={setMachineSlot} moduleContext={moduleContext}>
        {moduleContext === "production" && view!=="management"&&canOpenPlanningView(user,"management")&&<Link className="prod-btn secondary" href="/planning"><ChevronRight/>{text("goManagement",language)}</Link>}
        {moduleContext === "warehouse" && view === "roll" && returnPath && <Link className="prod-btn secondary" href={returnPath}><ChevronRight/>{language==="en"?"Back to warehouse":"العودة إلى المستودع"}</Link>}
      </Header>
      <nav className="prod-view-nav" aria-label={moduleContext === "warehouse" ? (language === "en" ? "Warehouse" : "المستودع") : text("title",language)}>
        {visibleViews.map(({view: destination,href})=>
          <Link key={destination} href={href} className={`prod-btn ${view===destination?"":"secondary"}`} aria-current={view===destination?"page":undefined}>{text(destination,language)}</Link>
        )}
      </nav>
    </>}
      {!allowed?<Empty title={text("permission",language)}/>:view==="roll"?<>{data.error&&<ErrorBanner message={data.error} retry={()=>void data.reload()} language={language}/>}<RollDetail rollId={rollId??""} user={user} language={language} state={state} moduleContext={moduleContext === "warehouse" ? "warehouse" : "production"}/></>:data.loading&&!state?<Loading language={language}/>:data.error&&!state?<ErrorBanner message={data.error||text("failedLoad",language)} retry={()=>void data.reload()} language={language}/>:!state?<ErrorBanner message={text("failedLoad",language)} retry={()=>void data.reload()} language={language}/>:
      <>
        {data.error&&<ErrorBanner message={data.error} retry={()=>void data.reload()} language={language}/>}
        {view==="management"&&<Management state={state} user={user} language={language} reload={data.reload}/>}
        {view==="planning"&&<PlanningQueuesTab state={state} user={user} language={language} reload={data.reload}/>}
        {(view==="film"||view==="printing"||view==="cutting")&&<OperatorBoard state={state} user={user} stage={view} language={language} reload={data.reload} machineSlot={machineSlot}/>}
        {view==="hall"&&<HallView state={state} user={user} language={language} reload={data.reload}/>}
        {view==="warehouse"&&<Warehouse state={state} user={user} language={language} reload={data.reload}/>}
        <RollLabelControls refresh={state} language={language} />
      </>}
  </section>;
}
