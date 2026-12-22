import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import {
  Activity,
  AlertTriangle,
  Archive,
  CheckCircle2,
  ClipboardList,
  Clock,
  ExternalLink,
  Factory,
  FilterX,
  Layers,
  LayoutGrid,
  PackageCheck,
  Printer,
  RefreshCw,
  Scissors,
  Search,
  Table2,
  Truck,
  Users,
} from "lucide-react";

import MasterBatchSwatch from "../components/MasterBatchSwatch";
import { PunchingIcon } from "../components/PunchingIcon";
import { api } from "../lib/app-api";
import { formatNumber } from "../lib/format-number";
import { printPlanningTable } from "../lib/planning-print";
import "./my-orders.css";

type MyOrderPo = {
  id: number;
  production_order_number: string;
  product_name: string | null;
  product_name_ar: string | null;
  punching?: string | null;
  color?: { id: string | number; name: string | null; name_ar: string | null; color_hex: string | null } | null;
  is_printed: boolean;
  is_roll_product: boolean;
  status: string;
  stage: string;
  batch_number: string | null;
  started_at: string | null;
  completed_at: string | null;
  requested_kg?: number;
  planned_kg: number;
  film_kg: number;
  printed_kg: number;
  cut_net_kg: number;
  waste_kg: number;
  received_kg: number;
  delivered_kg: number;
  remaining_kg: number;
  rolls_count: number;
  printed_rolls_count: number;
  cut_rolls_count: number;
  queue_summary: string | null;
};

type MyOrderSummary = {
  id: number;
  order_number: string;
  status: string;
  created_at: string;
  delivery_days: number | null;
  delivery_date: string | null;
  due_date: string | null;
  days_remaining: number | null;
  is_overdue: boolean;
  notes: string | null;
  customer: {
    id: string;
    name: string;
    name_ar: string | null;
    phone: string | null;
    city: string | null;
  };
  sales_rep: {
    id: number | null;
    username: string | null;
    name: string | null;
    name_ar: string | null;
  };
  items_count: number;
  planned_kg: number;
  film_kg: number;
  printed_kg: number;
  printed_target_kg: number;
  cut_net_kg: number;
  waste_kg: number;
  received_kg: number;
  delivered_kg: number;
  ready_in_warehouse_kg: number;
  remaining_kg: number;
  film_pct: number;
  print_pct: number;
  cut_pct: number;
  delivery_pct: number;
  overall_pct: number;
  rolls_count: number;
  printed_rolls_count: number;
  cut_rolls_count: number;
  has_printed_items: boolean;
  current_stage: string;
  production_orders: MyOrderPo[];
};

type OverviewResponse = {
  scope: "mine" | "rep" | "all";
  rep_id: number | null;
  can_switch_rep: boolean;
  sales_reps: Array<{ id: number; username: string | null; name: string | null; name_ar: string | null; customers_count: number }>;
  kpis: {
    total_orders: number;
    active_orders: number;
    waiting_orders: number;
    in_production_orders: number;
    ready_for_delivery_orders: number;
    delivered_orders: number;
    overdue_orders: number;
    total_planned_kg: number;
    total_film_kg: number;
    total_printed_kg: number;
    total_printed_target_kg: number;
    total_cut_net_kg: number;
    total_received_kg: number;
    total_delivered_kg: number;
    total_remaining_kg: number;
    customers_count: number;
  };
  orders: MyOrderSummary[];
  generated_at: string;
};

type OrderDetailResponse = {
  order: {
    id: number;
    order_number: string;
    status: string;
    created_at: string;
    delivery_days: number | null;
    due_date: string | null;
    days_remaining: number | null;
    notes: string | null;
    customer: { id: string; name: string; name_ar: string | null; phone: string | null; city: string | null };
    sales_rep: { name: string | null; name_ar: string | null; username: string | null };
  };
  rolls: Array<{
    id: number;
    production_order_number: string;
    roll_number: string;
    weight_kg: number;
    stage: string;
    film_machine: string;
    film_machine_en: string;
    created_at: string | null;
    printed_at: string | null;
    print_machine: string | null;
    cut_completed_at: string | null;
    net_weight_kg: number | null;
    waste_kg: number;
  }>;
  receipts: Array<{
    id: number;
    voucher_number: string;
    production_order_number: string;
    quantity_kg: number;
    created_at: string;
    actor: string;
    notes: string | null;
  }>;
  deliveries: Array<{
    id: number;
    voucher_number: string;
    production_order_number: string;
    quantity_kg: number;
    created_at: string;
    actor: string;
    notes: string | null;
  }>;
  timeline: Array<{
    id: string;
    timestamp: string;
    kind: "order" | "start" | "film" | "printing" | "cutting" | "receipt" | "delivery";
    title_ar: string;
    title_en: string;
    detail_ar: string;
    detail_en: string;
  }>;
};

type RepCustomer = {
  id: string;
  name: string;
  name_ar: string | null;
  phone: string | null;
  city: string | null;
  is_active: boolean;
  total_orders: number;
  active_orders: number;
  total_planned_kg: number;
  last_activity_at: string | null;
};

type MyOrdersTab = "active" | "tracker" | "deliveries" | "customers" | "archive";

const ACTIVE_STATUSES = new Set(["waiting", "for_production", "in_production", "paused", "on_hold"]);
const ARCHIVE_STATUSES = new Set(["completed", "delivered", "cancelled", "archived"]);

const statusLabels: Record<string, [string, string]> = {
  waiting: ["انتظار", "Waiting"],
  for_production: ["جاهز للإنتاج", "Ready for production"],
  in_production: ["قيد الإنتاج", "In production"],
  paused: ["متوقف مؤقتاً", "Paused"],
  on_hold: ["معلّق", "On hold"],
  completed: ["مكتمل", "Completed"],
  delivered: ["تم التسليم", "Delivered"],
  cancelled: ["ملغي", "Cancelled"],
  archived: ["مؤرشف", "Archived"],
};

const stageLabels: Record<string, [string, string]> = {
  waiting: ["انتظار", "Waiting"],
  film: ["الفيلم", "Film"],
  printing: ["الطباعة", "Printing"],
  cutting: ["القص", "Cutting"],
  warehouse: ["بالمستودع (جاهز)", "In warehouse (ready)"],
  delivered: ["مسلّم", "Delivered"],
  on_hold: ["معلّق", "On hold"],
  cancelled: ["ملغي", "Cancelled"],
};

const localized = (ar: string | null | undefined, eng: string | null | undefined, en: boolean, fallback = "—") => {
  const a = (ar ?? "").trim();
  const e = (eng ?? "").trim();
  const safeEn = /[\u0600-\u06ff]/.test(e) ? "" : e;
  return (en ? safeEn : a || safeEn) || fallback;
};

const formatDate = (iso: string | null | undefined, en: boolean, withTime = false) => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "—";
  return new Intl.DateTimeFormat(en ? "en-GB" : "ar-SA-u-ca-gregory-nu-latn", {
    dateStyle: "medium",
    ...(withTime ? { timeStyle: "short" as const } : {}),
    timeZone: "Asia/Riyadh",
  }).format(d);
};

