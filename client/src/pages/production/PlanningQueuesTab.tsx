import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Cpu,
  FilterX,
  Layers,
  ListOrdered,
  Plus,
  Printer,
  RotateCw,
  Search,
  Trash2,
} from "lucide-react";

import {
  hasProductionPermission,
  machineStage,
  type ProductionMachine,
  type ProductionOrderRecord,
  type ProductionQueue,
  type ProductionStage,
  type ProductionState,
  type ProductionUser,
} from "../../../../shared/production";
import { formatNumber } from "../../lib/format-number";
import { printPlanningTable } from "../../lib/planning-print";
import { confirmedProductionRejection, productionApi } from "../../lib/production-api";

const unstartableProductionStatuses = new Set(["completed", "cancelled", "archived"]);
const executableOrder = (status: string) => ["for_production", "in_production"].includes(status);
const activeMachine = (machine: ProductionMachine) => !["inactive", "maintenance", "down"].includes(String(machine.status).toLowerCase());

const isArabicText = (value: string) => /[\u0600-\u06ff]/.test(value);
const localized = (ar: string | null | undefined, en: string | null | undefined, language: string, fallback = "—") => {
  const a = (ar ?? "").trim();
  const e = (en ?? "").trim();
  const safeEn = e && !isArabicText(e) ? e : "";
  return language === "en" ? safeEn || fallback : a || safeEn || fallback;
};
const machineLabel = (machine: ProductionMachine | undefined, language: string) =>
  machine ? localized(machine.name_ar, machine.name, language, machine.id) : "—";

const stageCopy: Record<ProductionStage, [string, string]> = {
  film: ["الفيلم", "Film"],
  printing: ["الطباعة", "Printing"],
  cutting: ["القص", "Cutting"],
};

const statusCopy: Record<string, [string, string]> = {
  pending: ["قيد الانتظار", "Pending"],
  active: ["نشط", "Active"],
  in_production: ["قيد الإنتاج", "In production"],
  completed: ["مكتمل", "Completed"],
  cancelled: ["ملغي", "Cancelled"],
  archived: ["مؤرشف", "Archived"],
};

const statusLabel = (status: string | null | undefined, en: boolean) => {
  if (!status) return "—";
  return statusCopy[status]?.[en ? 1 : 0] ?? status.replaceAll("_", " ");
};

function requestId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map(b => b.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  throw new Error("Secure request ID unavailable");
}

function progressPercent(order: ProductionOrderRecord | undefined): number {
  if (!order) return 0;
  const planned = Number(order.final_quantity_kg ?? 0);
  const produced = Number(order.produced_kg ?? 0);
  if (!Number.isFinite(planned) || planned <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((produced / planned) * 100)));
}

export type PlanningQueuesTabProps = {
  state: ProductionState;
  user: ProductionUser;
  language: "ar" | "en";
  reload: () => Promise<void>;
};

export function PlanningQueuesTab({ state, user, language, reload }: PlanningQueuesTabProps) {
  const en = language === "en";
  const t = useCallback((ar: string, english: string) => (en ? english : ar), [en]);
  const canManage = hasProductionPermission(user, "manage_production") || user.permissions.includes("manage_planning");

  // Assignment form state
  const [queueStage, setQueueStage] = useState<ProductionStage>("film");
  const [queueMachine, setQueueMachine] = useState("");
  const [queueOrder, setQueueOrder] = useState("");
  const [unassignedOnly, setUnassignedOnly] = useState(true);

  // Table filter & selection state
  const [stageFilter, setStageFilter] = useState<"" | ProductionStage>("");
  const [machineFilter, setMachineFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());

  // Idempotent write state
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const savingRef = useRef(false);
  const queueDraft = useRef("");
  queueDraft.current = JSON.stringify({ queueOrder, queueStage, queueMachine });
  const lastOp = useRef<{ fingerprint: string; reqId: string; run: (id: string) => Promise<unknown>; onSuccess?: () => void } | null>(null);

  const perform = useCallback(async (payload: unknown, run: (id: string) => Promise<unknown>, onSuccess?: () => void) => {
    if (savingRef.current) return;
    const fingerprint = JSON.stringify(payload);
    const reqId = lastOp.current?.fingerprint === fingerprint ? lastOp.current.reqId : requestId();
    lastOp.current = { fingerprint, reqId, run, onSuccess };
    savingRef.current = true;
    setSaving(true);
    setError("");
    setSuccess("");
    try {
      await run(reqId);
      lastOp.current = null;
      await reload();
      setSuccess(en ? "Queue updated." : "تم تحديث الطابور بنجاح.");
      onSuccess?.();
    } catch (cause) {
      if (confirmedProductionRejection(cause)) lastOp.current = null;
      setError(cause instanceof Error ? cause.message : (en ? "Operation failed." : "تعذر تنفيذ العملية."));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [en, reload]);

  const retryLast = () => {
    const op = lastOp.current;
    if (!op) return;
    void perform(JSON.parse(op.fingerprint), op.run, op.onSuccess);
  };

  const machineById = useMemo(() => new Map(state.machines.map(m => [m.id, m])), [state.machines]);
  const orderById = useMemo(() => new Map(state.orders.map(o => [o.id, o])), [state.orders]);

  const stageMachines = useMemo(
    () => state.machines.filter(m => activeMachine(m) && machineStage(m.type) === queueStage),
    [state.machines, queueStage],
  );

  useEffect(() => {
    if (!stageMachines.some(m => m.id === queueMachine)) {
      setQueueMachine(stageMachines[0]?.id ?? "");
    }
  }, [stageMachines, queueMachine]);

  const assignableOrders = useMemo(
    () => state.orders.filter(o => executableOrder(o.order_status) && !unstartableProductionStatuses.has(o.status)),
    [state.orders],
  );

  const queuedOrderIdsForStage = useMemo(() => {
    const set = new Set<number>();
    for (const q of state.queues) {
      if (q.stage === queueStage) set.add(q.production_order_id);
    }
    return set;
  }, [state.queues, queueStage]);

  const unassignedForStage = useMemo(
    () => assignableOrders.filter(o => !queuedOrderIdsForStage.has(o.id)),
    [assignableOrders, queuedOrderIdsForStage],
  );

  const dropdownOrders = unassignedOnly ? unassignedForStage : assignableOrders;

  // Stage counts
  const stageCounts = useMemo(() => {
    const counts: Record<ProductionStage, number> = { film: 0, printing: 0, cutting: 0 };
    for (const q of state.queues) counts[q.stage] = (counts[q.stage] ?? 0) + 1;
    return counts;
  }, [state.queues]);

  // Machine load cards (active machines for current stageFilter or all stages)
  const machineLoads = useMemo(() => {
    const active = state.machines.filter(m => {
      const st = machineStage(m.type);
      if (!st || !activeMachine(m)) return false;
      return !stageFilter || st === stageFilter;
    });
    const byMachine = new Map<string, { count: number; totalKg: number; remainingKg: number }>();
    for (const q of state.queues) {
      const order = orderById.get(q.production_order_id);
      const planned = Number(order?.final_quantity_kg ?? 0);
      const produced = Number(order?.produced_kg ?? 0);
      const rem = Math.max(0, planned - produced);
      const entry = byMachine.get(q.machine_id) ?? { count: 0, totalKg: 0, remainingKg: 0 };
      entry.count += 1;
      entry.totalKg += Number.isFinite(planned) ? planned : 0;
      entry.remainingKg += Number.isFinite(rem) ? rem : 0;
      byMachine.set(q.machine_id, entry);
    }
    const list = active.map(machine => {
      const load = byMachine.get(machine.id) ?? { count: 0, totalKg: 0, remainingKg: 0 };
      return {
        machine,
        stage: machineStage(machine.type) as ProductionStage,
        ...load,
      };
    });
    const maxKg = Math.max(1, ...list.map(item => item.totalKg));
    return list.map(item => ({
      ...item,
      loadPct: Math.min(100, Math.round((item.totalKg / maxKg) * 100)),
    }));
  }, [state.machines, state.queues, orderById, stageFilter]);

  // Overall KPIs
  const kpis = useMemo(() => {
    const totalQueuedKg = state.queues.reduce((sum, q) => {
      const order = orderById.get(q.production_order_id);
      const kg = Number(order?.final_quantity_kg ?? 0);
      return sum + (Number.isFinite(kg) ? kg : 0);
    }, 0);
    const activeMachinesAll = state.machines.filter(m => activeMachine(m) && machineStage(m.type) !== null);
    const busyMachineIds = new Set(state.queues.map(q => q.machine_id));
    const anyQueuedOrders = new Set(state.queues.map(q => q.production_order_id));
    const unassignedTotal = assignableOrders.filter(o => !anyQueuedOrders.has(o.id)).length;
    return {
      entries: state.queues.length,
      unassignedTotal,
      totalQueuedKg,
      busyMachines: busyMachineIds.size,
      totalActiveMachines: activeMachinesAll.length,
    };
  }, [state.queues, state.machines, orderById, assignableOrders]);

  // Filtered & sorted queue rows
  const filteredQueues = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...state.queues]
      .filter(entry => {
        if (stageFilter && entry.stage !== stageFilter) return false;
        if (machineFilter && entry.machine_id !== machineFilter) return false;
        const order = orderById.get(entry.production_order_id);
        if (statusFilter && order?.status !== statusFilter) return false;
        if (q) {
          const machine = machineById.get(entry.machine_id);
          const hay = [
            order?.production_order_number,
            order?.order_number,
            order?.product?.customer_name_ar,
            order?.product?.customer_name,
            order?.product?.name_ar,
            order?.product?.name,
            machine?.name_ar,
            machine?.name,
            entry.machine_id,
          ]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => a.stage.localeCompare(b.stage) || a.machine_id.localeCompare(b.machine_id) || a.position - b.position);
  }, [state.queues, stageFilter, machineFilter, statusFilter, searchQuery, orderById, machineById]);

  // Clean stale selection IDs when queues change
  useEffect(() => {
    const valid = new Set(state.queues.map(q => q.id));
    setSelectedIds(prev => {
      const next = new Set([...prev].filter(id => valid.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [state.queues]);

  const assignOrder = (orderId: number, stage: ProductionStage, machineId: string, clearSelect = false) => {
    if (!canManage || !orderId || !machineId) return;
    const position = state.queues.filter(q => q.stage === stage && q.machine_id === machineId).length + 1;
    const submitted = queueDraft.current;
    void perform(
      { op: "queue", order: orderId, stage, machine: machineId, position },
      id => productionApi.queue(orderId, stage, machineId, position, id),
      () => {
        if (clearSelect && queueDraft.current === submitted) setQueueOrder("");
      },
    );
  };

  const handleAssignSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!queueOrder || !queueMachine) return;
    assignOrder(Number(queueOrder), queueStage, queueMachine, true);
  };

  const updatePosition = (queueId: number, direction: -1 | 1) => {
    const row = state.queues.find(q => q.id === queueId);
    if (!row) return;
    const siblings = state.queues
      .filter(item => item.stage === row.stage && item.machine_id === row.machine_id)
      .sort((a, b) => a.position - b.position);
    const index = siblings.findIndex(item => item.id === queueId);
    const other = siblings[index + direction];
    if (!other) return;
    void perform(
      { op: "reorder", first: row.id, second: other.id, firstPosition: row.position, secondPosition: other.position },
      id => productionApi.reorderQueue(row.id, other.id, row.position, other.position, id),
    );
  };

  const removeQueueEntry = (queueId: number) => {
    void perform({ op: "removeQueue", id: queueId }, id => productionApi.removeQueue(queueId, id));
  };

  const toggleSelectAll = () => {
    if (filteredQueues.length > 0 && filteredQueues.every(q => selectedIds.has(q.id))) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredQueues.map(q => q.id)));
    }
  };

  const toggleRow = (id: number) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handlePrint = () => {
    const target: ProductionQueue[] = selectedIds.size > 0
      ? filteredQueues.filter(q => selectedIds.has(q.id))
      : filteredQueues;

    const totalKg = target.reduce((sum, q) => {
      const o = orderById.get(q.production_order_id);
      return sum + Number(o?.final_quantity_kg ?? 0);
    }, 0);

    void printPlanningTable({
      title: t("خطة توزيع طوابير الماكينات", "Machine Queue Distribution Plan"),
      subtitle: stageFilter
        ? `${t("المرحلة", "Stage")}: ${stageCopy[stageFilter][en ? 1 : 0]}${machineFilter ? ` · ${machineLabel(machineById.get(machineFilter), language)}` : ""}`
        : t("جميع المراحل والماكينات", "All stages and machines"),
      language,
      orientation: "landscape",
      summary: [
        { label: t("عدد الأوامر في التقرير", "Queued entries"), value: formatNumber(target.length) },
        { label: t("إجمالي الكمية المخططة", "Total planned kg"), value: `${formatNumber(totalKg)} kg` },
        { label: t("أوامر غير موزّعة", "Unassigned orders"), value: formatNumber(kpis.unassignedTotal) },
      ],
      columns: [
        { label: "#", align: "center", mono: true },
        { label: t("المرحلة", "Stage") },
        { label: t("الماكينة", "Machine") },
        { label: t("أمر الإنتاج", "Production order"), mono: true },
        { label: t("طلب العميل", "Customer order"), mono: true },
        { label: t("العميل", "Customer") },
        { label: t("المنتج", "Product") },
        { label: t("المخطط / المنتج", "Planned / Produced"), align: "end", mono: true },
        { label: t("الحالة", "Status") },
      ],
      rows: target.map(entry => {
        const order = orderById.get(entry.production_order_id);
        const machine = machineById.get(entry.machine_id);
        const pct = progressPercent(order);
        return [
          String(entry.position),
          stageCopy[entry.stage][en ? 1 : 0],
          `${machineLabel(machine, language)} (${entry.machine_id})`,
          order?.production_order_number ?? `#${entry.production_order_id}`,
          order?.order_number ?? "—",
          localized(order?.product?.customer_name_ar, order?.product?.customer_name, language),
          localized(order?.product?.name_ar, order?.product?.name, language),
          order ? `${formatNumber(Number(order.final_quantity_kg))} / ${formatNumber(Number(order.produced_kg))} kg (${pct}%)` : "—",
          statusLabel(order?.status, en),
        ];
      }),
    });
  };

  const hasFilters = Boolean(stageFilter || machineFilter || statusFilter || searchQuery.trim());
  const clearFilters = () => {
    setStageFilter("");
    setMachineFilter("");
    setStatusFilter("");
    setSearchQuery("");
  };

  const handleMachineCardClick = (machineId: string, stage: ProductionStage) => {
    if (machineFilter === machineId) {
      setMachineFilter("");
    } else {
      setMachineFilter(machineId);
      setStageFilter(stage);
      setQueueStage(stage);
      setQueueMachine(machineId);
    }
  };

  const filterMachineOptions = useMemo(
    () => state.machines.filter(m => {
      const st = machineStage(m.type);
      return st !== null && (!stageFilter || st === stageFilter);
    }),
    [state.machines, stageFilter],
  );

  return (
    <div className="plan-workspace">
      {error && (
        <div className="prod-error" role="alert">
          <AlertCircle aria-hidden="true" />
          <span>{error}</span>
          {lastOp.current && (
            <button type="button" className="prod-btn secondary" onClick={retryLast}>
              <RotateCw aria-hidden="true" />
              {t("إعادة المحاولة", "Retry")}
            </button>
          )}
        </div>
      )}
      {success && (
        <div className="prod-success" role="status">
          <CheckCircle2 aria-hidden="true" />
          <span>{success}</span>
        </div>
      )}

      {/* KPI Strip */}
      <div className="plan-kpi-grid">
        <div className="plan-kpi">
          <span className="plan-kpi-label"><ListOrdered aria-hidden="true" />{t("أوامر في الطوابير", "Queued entries")}</span>
          <strong className="prod-number">{formatNumber(kpis.entries)}</strong>
          <small>{t("فيلم", "Film")}: {formatNumber(stageCounts.film)} · {t("طباعة", "Print")}: {formatNumber(stageCounts.printing)} · {t("قص", "Cut")}: {formatNumber(stageCounts.cutting)}</small>
        </div>
        <div className={`plan-kpi${kpis.unassignedTotal > 0 ? " plan-kpi-warn" : ""}`}>
          <span className="plan-kpi-label"><Layers aria-hidden="true" />{t("بانتظار التوزيع", "Unassigned orders")}</span>
          <strong className="prod-number">{formatNumber(kpis.unassignedTotal)}</strong>
          <small>{t("أوامر قابلة للتنفيذ دون طابور", "Executable orders not queued")}</small>
        </div>
        <div className="plan-kpi">
          <span className="plan-kpi-label">{t("إجمالي الحمل المخطط", "Total queued load")}</span>
          <strong className="prod-number">{formatNumber(kpis.totalQueuedKg)} kg</strong>
          <small>{t("مجموع الأوزان الموزّعة على الطوابير", "Sum of planned queued weights")}</small>
        </div>
        <div className="plan-kpi">
          <span className="plan-kpi-label"><Cpu aria-hidden="true" />{t("الماكينات المشغولة", "Busy machines")}</span>
          <strong className="prod-number">{formatNumber(kpis.busyMachines)} / {formatNumber(kpis.totalActiveMachines)}</strong>
          <small>{t("ماكينات نشطة لديها طابور", "Active machines with queued work")}</small>
        </div>
      </div>

      {/* Stage Quick Pills */}
      <div className="plan-stage-pills" role="group" aria-label={t("تصفية حسب المرحلة", "Filter by stage")}>
        <button
          type="button"
          className={`plan-pill${stageFilter === "" ? " active" : ""}`}
          onClick={() => { setStageFilter(""); setMachineFilter(""); }}
        >
          <span>{t("كل المراحل", "All stages")}</span>
          <b className="prod-number">{formatNumber(state.queues.length)}</b>
        </button>
        {(["film", "printing", "cutting"] as ProductionStage[]).map(st => (
          <button
            key={st}
            type="button"
            className={`plan-pill stage-${st}${stageFilter === st ? " active" : ""}`}
            onClick={() => { setStageFilter(st); setMachineFilter(""); setQueueStage(st); }}
          >
            <span>{stageCopy[st][en ? 1 : 0]}</span>
            <b className="prod-number">{formatNumber(stageCounts[st])}</b>
          </button>
        ))}
      </div>

      {/* Machine Load Board */}
      <section className="prod-card plan-card">
        <div className="prod-card-head plan-card-head">
          <div>
            <h3>{t("لوحة أحمال الماكينات", "Machine Load Board")}</h3>
            <small className="plan-hint">{t("اضغط على أي ماكينة لتصفية طابورها وتحديدها للتوزيع السريع.", "Click any machine to filter its queue and select it for assignment.")}</small>
          </div>
          <span className="plan-count-badge">{formatNumber(machineLoads.length)} {t("ماكينة", "machines")}</span>
        </div>
        <div className="prod-card-body">
          {machineLoads.length > 0 ? (
            <div className="plan-machine-grid">
              {machineLoads.map(item => {
                const selected = machineFilter === item.machine.id;
                return (
                  <button
                    key={item.machine.id}
                    type="button"
                    className={`plan-machine-card stage-${item.stage}${selected ? " is-selected" : ""}${item.count === 0 ? " is-idle" : ""}`}
                    onClick={() => handleMachineCardClick(item.machine.id, item.stage)}
                    title={t("انقر لتصفية طابور هذه الماكينة", "Click to filter this machine's queue")}
                  >
                    <div className="plan-machine-top">
                      <span className={`plan-stage-dot stage-${item.stage}`} aria-hidden="true" />
                      <strong>{machineLabel(item.machine, language)}</strong>
                      <small className="prod-number">{item.machine.id}</small>
                    </div>
                    <div className="plan-machine-stats">
                      <span>{t("أوامر", "Orders")}: <b className="prod-number">{formatNumber(item.count)}</b></span>
                      <span><b className="prod-number">{formatNumber(item.totalKg)} kg</b></span>
                    </div>
                    <div className="plan-load-track" aria-hidden="true">
                      <div className="plan-load-fill" style={{ width: `${item.count > 0 ? Math.max(8, item.loadPct) : 0}%` }} />
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="plan-empty-note">{t("لا توجد ماكينات نشطة في هذه المرحلة.", "No active machines in this stage.")}</p>
          )}
        </div>
      </section>

      {/* Queue Assignment Card + Unassigned Quick-Add */}
      <section className="prod-card plan-card">
        <div className="prod-card-head plan-card-head">
          <div>
            <h3>{t("توزيع الطابور", "Queue Assignment")}</h3>
            <small className="plan-hint">{t("أضف أمراً إلى طابور ماكينة أو استخدم الإضافة السريعة من قائمة الأوامر غير الموزّعة.", "Assign an order to a machine queue or quick-add from unassigned orders below.")}</small>
          </div>
          {canManage && (
            <label className="plan-toggle-check">
              <input
                type="checkbox"
                checked={unassignedOnly}
                onChange={e => setUnassignedOnly(e.target.checked)}
              />
              <span>{t("غير الموزّعة فقط", "Unassigned only")} ({formatNumber(unassignedForStage.length)})</span>
            </label>
          )}
        </div>
        <div className="prod-card-body">
          {canManage ? (
            <>
              <form onSubmit={handleAssignSubmit} className="plan-assign-form">
                <div className="prod-field">
                  <label htmlFor="queue-stage">{t("المرحلة", "Stage")}</label>
                  <select
                    id="queue-stage"
                    value={queueStage}
                    onChange={event => setQueueStage(event.target.value as ProductionStage)}
                  >
                    <option value="film">{stageCopy.film[en ? 1 : 0]}</option>
                    <option value="printing">{stageCopy.printing[en ? 1 : 0]}</option>
                    <option value="cutting">{stageCopy.cutting[en ? 1 : 0]}</option>
                  </select>
                </div>
                <div className="prod-field">
                  <label htmlFor="queue-machine">{t("الماكينة", "Machine")}</label>
                  <select
                    id="queue-machine"
                    required
                    value={queueMachine}
                    onChange={event => setQueueMachine(event.target.value)}
                  >
                    <option value="">{t("اختر ماكينة", "Choose machine")}</option>
                    {stageMachines.map(machine => {
                      const count = state.queues.filter(q => q.stage === queueStage && q.machine_id === machine.id).length;
                      return (
                        <option key={machine.id} value={machine.id}>
                          {machineLabel(machine, language)} · {machine.id} ({count})
                        </option>
                      );
                    })}
                  </select>
                </div>
                <div className="prod-field plan-assign-order-field">
                  <label htmlFor="queue-order">{t("أمر الإنتاج", "Production order")}</label>
                  <select
                    id="queue-order"
                    required
                    value={queueOrder}
                    onChange={event => setQueueOrder(event.target.value)}
                  >
                    <option value="">{t("اختر أمراً", "Choose an order")}</option>
                    {dropdownOrders.map(order => (
                      <option key={order.id} value={order.id}>
                        {order.production_order_number} · {order.order_number} · {localized(order.product?.customer_name_ar, order.product?.customer_name, language)} · {formatNumber(Number(order.final_quantity_kg))} kg
                      </option>
                    ))}
                  </select>
                </div>
                <div className="plan-assign-submit">
                  <button className="prod-btn" type="submit" disabled={saving || !queueMachine || !queueOrder}>
                    <Plus aria-hidden="true" />
                    {t("إضافة للطابور", "Add to queue")}
                  </button>
                </div>
              </form>

              {unassignedForStage.length > 0 && queueMachine && (
                <details className="plan-backlog-drawer" open={unassignedForStage.length <= 8}>
                  <summary>
                    <span>{t("إضافة سريعة — أوامر غير موزّعة في مرحلة", "Quick add — unassigned in")} <b>{stageCopy[queueStage][en ? 1 : 0]}</b></span>
                    <span className="plan-count-badge">{formatNumber(unassignedForStage.length)}</span>
                  </summary>
                  <div className="plan-backlog-list">
                    {unassignedForStage.slice(0, 18).map(order => (
                      <div className="plan-backlog-item" key={order.id}>
                        <div className="plan-backlog-info">
                          <strong className="prod-number">{order.production_order_number}</strong>
                          <small>{order.order_number} · {localized(order.product?.customer_name_ar, order.product?.customer_name, language)} · {localized(order.product?.name_ar, order.product?.name, language)}</small>
                        </div>
                        <span className="plan-backlog-kg prod-number">{formatNumber(Number(order.final_quantity_kg))} kg</span>
                        <button
                          type="button"
                          className="prod-btn secondary plan-quick-add-btn"
                          disabled={saving}
                          onClick={() => assignOrder(order.id, queueStage, queueMachine, false)}
                          title={`${t("إضافة إلى", "Add to")} ${machineLabel(machineById.get(queueMachine), language)}`}
                        >
                          <Plus aria-hidden="true" />
                          {t("إضافة", "Add")}
                        </button>
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </>
          ) : (
            <div className="prod-muted">{t("عرض للقراءة فقط — تعديل الطابور يتطلب صلاحية إدارة الإنتاج.", "Read-only — queue updates require production management permission.")}</div>
          )}
        </div>
      </section>

      {/* Selectable, Filterable, Printable Queue Table */}
      <section className="prod-card plan-card">
        <div className="prod-card-head plan-card-head">
          <div>
            <h3>{t("جدول طوابير الماكينات", "Machine Queues Table")}</h3>
            <small className="plan-hint">
              {t("يعرض", "Showing")} {formatNumber(filteredQueues.length)} {t("من", "of")} {formatNumber(state.queues.length)}
              {selectedIds.size > 0 ? ` · ${t("محدد", "Selected")}: ${formatNumber(selectedIds.size)}` : ""}
            </small>
          </div>
          <div className="plan-head-actions">
            <button
              type="button"
              className="prod-btn secondary"
              onClick={handlePrint}
              disabled={filteredQueues.length === 0}
              title={t("طباعة تقرير A4 بشعار المصنع", "Print A4 report with factory branding")}
            >
              <Printer aria-hidden="true" />
              {selectedIds.size > 0
                ? `${t("طباعة المحدد", "Print selected")} (${formatNumber(selectedIds.size)})`
                : t("طباعة A4", "Print A4")}
            </button>
          </div>
        </div>

        <div className="prod-card-body">
          {/* Search & Dropdown Filters */}
          <div className="plan-filter-bar">
            <div className="plan-search-box">
              <Search aria-hidden="true" />
              <input
                type="search"
                value={searchQuery}
                maxLength={120}
                placeholder={t("بحث برقم الأمر، الطلب، العميل، المنتج أو الماكينة…", "Search order, customer, product or machine…")}
                onChange={e => setSearchQuery(e.target.value)}
                aria-label={t("بحث في الطوابير", "Search queues")}
              />
            </div>
            <select
              value={stageFilter}
              onChange={e => { setStageFilter(e.target.value as "" | ProductionStage); setMachineFilter(""); }}
              aria-label={t("المرحلة", "Stage")}
            >
              <option value="">{t("كل المراحل", "All stages")}</option>
              <option value="film">{stageCopy.film[en ? 1 : 0]}</option>
              <option value="printing">{stageCopy.printing[en ? 1 : 0]}</option>
              <option value="cutting">{stageCopy.cutting[en ? 1 : 0]}</option>
            </select>
            <select
              value={machineFilter}
              onChange={e => setMachineFilter(e.target.value)}
              aria-label={t("الماكينة", "Machine")}
            >
              <option value="">{t("كل الماكينات", "All machines")}</option>
              {filterMachineOptions.map(m => (
                <option key={m.id} value={m.id}>{machineLabel(m, language)} ({m.id})</option>
              ))}
            </select>
            <select
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value)}
              aria-label={t("حالة الأمر", "Order status")}
            >
              <option value="">{t("كل الحالات", "All statuses")}</option>
              <option value="pending">{statusCopy.pending[en ? 1 : 0]}</option>
              <option value="active">{statusCopy.active[en ? 1 : 0]}</option>
              <option value="in_production">{statusCopy.in_production[en ? 1 : 0]}</option>
              <option value="completed">{statusCopy.completed[en ? 1 : 0]}</option>
            </select>
            {hasFilters && (
              <button
                type="button"
                className="prod-btn quiet plan-clear-btn"
                onClick={clearFilters}
                title={t("مسح جميع الفلاتر", "Clear all filters")}
              >
                <FilterX aria-hidden="true" />
                {t("مسح", "Clear")}
              </button>
            )}
          </div>

          {filteredQueues.length > 0 ? (
            <div className="prod-table-wrap plan-table-wrap">
              <table className="prod-table plan-a4-table">
                <thead>
                  <tr>
                    <th className="plan-col-check">
                      <input
                        type="checkbox"
                        checked={filteredQueues.length > 0 && filteredQueues.every(q => selectedIds.has(q.id))}
                        onChange={toggleSelectAll}
                        aria-label={t("تحديد الكل", "Select all")}
                      />
                    </th>
                    <th className="plan-col-pos">#</th>
                    <th>{t("المرحلة", "Stage")}</th>
                    <th>{t("الماكينة", "Machine")}</th>
                    <th>{t("أمر الإنتاج", "Production order")}</th>
                    <th>{t("العميل والمنتج", "Customer & product")}</th>
                    <th>{t("الكمية والإنجاز", "Quantity & progress")}</th>
                    <th>{t("الحالة", "Status")}</th>
                    {canManage && <th className="plan-col-actions">{t("إجراءات", "Actions")}</th>}
                  </tr>
                </thead>
                <tbody>
                  {filteredQueues.map(queue => {
                    const siblings = state.queues
                      .filter(item => item.stage === queue.stage && item.machine_id === queue.machine_id)
                      .sort((a, b) => a.position - b.position);
                    const order = orderById.get(queue.production_order_id);
                    const machine = machineById.get(queue.machine_id);
                    const pct = progressPercent(order);
                    const isSelected = selectedIds.has(queue.id);
                    return (
                      <tr key={queue.id} className={isSelected ? "is-selected" : undefined}>
                        <td className="plan-col-check">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleRow(queue.id)}
                            aria-label={`${t("تحديد", "Select")} ${order?.production_order_number ?? queue.production_order_id}`}
                          />
                        </td>
                        <td className="plan-col-pos">
                          <span className="plan-pos-badge prod-number">{queue.position}</span>
                        </td>
                        <td>
                          <span className={`plan-stage-badge stage-${queue.stage}`}>
                            {stageCopy[queue.stage][en ? 1 : 0]}
                          </span>
                        </td>
                        <td>
                          <div className="plan-cell-stack">
                            <strong>{machineLabel(machine, language)}</strong>
                            <small className="prod-number">{queue.machine_id}</small>
                          </div>
                        </td>
                        <td>
                          <div className="plan-cell-stack">
                            <strong className="prod-number">{order?.production_order_number ?? `#${queue.production_order_id}`}</strong>
                            <small className="prod-number">{order?.order_number ?? "—"}</small>
                          </div>
                        </td>
                        <td>
                          <div className="plan-cell-stack">
                            <strong>{localized(order?.product?.customer_name_ar, order?.product?.customer_name, language)}</strong>
                            <small>{localized(order?.product?.name_ar, order?.product?.name, language)}</small>
                          </div>
                        </td>
                        <td>
                          {order ? (
                            <div className="plan-progress-cell">
                              <div className="plan-progress-nums prod-number">
                                <span>{formatNumber(Number(order.produced_kg))} / {formatNumber(Number(order.final_quantity_kg))} kg</span>
                                <b>{pct}%</b>
                              </div>
                              <div className="plan-progress-bar" aria-hidden="true">
                                <div style={{ width: `${pct}%` }} />
                              </div>
                            </div>
                          ) : "—"}
                        </td>
                        <td>
                          <span className={`plan-status-pill status-${order?.status ?? "unknown"}`}>
                            {statusLabel(order?.status, en)}
                          </span>
                        </td>
                        {canManage && (
                          <td className="plan-col-actions">
                            <div className="plan-icon-actions">
                              <button
                                type="button"
                                className="plan-icon-btn"
                                aria-label={t("تحريك للأعلى", "Move up")}
                                title={t("تحريك للأعلى", "Move up")}
                                disabled={saving || siblings[0]?.id === queue.id}
                                onClick={() => updatePosition(queue.id, -1)}
                              >
                                <ArrowUp aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                className="plan-icon-btn"
                                aria-label={t("تحريك للأسفل", "Move down")}
                                title={t("تحريك للأسفل", "Move down")}
                                disabled={saving || siblings.at(-1)?.id === queue.id}
                                onClick={() => updatePosition(queue.id, 1)}
                              >
                                <ArrowDown aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                className="plan-icon-btn danger"
                                aria-label={t("إزالة من الطابور", "Remove from queue")}
                                title={t("إزالة من الطابور", "Remove from queue")}
                                disabled={saving}
                                onClick={() => removeQueueEntry(queue.id)}
                              >
                                <Trash2 aria-hidden="true" />
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="plan-empty-note">
              {hasFilters
                ? t("لا توجد طوابير مطابقة لخيارات البحث والتصفية الحالية.", "No queues match the current filters.")
                : t("لا توجد أوامر موزّعة على الطوابير حالياً.", "No orders are currently assigned to queues.")}
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