export default function MyOrdersPage() {
  const { i18n } = useTranslation();
  const en = i18n.language === "en";
  const t = useCallback((ar: string, english: string) => (en ? english : ar), [en]);

  const [tab, setTab] = useState<MyOrdersTab>("active");
  const [scope, setScope] = useState<"mine" | "rep" | "all">("mine");
  const [repId, setRepId] = useState<string>("");

  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // Active & Archive filters
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [stageFilter, setStageFilter] = useState("");
  const [customerFilter, setCustomerFilter] = useState("");
  const [sortBy, setSortBy] = useState<"newest" | "due" | "progress_desc" | "qty_desc">("newest");
  const [viewMode, setViewMode] = useState<"cards" | "table">("cards");
  const [selectedOrderIds, setSelectedOrderIds] = useState<Set<number>>(new Set());

  // Live Order Tracker state
  const [trackedOrderId, setTrackedOrderId] = useState<number | null>(null);
  const [detail, setDetail] = useState<OrderDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [rollSearch, setRollSearch] = useState("");
  const [rollStageFilter, setRollStageFilter] = useState("");
  const [selectedRollIds, setSelectedRollIds] = useState<Set<number>>(new Set());

  // Customers tab state
  const [customers, setCustomers] = useState<RepCustomer[]>([]);
  const [customersLoading, setCustomersLoading] = useState(false);
  const [customerSearch, setCustomerSearch] = useState("");
  const [selectedCustomerIds, setSelectedCustomerIds] = useState<Set<string>>(new Set());

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams();
      params.set("scope", scope);
      if (scope === "rep" && repId) params.set("rep_id", repId);
      const res = (await api(`/my-orders/overview?${params.toString()}`)) as OverviewResponse;
      setOverview(res);
      if (res.orders.length > 0 && !trackedOrderId) {
        setTrackedOrderId(res.orders[0].id);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("تعذر تحميل بيانات طلباتي.", "Could not load My Orders."));
    } finally {
      setLoading(false);
    }
  }, [scope, repId, t, trackedOrderId]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const loadDetail = useCallback(async (orderId: number) => {
    setDetailLoading(true);
    setDetailError("");
    try {
      const res = (await api(`/my-orders/orders/${orderId}/detail`)) as OrderDetailResponse;
      setDetail(res);
      setSelectedRollIds(new Set());
    } catch (cause) {
      setDetailError(cause instanceof Error ? cause.message : t("تعذر تحميل تفاصيل الطلبية.", "Could not load order details."));
    } finally {
      setDetailLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (tab === "tracker" && trackedOrderId) {
      void loadDetail(trackedOrderId);
    }
  }, [tab, trackedOrderId, loadDetail]);

  const loadCustomers = useCallback(async () => {
    setCustomersLoading(true);
    try {
      const params = new URLSearchParams();
      params.set("scope", scope);
      if (scope === "rep" && repId) params.set("rep_id", repId);
      const res = (await api(`/my-orders/customers?${params.toString()}`)) as { customers: RepCustomer[] };
      setCustomers(res.customers ?? []);
    } catch {
      setCustomers([]);
    } finally {
      setCustomersLoading(false);
    }
  }, [scope, repId]);

  useEffect(() => {
    if (tab === "customers") {
      void loadCustomers();
    }
  }, [tab, loadCustomers]);

  const allOrders = overview?.orders ?? [];
  const kpis = overview?.kpis;

  const uniqueCustomersInOrders = useMemo(() => {
    const map = new Map<string, string>();
    for (const o of allOrders) {
      map.set(o.customer.id, localized(o.customer.name_ar, o.customer.name, en, o.customer.id));
    }
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], en ? "en" : "ar"));
  }, [allOrders, en]);

  const filteredOrders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = allOrders.filter(o => {
      if (tab === "active" && !ACTIVE_STATUSES.has(o.status)) return false;
      if (tab === "archive" && !ARCHIVE_STATUSES.has(o.status)) return false;
      if (tab === "deliveries" && !(o.ready_in_warehouse_kg > 0 || (o.delivered_kg > 0 && o.remaining_kg > 0) || (ACTIVE_STATUSES.has(o.status) && o.remaining_kg > 0))) return false;
      if (statusFilter && o.status !== statusFilter) return false;
      if (stageFilter && o.current_stage !== stageFilter) return false;
      if (customerFilter && o.customer.id !== customerFilter) return false;
      if (q) {
        const hay = [
          o.order_number,
          o.customer.name_ar,
          o.customer.name,
          o.customer.id,
          ...o.production_orders.map(p => `${p.production_order_number} ${p.product_name_ar ?? ""} ${p.product_name ?? ""}`),
        ].join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const sorted = [...list];
    if (sortBy === "due") {
      sorted.sort((a, b) => (a.days_remaining ?? 9999) - (b.days_remaining ?? 9999));
    } else if (sortBy === "progress_desc") {
      sorted.sort((a, b) => b.overall_pct - a.overall_pct);
    } else if (sortBy === "qty_desc") {
      sorted.sort((a, b) => b.planned_kg - a.planned_kg);
    }
    return sorted;
  }, [allOrders, tab, statusFilter, stageFilter, customerFilter, searchQuery, sortBy]);

  const trackedSummary = useMemo(
    () => allOrders.find(o => o.id === trackedOrderId) ?? null,
    [allOrders, trackedOrderId],
  );

  const openTracker = (orderId: number) => {
    setTrackedOrderId(orderId);
    setTab("tracker");
  };

  const hasFilters = Boolean(searchQuery.trim() || statusFilter || stageFilter || customerFilter || sortBy !== "newest");
  const clearFilters = () => {
    setSearchQuery("");
    setStatusFilter("");
    setStageFilter("");
    setCustomerFilter("");
    setSortBy("newest");
  };

  const toggleSelectAllOrders = () => {
    if (filteredOrders.length > 0 && filteredOrders.every(o => selectedOrderIds.has(o.id))) {
      setSelectedOrderIds(new Set());
    } else {
      setSelectedOrderIds(new Set(filteredOrders.map(o => o.id)));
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
      ? filteredOrders.filter(o => selectedOrderIds.has(o.id))
      : filteredOrders;
    const sumPlanned = target.reduce((s, o) => s + o.planned_kg, 0);
    const sumPrinted = target.reduce((s, o) => s + o.printed_kg, 0);
    const sumDelivered = target.reduce((s, o) => s + o.delivered_kg, 0);
    const sumRemaining = target.reduce((s, o) => s + o.remaining_kg, 0);
    void printPlanningTable({
      title: tab === "deliveries"
        ? t("تقرير التسليمات والمتبقي — طلباتي", "Deliveries & Remaining Report — My Orders")
        : tab === "archive"
          ? t("سجل الطلبات المكتملة — طلباتي", "Completed Orders History — My Orders")
          : t("تقرير متابعة طلباتي النشطة", "My Active Orders Tracking Report"),
      subtitle: `${t("عدد الطلبات", "Orders")}: ${formatNumber(target.length)}`,
      language: en ? "en" : "ar",
      orientation: "landscape",
      summary: [
        { label: t("المخطط", "Planned"), value: `${formatNumber(sumPlanned)} kg` },
        { label: t("المطبوع", "Printed"), value: `${formatNumber(sumPrinted)} kg` },
        { label: t("المسلّم", "Delivered"), value: `${formatNumber(sumDelivered)} kg` },
        { label: t("المتبقي", "Remaining"), value: `${formatNumber(sumRemaining)} kg` },
      ],
      columns: [
        { label: t("رقم الطلب", "Order #"), mono: true },
        { label: t("العميل", "Customer") },
        { label: t("الحالة", "Status") },
        { label: t("المرحلة", "Stage") },
        { label: t("المخطط", "Planned"), align: "end", mono: true },
        { label: t("الفيلم", "Film"), align: "end", mono: true },
        { label: t("المطبوع", "Printed"), align: "end", mono: true },
        { label: t("صافي القص", "Cut net"), align: "end", mono: true },
        { label: t("المسلّم", "Delivered"), align: "end", mono: true },
        { label: t("المتبقي", "Remaining"), align: "end", mono: true },
        { label: t("التسليم المتوقع", "Due date"), mono: true },
      ],
      rows: target.map(o => [
        o.order_number,
        localized(o.customer.name_ar, o.customer.name, en),
        statusLabels[o.status]?.[en ? 1 : 0] ?? o.status,
        stageLabels[o.current_stage]?.[en ? 1 : 0] ?? o.current_stage,
        `${formatNumber(o.planned_kg)} kg`,
        `${formatNumber(o.film_kg)} kg`,
        o.has_printed_items ? `${formatNumber(o.printed_kg)} kg (${o.print_pct}%)` : "—",
        `${formatNumber(o.cut_net_kg)} kg`,
        `${formatNumber(o.delivered_kg)} kg`,
        `${formatNumber(o.remaining_kg)} kg`,
        o.due_date || "—",
      ]),
    });
  };

  const filteredRolls = useMemo(() => {
    const rolls = detail?.rolls ?? [];
    const q = rollSearch.trim().toLowerCase();
    return rolls.filter(r => {
      if (rollStageFilter && r.stage !== rollStageFilter) return false;
      if (q) {
        const hay = `${r.roll_number} ${r.production_order_number} ${r.film_machine} ${r.print_machine ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [detail, rollSearch, rollStageFilter]);

  const handlePrintTrackedOrder = () => {
    if (!trackedSummary || !detail) return;
    const targetRolls = selectedRollIds.size > 0
      ? filteredRolls.filter(r => selectedRollIds.has(r.id))
      : filteredRolls;
    void printPlanningTable({
      title: `${t("تقرير متابعة الطلبية", "Order Tracking Report")} — ${trackedSummary.order_number}`,
      subtitle: `${t("العميل", "Customer")}: ${localized(trackedSummary.customer.name_ar, trackedSummary.customer.name, en)} · ${t("الحالة", "Status")}: ${statusLabels[trackedSummary.status]?.[en ? 1 : 0] ?? trackedSummary.status}`,
      language: en ? "en" : "ar",
      orientation: "landscape",
      summary: [
        { label: t("المخطط", "Planned"), value: `${formatNumber(trackedSummary.planned_kg)} kg` },
        { label: t("الفيلم", "Film"), value: `${formatNumber(trackedSummary.film_kg)} kg (${trackedSummary.film_pct}%)` },
        { label: t("المطبوع", "Printed"), value: trackedSummary.has_printed_items ? `${formatNumber(trackedSummary.printed_kg)} kg (${trackedSummary.print_pct}%)` : "—" },
        { label: t("المسلّم / المتبقي", "Delivered / Remaining"), value: `${formatNumber(trackedSummary.delivered_kg)} / ${formatNumber(trackedSummary.remaining_kg)} kg` },
      ],
      columns: [
        { label: t("رقم الرول", "Roll #"), mono: true },
        { label: t("أمر الإنتاج", "PO #"), mono: true },
        { label: t("المرحلة", "Stage") },
        { label: t("وزن الفيلم", "Film kg"), align: "end", mono: true },
        { label: t("الطباعة", "Printed") },
        { label: t("صافي القص", "Cut net"), align: "end", mono: true },
        { label: t("الهالك", "Waste"), align: "end", mono: true },
        { label: t("التاريخ", "Date") },
      ],
      rows: targetRolls.map(r => [
        r.roll_number,
        r.production_order_number,
        r.stage === "done" ? t("مكتمل", "Done") : r.stage === "printing" ? t("طباعة", "Printing") : t("فيلم", "Film"),
        `${formatNumber(r.weight_kg)} kg`,
        r.printed_at ? `${t("مطبوع", "Printed")} (${r.print_machine || "—"})` : t("غير مطبوع", "Not printed"),
        r.net_weight_kg != null ? `${formatNumber(r.net_weight_kg)} kg` : "—",
        `${formatNumber(r.waste_kg)} kg`,
        formatDate(r.created_at, en, true),
      ]),
    });
  };

  const filteredCustomers = useMemo(() => {
    const q = customerSearch.trim().toLowerCase();
    return customers.filter(c => {
      if (!q) return true;
      return `${c.id} ${c.name_ar ?? ""} ${c.name} ${c.phone ?? ""} ${c.city ?? ""}`.toLowerCase().includes(q);
    });
  }, [customers, customerSearch]);

  const handlePrintCustomers = () => {
    const target = selectedCustomerIds.size > 0
      ? filteredCustomers.filter(c => selectedCustomerIds.has(c.id))
      : filteredCustomers;
    void printPlanningTable({
      title: t("قائمة عملائي — المناديب", "My Assigned Customers"),
      subtitle: `${t("عدد العملاء", "Customers")}: ${formatNumber(target.length)}`,
      language: en ? "en" : "ar",
      orientation: "portrait",
      columns: [
        { label: t("المعرّف", "ID"), mono: true },
        { label: t("اسم العميل", "Customer") },
        { label: t("المدينة", "City") },
        { label: t("الهاتف", "Phone"), mono: true },
        { label: t("الطلبات النشطة", "Active"), align: "center", mono: true },
        { label: t("إجمالي الطلبات", "Total"), align: "center", mono: true },
        { label: t("إجمالي الكمية", "Total kg"), align: "end", mono: true },
      ],
      rows: target.map(c => [
        c.id,
        localized(c.name_ar, c.name, en),
        c.city || "—",
        c.phone || "—",
        formatNumber(c.active_orders),
        formatNumber(c.total_orders),
        `${formatNumber(c.total_planned_kg)} kg`,
      ]),
    });
  };

  const dueBadge = (o: MyOrderSummary) => {
    if (!o.due_date) return null;
    if (o.status === "delivered" || o.status === "completed") {
      return <span className="mo-due-pill done"><CheckCircle2 size={12} aria-hidden="true" />{o.due_date}</span>;
    }
    if (o.is_overdue) {
      return (
        <span className="mo-due-pill overdue" title={t("تجاوز موعد التسليم المتوقع", "Past expected delivery date")}>
          <AlertTriangle size={12} aria-hidden="true" />
          {t("متأخر", "Overdue")} ({formatNumber(Math.abs(o.days_remaining ?? 0))} {t("ي", "d")})
        </span>
      );
    }
    if (o.days_remaining !== null && o.days_remaining <= 3) {
      return (
        <span className="mo-due-pill soon" title={t("موعد التسليم قريب", "Delivery due soon")}>
          <Clock size={12} aria-hidden="true" />
          {o.days_remaining === 0 ? t("التسليم اليوم", "Due today") : `${t("متبقي", "In")} ${formatNumber(o.days_remaining)} ${t("ي", "d")}`}
        </span>
      );
    }
    return <span className="mo-due-pill"><Clock size={12} aria-hidden="true" />{o.due_date}</span>;
  };

  const stepperSteps = (o: MyOrderSummary) => [
    { key: "created", label: t("إنشاء الطلب", "Created"), done: true, pct: 100 },
    { key: "film", label: t("الفيلم", "Film"), done: o.film_pct >= 95, active: o.film_kg > 0 && o.film_pct < 95, pct: o.film_pct },
    ...(o.has_printed_items
      ? [{ key: "printing", label: t("الطباعة", "Printing"), done: o.print_pct >= 95, active: o.printed_kg > 0 && o.print_pct < 95, pct: o.print_pct }]
      : []),
    { key: "cutting", label: t("القص", "Cutting"), done: o.cut_pct >= 90, active: o.cut_net_kg > 0 && o.cut_pct < 90, pct: o.cut_pct },
    { key: "warehouse", label: t("المستودع", "Warehouse"), done: o.received_kg >= o.planned_kg && o.planned_kg > 0, active: o.received_kg > 0, pct: o.planned_kg > 0 ? Math.min(100, Math.round((o.received_kg / o.planned_kg) * 100)) : 0 },
    { key: "delivered", label: t("التسليم", "Delivered"), done: o.status === "delivered" || o.delivery_pct >= 98, active: o.delivered_kg > 0 && o.delivery_pct < 98, pct: o.delivery_pct },
  ];

  return (
    <div className="my-orders-page" dir={en ? "ltr" : "rtl"}>
      {/* Header */}
      <header className="mo-header">
        <div>
          <div className="mo-kicker" lang="en">MPBF / SALES REPRESENTATIVE PORTAL</div>
          <h1>{t("طلباتي", "My Orders")}</h1>
          <p>{t("بوابة المناديب لمتابعة حالة الطلبات، الكميات المطبوعة والمتبقية، ومواعيد التسليم وسجل كل طلبية.", "Sales representative portal to track order status, printed & remaining quantities, deliveries, and full order history.")}</p>
        </div>
        <div className="mo-header-controls">
          {overview?.can_switch_rep && (
            <select
              className="mo-rep-select"
              value={scope === "rep" ? `rep:${repId}` : scope}
              onChange={e => {
                const val = e.target.value;
                if (val === "mine" || val === "all") { setScope(val); setRepId(""); }
                else if (val.startsWith("rep:")) { setScope("rep"); setRepId(val.slice(4)); }
              }}
              aria-label={t("نطاق المناديب", "Representative scope")}
            >
              <option value="mine">{t("طلباتي فقط", "My orders only")}</option>
              <option value="all">{t("جميع المناديب", "All representatives")}</option>
              {overview.sales_reps.map(rep => (
                <option key={rep.id} value={`rep:${rep.id}`}>
                  {localized(rep.name_ar, rep.name, en, rep.username || `#${rep.id}`)} ({formatNumber(rep.customers_count)})
                </option>
              ))}
            </select>
          )}
          <button type="button" className="btn btn-muted mo-refresh-btn" onClick={() => void loadOverview()} disabled={loading}>
            <RefreshCw size={15} aria-hidden="true" className={loading ? "mo-spin" : undefined} />
            <span>{t("تحديث", "Refresh")}</span>
          </button>
        </div>
      </header>

      {error && <div className="error" style={{ marginBottom: 14 }}>{error}</div>}

      {/* Top KPI Strip */}
      {kpis && (
        <section className="mo-kpi-grid" aria-label={t("ملخص طلباتي", "My orders summary")}>
          <div className="mo-kpi">
            <span className="mo-kpi-label"><ClipboardList size={14} aria-hidden="true" />{t("الطلبات النشطة", "Active orders")}</span>
            <strong className="mono">{formatNumber(kpis.active_orders)}</strong>
            <small>{t("انتظار", "Waiting")}: {formatNumber(kpis.waiting_orders)} · {t("إنتاج", "In prod")}: {formatNumber(kpis.in_production_orders)}</small>
          </div>
          <div className="mo-kpi mo-kpi-print">
            <span className="mo-kpi-label"><Printer size={14} aria-hidden="true" />{t("الكمية المطبوعة", "Printed quantity")}</span>
            <strong className="mono">{formatNumber(kpis.total_printed_kg)} kg</strong>
            <small>
              {kpis.total_printed_target_kg > 0
                ? `${t("من أصل", "of")} ${formatNumber(kpis.total_printed_target_kg)} kg (${Math.min(100, Math.round((kpis.total_printed_kg / kpis.total_printed_target_kg) * 100))}%)`
                : t("للطلبات النشطة", "For active orders")}
            </small>
          </div>
          <div className="mo-kpi">
            <span className="mo-kpi-label"><Layers size={14} aria-hidden="true" />{t("الكمية المتبقية", "Remaining quantity")}</span>
            <strong className="mono">{formatNumber(kpis.total_remaining_kg)} kg</strong>
            <small>{t("المسلّم", "Delivered")}: {formatNumber(kpis.total_delivered_kg)} kg</small>
          </div>
          <div className="mo-kpi mo-kpi-ready">
            <span className="mo-kpi-label"><PackageCheck size={14} aria-hidden="true" />{t("جاهز للتسليم", "Ready to deliver")}</span>
            <strong className="mono">{formatNumber(kpis.ready_for_delivery_orders)}</strong>
            <small>{t("طلب له رصيد بالمستودع", "Orders with warehouse stock")}</small>
          </div>
          <div className={`mo-kpi${kpis.overdue_orders > 0 ? " mo-kpi-danger" : ""}`}>
            <span className="mo-kpi-label"><AlertTriangle size={14} aria-hidden="true" />{t("طلبات متأخرة", "Overdue orders")}</span>
            <strong className="mono">{formatNumber(kpis.overdue_orders)}</strong>
            <small>{t("عملائي", "My customers")}: {formatNumber(kpis.customers_count)}</small>
          </div>
        </section>
      )}

      {/* Navigation Tabs */}
      <nav className="mo-tabs" aria-label={t("تبويبات طلباتي", "My Orders tabs")}>
        <button type="button" className={tab === "active" ? "active" : ""} onClick={() => setTab("active")}>
          <ClipboardList size={15} aria-hidden="true" />
          <span>{t("طلباتي النشطة", "Active orders")}</span>
          {kpis && <b className="mo-tab-badge">{formatNumber(kpis.active_orders)}</b>}
        </button>
        <button type="button" className={tab === "tracker" ? "active" : ""} onClick={() => setTab("tracker")}>
          <Activity size={15} aria-hidden="true" />
          <span>{t("أداة متابعة الطلبية", "Order Live Tracker")}</span>
        </button>
        <button type="button" className={tab === "deliveries" ? "active" : ""} onClick={() => setTab("deliveries")}>
          <Truck size={15} aria-hidden="true" />
          <span>{t("التسليمات والمتبقي", "Deliveries & Remaining")}</span>
          {kpis && kpis.ready_for_delivery_orders > 0 && <b className="mo-tab-badge ready">{formatNumber(kpis.ready_for_delivery_orders)}</b>}
        </button>
        <button type="button" className={tab === "customers" ? "active" : ""} onClick={() => setTab("customers")}>
          <Users size={15} aria-hidden="true" />
          <span>{t("عملائي", "My Customers")}</span>
          {kpis && <b className="mo-tab-badge">{formatNumber(kpis.customers_count)}</b>}
        </button>
        <button type="button" className={tab === "archive" ? "active" : ""} onClick={() => setTab("archive")}>
          <Archive size={15} aria-hidden="true" />
          <span>{t("سجل الطلبات", "Orders History")}</span>
          {kpis && <b className="mo-tab-badge">{formatNumber(kpis.delivered_orders)}</b>}
        </button>
      </nav>

      {/* TAB 1 / 3 / 5: Active Orders, Deliveries & Remaining, Archive */}
      {(tab === "active" || tab === "deliveries" || tab === "archive") && (
        <section className="mo-section">
          <div className="mo-toolbar">
            <div className="mo-filter-row">
              <div className="mo-search">
                <Search size={15} aria-hidden="true" />
                <input
                  type="search"
                  value={searchQuery}
                  maxLength={120}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder={t("بحث برقم الطلب، العميل، الصنف أو أمر الإنتاج…", "Search order #, customer, product or PO…")}
                  aria-label={t("بحث في الطلبات", "Search orders")}
                />
              </div>
              <select value={customerFilter} onChange={e => setCustomerFilter(e.target.value)} aria-label={t("العميل", "Customer")}>
                <option value="">{t("كل العملاء", "All customers")}</option>
                {uniqueCustomersInOrders.map(([id, label]) => (
                  <option key={id} value={id}>{label}</option>
                ))}
              </select>
              {tab === "active" && (
                <select value={stageFilter} onChange={e => setStageFilter(e.target.value)} aria-label={t("المرحلة الحالية", "Current stage")}>
                  <option value="">{t("كل المراحل", "All stages")}</option>
                  <option value="waiting">{stageLabels.waiting[en ? 1 : 0]}</option>
                  <option value="film">{stageLabels.film[en ? 1 : 0]}</option>
                  <option value="printing">{stageLabels.printing[en ? 1 : 0]}</option>
                  <option value="cutting">{stageLabels.cutting[en ? 1 : 0]}</option>
                  <option value="warehouse">{stageLabels.warehouse[en ? 1 : 0]}</option>
                  <option value="on_hold">{stageLabels.on_hold[en ? 1 : 0]}</option>
                </select>
              )}
              <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)} aria-label={t("الحالة", "Status")}>
                <option value="">{t("كل الحالات", "All statuses")}</option>
                {Object.entries(statusLabels)
                  .filter(([k]) => (tab === "archive" ? ARCHIVE_STATUSES.has(k) : tab === "active" ? ACTIVE_STATUSES.has(k) : true))
                  .map(([key, [ar, english]]) => (
                    <option key={key} value={key}>{en ? english : ar}</option>
                  ))}
              </select>
              <select value={sortBy} onChange={e => setSortBy(e.target.value as typeof sortBy)} aria-label={t("الترتيب", "Sort")}>
                <option value="newest">{t("الأحدث أولاً", "Newest first")}</option>
                <option value="due">{t("الأقرب للتسليم", "Soonest due")}</option>
                <option value="progress_desc">{t("الأعلى إنجازاً", "Highest progress")}</option>
                <option value="qty_desc">{t("الأكبر كمية", "Largest quantity")}</option>
              </select>
              {hasFilters && (
                <button type="button" className="btn btn-plain mo-clear" onClick={clearFilters}>
                  <FilterX size={14} aria-hidden="true" />
                  <span>{t("مسح", "Clear")}</span>
                </button>
              )}
            </div>
            <div className="mo-toolbar-right">
              {tab === "active" && (
                <div className="mo-view-toggle" role="group" aria-label={t("طريقة العرض", "View mode")}>
                  <button type="button" className={viewMode === "cards" ? "active" : ""} onClick={() => setViewMode("cards")} title={t("بطاقات متابعة", "Tracker cards")}><LayoutGrid size={14} aria-hidden="true" /><span>{t("بطاقات", "Cards")}</span></button>
                  <button type="button" className={viewMode === "table" ? "active" : ""} onClick={() => setViewMode("table")} title={t("جدول", "Table")}><Table2 size={14} aria-hidden="true" /><span>{t("جدول", "Table")}</span></button>
                </div>
              )}
              <button type="button" className="btn btn-muted mo-print-btn" onClick={handlePrintOrders} disabled={filteredOrders.length === 0}>
                <Printer size={14} aria-hidden="true" />
                <span>{selectedOrderIds.size > 0 ? `${t("طباعة المحدد", "Print selected")} (${formatNumber(selectedOrderIds.size)})` : t("طباعة A4", "Print A4")}</span>
              </button>
            </div>
          </div>

          {loading && !overview ? (
            <div className="mo-empty">{t("جارٍ تحميل الطلبات…", "Loading orders…")}</div>
          ) : filteredOrders.length === 0 ? (
            <div className="mo-empty">
              <strong>{t("لا توجد طلبات مطابقة للعرض الحالي.", "No matching orders to display.")}</strong>
              <small>{t("جرّب تغيير الفلاتر أو التبديل بين التبويبات.", "Try changing filters or switching tabs.")}</small>
            </div>
          ) : tab === "active" && viewMode === "cards" ? (
            <div className="mo-cards-grid">
              {filteredOrders.map(order => (
                <article key={order.id} className={`mo-order-card${order.is_overdue ? " is-overdue" : ""}`}>
                  <div className="mo-card-top">
                    <div>
                      <strong className="mo-order-num mono">{order.order_number}</strong>
                      <div className="mo-customer-name">{localized(order.customer.name_ar, order.customer.name, en)}</div>
                    </div>
                    <div className="mo-card-badges">
                      <span className={`mo-status-pill status-${order.status}`}>{statusLabels[order.status]?.[en ? 1 : 0] ?? order.status}</span>
                      {dueBadge(order)}
                    </div>
                  </div>

                  {/* 4-Stage Quantity Progress Grid */}
                  <div className="mo-stages-grid">
                    <div className="mo-stage-box">
                      <span>{t("الفيلم", "Film")}</span>
                      <strong className="mono">{formatNumber(order.film_kg)} kg</strong>
                      <div className="mo-bar"><div style={{ width: `${order.film_pct}%` }} /></div>
                      <small>{order.film_pct}%</small>
                    </div>
                    <div className={`mo-stage-box${order.has_printed_items ? " highlight-print" : " muted"}`}>
                      <span>{t("المطبوع", "Printed")}</span>
                      <strong className="mono">{order.has_printed_items ? `${formatNumber(order.printed_kg)} kg` : "—"}</strong>
                      <div className="mo-bar print"><div style={{ width: `${order.print_pct}%` }} /></div>
                      <small>{order.has_printed_items ? `${order.print_pct}% · ${t("متبقي", "Left")} ${formatNumber(Math.max(0, order.printed_target_kg - order.printed_kg))}` : t("غير مطبوع", "Unprinted")}</small>
                    </div>
                    <div className="mo-stage-box">
                      <span>{t("صافي القص", "Cut net")}</span>
                      <strong className="mono">{formatNumber(order.cut_net_kg)} kg</strong>
                      <div className="mo-bar cut"><div style={{ width: `${order.cut_pct}%` }} /></div>
                      <small>{order.cut_pct}% · {t("هالك", "Waste")} {formatNumber(order.waste_kg)}</small>
                    </div>
                    <div className="mo-stage-box highlight-rem">
                      <span>{t("المسلّم / المتبقي", "Deliv. / Rem.")}</span>
                      <strong className="mono">{formatNumber(order.remaining_kg)} kg</strong>
                      <div className="mo-bar deliv"><div style={{ width: `${order.delivery_pct}%` }} /></div>
                      <small>{t("مسلّم", "Deliv.")}: {formatNumber(order.delivered_kg)} · {t("بالمستودع", "Stock")}: {formatNumber(order.ready_in_warehouse_kg)}</small>
                    </div>
                  </div>

                  {/* Production Orders preview */}
                  <div className="mo-po-mini">
                    <span>{t("الأصناف", "Items")}: <b>{formatNumber(order.items_count)}</b> · {t("المخطط", "Planned")}: <b className="mono">{formatNumber(order.planned_kg)} kg</b> · {t("الرولات", "Rolls")}: <b>{formatNumber(order.rolls_count)}</b></span>
                  </div>

                  <div className="mo-card-actions">
                    <button type="button" className="btn mo-track-btn" onClick={() => openTracker(order.id)}>
                      <Activity size={14} aria-hidden="true" />
                      <span>{t("متابعة وتفاصيل الطلبية", "Live Track & History")}</span>
                    </button>
                    <Link href={`/orders/${order.id}/print`} className="btn btn-muted mo-icon-link" title={t("ورقة طباعة الطلب", "Order print sheet")}>
                      <ExternalLink size={14} aria-hidden="true" />
                    </Link>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div className="panel mo-table-panel">
              <div className="mo-table-wrap">
                <table className="mo-table">
                  <thead>
                    <tr>
                      <th className="mo-col-check">
                        <input
                          type="checkbox"
                          checked={filteredOrders.length > 0 && filteredOrders.every(o => selectedOrderIds.has(o.id))}
                          onChange={toggleSelectAllOrders}
                          aria-label={t("تحديد الكل", "Select all")}
                        />
                      </th>
                      <th>{t("الطلب", "Order")}</th>
                      <th>{t("العميل", "Customer")}</th>
                      <th>{t("الحالة والمرحلة", "Status & stage")}</th>
                      <th>{t("المخطط", "Planned")}</th>
                      <th>{t("الفيلم", "Film")}</th>
                      <th>{t("المطبوع", "Printed")}</th>
                      <th>{t("صافي القص", "Cut net")}</th>
                      <th>{t("بالمستودع", "In stock")}</th>
                      <th>{t("المسلّم", "Delivered")}</th>
                      <th>{t("المتبقي", "Remaining")}</th>
                      <th>{t("التسليم", "Due")}</th>
                      <th>{t("متابعة", "Track")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredOrders.map(o => {
                      const sel = selectedOrderIds.has(o.id);
                      return (
                        <tr key={o.id} className={sel ? "is-selected" : undefined}>
                          <td className="mo-col-check">
                            <input type="checkbox" checked={sel} onChange={() => toggleOrderRow(o.id)} aria-label={o.order_number} />
                          </td>
                          <td>
                            <div className="mo-cell-stack">
                              <strong className="mono">{o.order_number}</strong>
                              <small>{formatDate(o.created_at, en)}</small>
                            </div>
                          </td>
                          <td>{localized(o.customer.name_ar, o.customer.name, en)}</td>
                          <td>
                            <div className="mo-cell-stack">
                              <span className={`mo-status-pill status-${o.status}`}>{statusLabels[o.status]?.[en ? 1 : 0] ?? o.status}</span>
                              <small>{stageLabels[o.current_stage]?.[en ? 1 : 0] ?? o.current_stage}</small>
                            </div>
                          </td>
                          <td className="mono">{formatNumber(o.planned_kg)} kg</td>
                          <td className="mono">{formatNumber(o.film_kg)} kg <small>({o.film_pct}%)</small></td>
                          <td className="mono">
                            {o.has_printed_items ? <><b>{formatNumber(o.printed_kg)} kg</b> <small>({o.print_pct}%)</small></> : "—"}
                          </td>
                          <td className="mono">{formatNumber(o.cut_net_kg)} kg</td>
                          <td className="mono">{formatNumber(o.ready_in_warehouse_kg)} kg</td>
                          <td className="mono">{formatNumber(o.delivered_kg)} kg</td>
                          <td className="mono"><b>{formatNumber(o.remaining_kg)} kg</b></td>
                          <td>{dueBadge(o) ?? "—"}</td>
                          <td>
                            <button type="button" className="btn btn-muted mo-mini-btn" onClick={() => openTracker(o.id)} title={t("فتح أداة المتابعة الفورية", "Open Live Tracker")}>
                              <Activity size={13} aria-hidden="true" />
                              <span>{t("متابعة", "Track")}</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      )}

      {/* TAB 2: Interactive Live Order Tracker Tool */}
      {tab === "tracker" && (
        <section className="mo-section">
          <div className="mo-tracker-picker panel">
            <div className="mo-picker-inner">
              <div className="mo-picker-field">
                <label htmlFor="mo-track-select">{t("اختر الطلبية للمتابعة التفصيلية", "Select order for live tracking")}</label>
                <select
                  id="mo-track-select"
                  value={trackedOrderId ?? ""}
                  onChange={e => setTrackedOrderId(e.target.value ? Number(e.target.value) : null)}
                >
                  <option value="">{t("اختر طلبية…", "Choose an order…")}</option>
                  {allOrders.map(o => (
                    <option key={o.id} value={o.id}>
                      {o.order_number} · {localized(o.customer.name_ar, o.customer.name, en)} · {statusLabels[o.status]?.[en ? 1 : 0] ?? o.status} ({formatNumber(o.planned_kg)} kg)
                    </option>
                  ))}
                </select>
              </div>
              {trackedSummary && (
                <div className="mo-picker-actions">
                  <button type="button" className="btn btn-muted" onClick={() => trackedOrderId && void loadDetail(trackedOrderId)} disabled={detailLoading}>
                    <RefreshCw size={14} aria-hidden="true" className={detailLoading ? "mo-spin" : undefined} />
                    <span>{t("تحديث", "Refresh")}</span>
                  </button>
                  <button type="button" className="btn btn-muted" onClick={handlePrintTrackedOrder} disabled={!detail}>
                    <Printer size={14} aria-hidden="true" />
                    <span>{t("طباعة تقرير المتابعة A4", "Print Tracking A4")}</span>
                  </button>
                  <Link href={`/orders/${trackedSummary.id}/print`} className="btn btn-muted">
                    <ExternalLink size={14} aria-hidden="true" />
                    <span>{t("ورقة الطلب", "Order Sheet")}</span>
                  </Link>
                </div>
              )}
            </div>
          </div>

          {!trackedSummary ? (
            <div className="mo-empty"><strong>{t("اختر طلبية من القائمة أعلاه لعرض متابعتها التفصيلية وسجلها الكامل.", "Select an order above to inspect its live progress and full history.")}</strong></div>
          ) : (
            <>
              {/* Visual Stage Stepper */}
              <div className="panel mo-stepper-panel">
                <div className="mo-stepper-head">
                  <div>
                    <h2 className="mono">{trackedSummary.order_number}</h2>
                    <span>{localized(trackedSummary.customer.name_ar, trackedSummary.customer.name, en)} {trackedSummary.customer.phone ? `· ${trackedSummary.customer.phone}` : ""}</span>
                  </div>
                  <div className="mo-card-badges">
                    <span className={`mo-status-pill status-${trackedSummary.status}`}>{statusLabels[trackedSummary.status]?.[en ? 1 : 0] ?? trackedSummary.status}</span>
                    {dueBadge(trackedSummary)}
                  </div>
                </div>

                <div className="mo-stepper">
                  {stepperSteps(trackedSummary).map((step, idx) => (
                    <div key={step.key} className={`mo-step${step.done ? " is-done" : step.active ? " is-active" : ""}`}>
                      <div className="mo-step-dot">{step.done ? "✓" : idx + 1}</div>
                      <strong>{step.label}</strong>
                      <small className="mono">{step.pct}%</small>
                    </div>
                  ))}
                </div>

                {/* Full Quantity Breakdown Gauges */}
                <div className="mo-tracker-kpis">
                  <div className="mo-tkpi"><span>{t("الكمية المخططة", "Planned")}</span><strong className="mono">{formatNumber(trackedSummary.planned_kg)} kg</strong></div>
                  <div className="mo-tkpi"><span>{t("منتج فيلم", "Film produced")}</span><strong className="mono">{formatNumber(trackedSummary.film_kg)} kg</strong><small>{trackedSummary.film_pct}% · {formatNumber(trackedSummary.rolls_count)} {t("رول", "rolls")}</small></div>
                  <div className="mo-tkpi print">
                    <span>{t("الكمية المطبوعة", "Printed qty")}</span>
                    <strong className="mono">{trackedSummary.has_printed_items ? `${formatNumber(trackedSummary.printed_kg)} kg` : "—"}</strong>
                    <small>{trackedSummary.has_printed_items ? `${trackedSummary.print_pct}% · ${t("متبقي للطباعة", "Left to print")}: ${formatNumber(Math.max(0, trackedSummary.printed_target_kg - trackedSummary.printed_kg))} kg` : t("طلب غير مطبوع", "Unprinted order")}</small>
                  </div>
                  <div className="mo-tkpi"><span>{t("صافي القص", "Cut net")}</span><strong className="mono">{formatNumber(trackedSummary.cut_net_kg)} kg</strong><small>{t("الهالك", "Waste")}: {formatNumber(trackedSummary.waste_kg)} kg</small></div>
                  <div className="mo-tkpi"><span>{t("مستلم بالمستودع", "In warehouse")}</span><strong className="mono">{formatNumber(trackedSummary.received_kg)} kg</strong><small>{t("جاهز للتسليم", "Ready")}: {formatNumber(trackedSummary.ready_in_warehouse_kg)} kg</small></div>
                  <div className="mo-tkpi rem"><span>{t("المسلّم / المتبقي", "Delivered / Remaining")}</span><strong className="mono">{formatNumber(trackedSummary.remaining_kg)} kg</strong><small>{t("تم تسليم", "Delivered")}: {formatNumber(trackedSummary.delivered_kg)} kg ({trackedSummary.delivery_pct}%)</small></div>
                </div>
              </div>

              {/* Production Orders Breakdown */}
              <div className="panel mo-table-panel">
                <div className="panel-head">
                  <h3><Factory size={16} aria-hidden="true" /> {t("تفصيل أوامر الإنتاج داخل الطلبية", "Production Orders Breakdown")}</h3>
                  <span className="eyebrow">{formatNumber(trackedSummary.production_orders.length)} {t("أصناف", "items")}</span>
                </div>
                <div className="mo-table-wrap">
                  <table className="mo-table mo-po-table">
                    <thead>
                      <tr>
                        <th><span className="mo-th-inner"><ClipboardList size={13} aria-hidden="true" />{t("أمر الإنتاج", "PO #")}</span></th>
                        <th className="mo-col-product"><span className="mo-th-inner"><Factory size={13} aria-hidden="true" />{t("المنتج", "Product")}</span></th>
                        <th><span className="mo-th-inner"><Activity size={13} aria-hidden="true" />{t("الحالة", "Status")}</span></th>
                        <th><span className="mo-th-inner"><PackageCheck size={13} aria-hidden="true" />{t("المطلوب", "Requested")}</span></th>
                        <th className="mo-th-film"><span className="mo-th-inner"><Layers size={13} aria-hidden="true" />{t("الفيلم", "Film")}</span></th>
                        <th className="mo-th-print"><span className="mo-th-inner"><Printer size={13} aria-hidden="true" />{t("المطبوع", "Printed")}</span></th>
                        <th className="mo-th-cut"><span className="mo-th-inner"><Scissors size={13} aria-hidden="true" />{t("صافي القص", "Cut net")}</span></th>
                        <th className="mo-th-deliv"><span className="mo-th-inner"><Truck size={13} aria-hidden="true" />{t("المسلّم", "Delivered")}</span></th>
                        <th className="mo-th-rem"><span className="mo-th-inner"><Clock size={13} aria-hidden="true" />{t("المتبقي", "Remaining")}</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {trackedSummary.production_orders.map(po => {
                        const stageKey = po.stage || "pending";
                        const colorLabel = po.color ? localized(po.color.name_ar, po.color.name, en) : "";
                        const requestedKg = po.requested_kg ?? po.planned_kg;
                        return (
                          <tr key={po.id}>
                            <td className="mono"><strong className="mo-po-num">{po.production_order_number}</strong></td>
                            <td className="mo-col-product">
                              <div className="mo-po-product">
                                <strong className="mo-po-product-name">{localized(po.product_name_ar, po.product_name, en)}</strong>
                                <div className="mo-po-product-meta">
                                  {po.color && (
                                    <span className="mo-po-chip" title={t("اللون", "Color")}>
                                      <MasterBatchSwatch color={po.color} size={14} label={colorLabel || t("اللون", "Color")} />
                                      <span>{colorLabel || "—"}</span>
                                    </span>
                                  )}
                                  <span className="mo-po-chip mo-po-chip-punch" title={t("التخريم", "Punching")}>
                                    <PunchingIcon type={po.punching} />
                                    {po.punching && po.punching !== "بدون" && <span>{po.punching}</span>}
                                  </span>
                                </div>
                              </div>
                            </td>
                            <td>
                              <div className="mo-cell-stack mo-cell-center">
                                <span className={`mo-stage-pill stage-${stageKey}`}>
                                  {stageKey === "done" || stageKey === "completed"
                                    ? <CheckCircle2 size={12} aria-hidden="true" />
                                    : stageKey === "printing"
                                      ? <Printer size={12} aria-hidden="true" />
                                      : stageKey === "cutting"
                                        ? <Scissors size={12} aria-hidden="true" />
                                        : stageKey === "film"
                                          ? <Layers size={12} aria-hidden="true" />
                                          : <Clock size={12} aria-hidden="true" />}
                                  <span>{stageLabels[stageKey]?.[en ? 1 : 0] ?? stageKey}</span>
                                </span>
                                {po.queue_summary && <small className="mono">{po.queue_summary}</small>}
                              </div>
                            </td>
                            <td className="mono mo-qty-req"><strong>{formatNumber(requestedKg)} kg</strong></td>
                            <td className={`mono ${po.film_kg > 0 ? "mo-qty-film" : "mo-qty-zero"}`}>{formatNumber(po.film_kg)} kg</td>
                            <td className={`mono ${po.is_printed && po.printed_kg > 0 ? "mo-qty-print" : "mo-qty-zero"}`}>{po.is_printed ? `${formatNumber(po.printed_kg)} kg` : "—"}</td>
                            <td className={`mono ${po.cut_net_kg > 0 ? "mo-qty-cut" : "mo-qty-zero"}`}>{formatNumber(po.cut_net_kg)} kg</td>
                            <td className={`mono ${po.delivered_kg > 0 ? "mo-qty-deliv" : "mo-qty-zero"}`}>{formatNumber(po.delivered_kg)} kg</td>
                            <td className={`mono ${po.remaining_kg > 0 ? "mo-qty-rem" : "mo-qty-done"}`}><b>{formatNumber(po.remaining_kg)} kg</b></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {detailError && <div className="error">{detailError}</div>}
              {detailLoading && !detail ? (
                <div className="mo-empty">{t("جارٍ تحميل الرولات والسجل الزمني…", "Loading rolls and timeline…")}</div>
              ) : detail && (
                <div className="mo-detail-split">
                  {/* Rolls Table */}
                  <div className="panel mo-table-panel">
                    <div className="panel-head">
                      <h3>{t("سجل رولات الطلبية", "Order Rolls Log")}</h3>
                      <div className="mo-inline-filters">
                        <input
                          type="search"
                          value={rollSearch}
                          onChange={e => setRollSearch(e.target.value)}
                          placeholder={t("بحث برقم الرول…", "Search roll #…")}
                          className="mo-mini-input"
                        />
                        <select value={rollStageFilter} onChange={e => setRollStageFilter(e.target.value)} className="mo-mini-select">
                          <option value="">{t("كل المراحل", "All stages")}</option>
                          <option value="film">{t("فيلم", "Film")}</option>
                          <option value="printing">{t("طباعة", "Printing")}</option>
                          <option value="done">{t("مكتمل", "Done")}</option>
                        </select>
                      </div>
                    </div>
                    <div className="mo-table-wrap mo-rolls-scroll">
                      <table className="mo-table">
                        <thead>
                          <tr>
                            <th className="mo-col-check">
                              <input
                                type="checkbox"
                                checked={filteredRolls.length > 0 && filteredRolls.every(r => selectedRollIds.has(r.id))}
                                onChange={() => {
                                  if (filteredRolls.every(r => selectedRollIds.has(r.id))) setSelectedRollIds(new Set());
                                  else setSelectedRollIds(new Set(filteredRolls.map(r => r.id)));
                                }}
                                aria-label={t("تحديد كل الرولات", "Select all rolls")}
                              />
                            </th>
                            <th>{t("الرول", "Roll")}</th>
                            <th>{t("الفيلم", "Film")}</th>
                            <th>{t("الطباعة", "Print")}</th>
                            <th>{t("القص / الهالك", "Cut / Waste")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredRolls.length === 0 ? (
                            <tr><td colSpan={5} className="mo-td-empty">{t("لا توجد رولات مسجلة بعد.", "No rolls recorded yet.")}</td></tr>
                          ) : filteredRolls.map(r => (
                            <tr key={r.id}>
                              <td className="mo-col-check">
                                <input
                                  type="checkbox"
                                  checked={selectedRollIds.has(r.id)}
                                  onChange={() => setSelectedRollIds(prev => { const n = new Set(prev); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n; })}
                                />
                              </td>
                              <td>
                                <div className="mo-cell-stack">
                                  <strong className="mono">{r.roll_number}</strong>
                                  <small>{r.production_order_number}</small>
                                </div>
                              </td>
                              <td className="mono">
                                <div className="mo-cell-stack">
                                  <strong>{formatNumber(r.weight_kg)} kg</strong>
                                  <small>{en ? r.film_machine_en : r.film_machine}</small>
                                </div>
                              </td>
                              <td>
                                {r.printed_at
                                  ? <span className="mo-mini-tag ok">{t("مطبوع", "Printed")}</span>
                                  : <span className="mo-mini-tag">{t("لم يُطبع", "Not printed")}</span>}
                              </td>
                              <td className="mono">
                                {r.net_weight_kg != null
                                  ? `${formatNumber(r.net_weight_kg)} / ${formatNumber(r.waste_kg)} kg`
                                  : "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Chronological Order History Timeline */}
                  <div className="panel mo-timeline-panel">
                    <div className="panel-head">
                      <h3><Clock size={16} aria-hidden="true" /> {t("السجل الزمني الكامل للطلبية", "Complete Order Timeline")}</h3>
                      <span className="eyebrow">{formatNumber(detail.timeline.length)} {t("حدث", "events")}</span>
                    </div>
                    <div className="mo-timeline-list">
                      {detail.timeline.map(ev => (
                        <div key={ev.id} className={`mo-tl-item kind-${ev.kind}`}>
                          <span className="mo-tl-dot" aria-hidden="true" />
                          <div className="mo-tl-body">
                            <strong>{en ? ev.title_en : ev.title_ar}</strong>
                            <small>{en ? ev.detail_en : ev.detail_ar}</small>
                            <time>{formatDate(ev.timestamp, en, true)}</time>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Receipts & Deliveries Vouchers */}
              {detail && (detail.receipts.length > 0 || detail.deliveries.length > 0) && (
                <div className="panel mo-vouchers-panel">
                  <div className="panel-head">
                    <h3><Truck size={16} aria-hidden="true" /> {t("سندات الاستلام والتسليم للطلبية", "Receipts & Deliveries Vouchers")}</h3>
                  </div>
                  <div className="mo-vouchers-grid">
                    <div>
                      <h4>{t("سندات الاستلام بالمستودع", "Warehouse Receipts")} ({formatNumber(detail.receipts.length)})</h4>
                      {detail.receipts.length === 0 ? <p className="mo-muted">{t("لا توجد سندات استلام.", "No receipts yet.")}</p> : (
                        <ul className="mo-voucher-list">
                          {detail.receipts.map(r => (
                            <li key={`${r.id}-${r.production_order_number}`}>
                              <strong className="mono">{r.voucher_number}</strong>
                              <span>{r.production_order_number}</span>
                              <b className="mono">{formatNumber(r.quantity_kg)} kg</b>
                              <small>{formatDate(r.created_at, en, true)}</small>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <div>
                      <h4>{t("سندات تسليم العميل", "Customer Deliveries")} ({formatNumber(detail.deliveries.length)})</h4>
                      {detail.deliveries.length === 0 ? <p className="mo-muted">{t("لا توجد سندات تسليم بعد.", "No deliveries yet.")}</p> : (
                        <ul className="mo-voucher-list">
                          {detail.deliveries.map(d => (
                            <li key={`${d.id}-${d.production_order_number}`}>
                              <strong className="mono">{d.voucher_number}</strong>
                              <span>{d.production_order_number}</span>
                              <b className="mono">{formatNumber(d.quantity_kg)} kg</b>
                              <small>{formatDate(d.created_at, en, true)}</small>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {/* TAB 4: My Customers */}
      {tab === "customers" && (
        <section className="mo-section">
          <div className="mo-toolbar">
            <div className="mo-filter-row">
              <div className="mo-search">
                <Search size={15} aria-hidden="true" />
                <input
                  type="search"
                  value={customerSearch}
                  maxLength={100}
                  onChange={e => setCustomerSearch(e.target.value)}
                  placeholder={t("بحث باسم العميل، المعرّف، المدينة أو الهاتف…", "Search customer name, ID, city or phone…")}
                />
              </div>
            </div>
            <button type="button" className="btn btn-muted mo-print-btn" onClick={handlePrintCustomers} disabled={filteredCustomers.length === 0}>
              <Printer size={14} aria-hidden="true" />
              <span>{selectedCustomerIds.size > 0 ? `${t("طباعة المحدد", "Print selected")} (${formatNumber(selectedCustomerIds.size)})` : t("طباعة A4", "Print A4")}</span>
            </button>
          </div>
          <div className="panel mo-table-panel">
            <div className="mo-table-wrap">
              <table className="mo-table">
                <thead>
                  <tr>
                    <th className="mo-col-check">
                      <input
                        type="checkbox"
                        checked={filteredCustomers.length > 0 && filteredCustomers.every(c => selectedCustomerIds.has(c.id))}
                        onChange={() => {
                          if (filteredCustomers.every(c => selectedCustomerIds.has(c.id))) setSelectedCustomerIds(new Set());
                          else setSelectedCustomerIds(new Set(filteredCustomers.map(c => c.id)));
                        }}
                      />
                    </th>
                    <th>{t("العميل", "Customer")}</th>
                    <th>{t("المدينة", "City")}</th>
                    <th>{t("الهاتف", "Phone")}</th>
                    <th>{t("الطلبات النشطة", "Active")}</th>
                    <th>{t("إجمالي الطلبات", "Total orders")}</th>
                    <th>{t("إجمالي الكمية", "Total kg")}</th>
                    <th>{t("إجراء", "Action")}</th>
                  </tr>
                </thead>
                <tbody>
                  {customersLoading ? (
                    <tr><td colSpan={8} className="mo-td-empty">{t("جارٍ تحميل العملاء…", "Loading customers…")}</td></tr>
                  ) : filteredCustomers.length === 0 ? (
                    <tr><td colSpan={8} className="mo-td-empty">{t("لا يوجد عملاء مرتبطون بهذا المندوب.", "No customers assigned to this representative.")}</td></tr>
                  ) : filteredCustomers.map(c => (
                    <tr key={c.id}>
                      <td className="mo-col-check">
                        <input
                          type="checkbox"
                          checked={selectedCustomerIds.has(c.id)}
                          onChange={() => setSelectedCustomerIds(prev => { const n = new Set(prev); if (n.has(c.id)) n.delete(c.id); else n.add(c.id); return n; })}
                        />
                      </td>
                      <td>
                        <div className="mo-cell-stack">
                          <strong>{localized(c.name_ar, c.name, en)}</strong>
                          <small className="mono">{c.id}</small>
                        </div>
                      </td>
                      <td>{c.city || "—"}</td>
                      <td className="mono">{c.phone || "—"}</td>
                      <td className="mono"><b>{formatNumber(c.active_orders)}</b></td>
                      <td className="mono">{formatNumber(c.total_orders)}</td>
                      <td className="mono">{formatNumber(c.total_planned_kg)} kg</td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-muted mo-mini-btn"
                          onClick={() => { setCustomerFilter(c.id); setTab("active"); }}
                        >
                          <ClipboardList size={13} aria-hidden="true" />
                          <span>{t("عرض الطلبات", "View orders")}</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
