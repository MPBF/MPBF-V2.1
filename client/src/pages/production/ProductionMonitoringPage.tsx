import { Activity, ChevronDown, ChevronLeft, ChevronRight, Factory, FilterX, LayoutGrid, ListOrdered, Printer, RefreshCw, Table2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  canMonitorProduction,
  type MixMonitorDetail,
  type MixMonitorRecord,
  type MonitoringPage,
  type MonitoringSummary,
  type ProductionEvent,
  type RollMixDetail,
} from "../../../../shared/production-monitoring";
import { formatMixNumber } from "../../../../shared/raw-mixing";
import { formatNumber } from "../../lib/format-number";
import { availablePlanningViews } from "../../lib/planning-navigation";
import { printPlanningTable } from "../../lib/planning-print";
import { monitoringApi } from "../../lib/production-monitoring-api";

import { PlanningHeader, PlanningNavigation } from "./PlanningChrome";
import "./production.css";
import "./raw-operations.css";
import "./production-monitoring.css";
import "./planning.css";

import type { ProductionStage, ProductionUser } from "../../../../shared/production";

export type ProductionMonitoringPageProps = { user: ProductionUser };

type Section = "log" | "mixes";
type DetailState<T> = { data: T | null; cursor: string | undefined; previous: string[]; loading: boolean; error: string };
type PageState<T> = { data: MonitoringPage<T> | null; cursor: string | undefined; previous: string[]; loading: boolean; error: string };

const PAGE_SIZE = 20;
const stages: ProductionStage[] = ["film", "printing", "cutting"];
type ProductionMachineOption = { machine_id: string; machine_name: string | null; machine_name_ar: string | null };

const copy: Record<string, [string, string]> = {
  title: ["مراقبة الإنتاج", "Production monitoring"],
  planning: ["التخطيط والمراقبة", "Planning and monitoring"],
  intro: ["سجل تشغيلي لللفات والخلطات المسجلة — دون افتراض قياس جرعات اللولب الفعلية.", "Operational records of registered rolls and mixes — without implying physical screw-dose measurement."],
  log: ["سجل الإنتاج", "Production log"],
  mixes: ["مراقبة الخلط", "Mix monitoring"],
  refresh: ["تحديث", "Refresh"],
  loading: ["جارٍ التحميل…", "Loading…"],
  retry: ["إعادة المحاولة", "Retry"],
  permission: ["هذه الصفحة متاحة للمسؤولين فقط.", "This page is available to administrators only."],
  logError: ["تعذر تحميل سجل الإنتاج.", "Production log could not be loaded."],
  summaryError: ["تعذر تحميل ملخص الخلط.", "Mix summary could not be loaded."],
  mixError: ["تعذر تحميل سجل الخلطات.", "Mix history could not be loaded."],
  detailError: ["تعذر تحميل تفاصيل التخصيص.", "Allocation details could not be loaded."],
  noLog: ["لا توجد عمليات إنتاج مطابقة.", "No production events match these filters."],
  noMixes: ["لا توجد خلطات مسجلة لهذه الماكينة.", "No mixes are recorded for this machine."],
  stage: ["المرحلة", "Stage"],
  allStages: ["كل المراحل", "All stages"],
  printing: ["الطباعة", "Printing"],
  cutting: ["القص", "Cutting"],
  actionFilm: ["تم إنتاج فيلم", "Film produced"],
  actionPrinting: ["تمت طباعة", "Printed"],
  actionCutting: ["تم قص", "Cut"],
  rollLabel: ["الرول", "Roll"],
  machineLabel: ["ماكينة", "Machine"],
  byLabel: ["بواسطة", "By"],
  mixSourcesShort: ["مصادر الخلط", "Mix sources"],
  machine: ["الماكينة", "Machine"],
  allMachines: ["كل الماكينات", "All machines"],
  from: ["من تاريخ", "From date"],
  to: ["إلى تاريخ", "To date"],
  search: ["بحث برقم اللفة أو الطلب", "Search roll or order"],
  date: ["وقت التسجيل", "Registered"],
  actor: ["المسجل", "Recorded by"],
  roll: ["اللفة", "Roll"],
  order: ["الطلب", "Customer order"],
  productionOrder: ["أمر الإنتاج", "Production order"],
  weights: ["الأوزان", "Weights"],
  gross: ["إجمالي الفيلم", "Film gross"],
  net: ["الصافي بعد القص", "Cutting net"],
  waste: ["هالك القص", "Cutting waste"],
  detail: ["تفاصيل الخلطات المرتبطة", "Linked mix detail"],
  expandRoll: ["عرض مصادر الخلط", "Show mix sources"],
  collapse: ["إخفاء التفاصيل", "Hide details"],
  allocations: ["تخصيصات مسجلة", "Recorded allocations"],
  allocated: ["المخصص", "Allocated"],
  mixTime: ["وقت الخلطة", "Mix time"],
  screw: ["اللولب المسجل", "Recorded screw"],
  screwA: ["A", "A"],
  screwB: ["B", "B"],
  screwUnknown: ["غير محدد", "Unspecified"],
  unavailable: ["غير متاح", "Unavailable"],
  tracked: ["ضمن التتبع", "Tracked"],
  untracked: ["قبل بدء التتبع", "Before tracking"],
  untrackedExplain: ["هذه الخلطة سابقة لتفعيل التتبع؛ الرصيد المتبقي غير متاح ولا يُعامل كمخزون.", "This mix predates tracking activation; remaining balance is unavailable and is not treated as stock."],
  untrackedRoll: ["قبل بدء التتبع: هذا الرول سابق لتفعيل المحاسبة؛ لم تُنشأ له تخصيصات أو كمية غير مغطاة بأثر رجعي.", "Before tracking: this roll predates accounting activation. No historical allocations or uncovered quantity were reconstructed."],
  activation: ["بدء التتبع", "Tracking activated"],
  activationExplain: ["يبدأ التتبع من هذا التاريخ للخلطات الجديدة فقط. التخصيص على مستوى الماكينة FIFO؛ لا تُفترض نسب A/B، والخلطات اللاحقة لا تغطي عجزاً سابقاً.", "Tracking applies to new mixes only from this date. Allocation is machine-wide FIFO; no A/B ratios are assumed, and later mixes do not cover earlier deficits."],
  lifetime: ["أرصدة الماكينات منذ التفعيل", "Machine balances since activation"],
  mixed: ["إجمالي الخلط", "Mixed"],
  consumed: ["مستهلك", "Consumed"],
  remaining: ["متبقٍ", "Remaining"],
  film: ["الفيلم", "Film"],
  uncovered: ["غير مغطى", "Uncovered"],
  history: ["سجل الخلطات", "Mix history"],
  total: ["إجمالي الخلطة", "Mix total"],
  name: ["الماكينة", "Machine"],
  notes: ["ملاحظات", "Notes"],
  linkedRolls: ["اللفات المرتبطة", "Linked rolls"],
  expandMix: ["عرض اللفات المخصصة", "Show allocated rolls"],
  noAllocations: ["لا توجد تخصيصات مسجلة.", "No allocations recorded."],
  previous: ["السابق", "Previous"],
  next: ["التالي", "Next"],
  page: ["صفحة", "Page"],
  portion: ["غير مغطى", "Uncovered portion"],
  screwNote: ["بيانات اللولب توثّق القيمة المسجلة فقط، وليست قياساً لجرعة فعلية.", "Screw metadata reflects the recorded value only, not a measurement of physical dosing."],
};

const tr = (key: string, en: boolean) => copy[key]?.[en ? 1 : 0] ?? key;
const localized = (ar: string | null | undefined, english: string | null | undefined, en: boolean, fallback: string) => {
  const a = (ar ?? "").trim();
  const e = (english ?? "").trim();
  const safeEnglish = /[\u0600-\u06ff]/.test(e) ? "" : e;
  return en ? safeEnglish || fallback : a || safeEnglish || fallback;
};
const cleanCursor = (cursor?: string) => cursor || undefined;
const stamp = (value: string | null | undefined, en: boolean) => {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : new Intl.DateTimeFormat(en ? "en-GB" : "ar-SA-u-ca-gregory-nu-latn", {
      dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Riyadh",
    }).format(date);
};
const stampEvent = (value: string | null | undefined, en: boolean) => {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const parts = new Intl.DateTimeFormat("en-GB", {
    day: "2-digit", month: "2-digit", year: "numeric",
    hour: "numeric", minute: "2-digit", hour12: true,
    timeZone: "Asia/Riyadh",
  }).formatToParts(date);
  const pick = (type: string) => parts.find(p => p.type === type)?.value ?? "";
  const dayPeriod = pick("dayPeriod").toUpperCase() === "PM" ? "PM" : "AM";
  const sep = en ? ", " : "، ";
  return `${pick("day")}/${pick("month")}/${pick("year")}${sep}${pick("hour")}:${pick("minute")} ${dayPeriod}`;
};
const stageAction = (stage: ProductionStage, en: boolean) =>
  stage === "film" ? tr("actionFilm", en) : stage === "printing" ? tr("actionPrinting", en) : tr("actionCutting", en);
const kg = (value: string | number | null | undefined) => value == null ? "—" : `${formatNumber(Number(value))} kg`;
const getError = (cause: unknown, fallback: string) => cause instanceof Error && cause.message ? cause.message : fallback;

function Pager({ next, previous, loading, onNext, onPrevious, page, en }: {
  next: boolean; previous: boolean; loading: boolean; onNext: () => void; onPrevious: () => void; page: number; en: boolean;
}) {
  return <div className="pm-pager">
    <button className="raw-btn quiet" type="button" onClick={onPrevious} disabled={!previous || loading}>
      {en ? <ChevronLeft /> : <ChevronRight />}{tr("previous", en)}
    </button>
    <span>{tr("page", en)} <b className="raw-ops-number">{formatNumber(page)}</b></span>
    <button className="raw-btn quiet" type="button" onClick={onNext} disabled={!next || loading}>
      {tr("next", en)}{en ? <ChevronRight /> : <ChevronLeft />}
    </button>
  </div>;
}

function LoadingBlock({ label }: { label: string }) {
  return <div className="raw-ops-skeleton pm-skeleton" aria-label={label}><i /><i /><i /></div>;
}

export default function ProductionMonitoringPage({ user }: ProductionMonitoringPageProps) {
  const { i18n } = useTranslation();
  const en = i18n.language === "en";
  const permitted = canMonitorProduction(user);
  const [section, setSection] = useState<Section>("log");
  const [stage, setStage] = useState("");
  const [logMachine, setLogMachine] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [mixMachine, setMixMachine] = useState("");
  const [logPage, setLogPage] = useState<PageState<ProductionEvent>>({ data: null, cursor: undefined, previous: [], loading: false, error: "" });
  const [mixPage, setMixPage] = useState<PageState<MixMonitorRecord>>({ data: null, cursor: undefined, previous: [], loading: false, error: "" });
  const [summary, setSummary] = useState<MonitoringSummary | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState("");
  const [openRoll, setOpenRoll] = useState<{ eventKey: string; rollId: number } | null>(null);
  const [rollDetails, setRollDetails] = useState<Record<number, DetailState<RollMixDetail>>>({});
  const [openMix, setOpenMix] = useState<number | null>(null);
  const [mixDetails, setMixDetails] = useState<Record<number, DetailState<MixMonitorDetail>>>({});
  const [logViewMode, setLogViewMode] = useState<"cards" | "table">("cards");
  const [selectedEventIds, setSelectedEventIds] = useState<Set<string>>(new Set());
  const [selectedMixIds, setSelectedMixIds] = useState<Set<number>>(new Set());
  const generation = useRef(0);
  const requestSeq = useRef({ log: 0, mixes: 0, summary: 0, roll: {} as Record<number, number>, mix: {} as Record<number, number> });
  const busy = useRef({ log: false, mixes: false, summary: false, roll: {} as Record<number, boolean>, mix: {} as Record<number, boolean> });
  const refreshLatest = useRef<() => void>(() => {});
  const permittedRef = useRef(permitted);
  permittedRef.current = permitted;

  const loadLog = useCallback(async (cursor?: string, previous: string[] = []) => {
    if (!permittedRef.current) return;
    const requestGeneration = generation.current;
    const requestId = ++requestSeq.current.log;
    const normalizedCursor = cleanCursor(cursor);
    busy.current.log = true;
    setLogPage(old => ({ ...old, loading: true, error: "" }));
    try {
      const result = await monitoringApi.log({
        cursor: normalizedCursor, limit: PAGE_SIZE, stage: stage ? stage as ProductionStage : undefined,
        machine_id: logMachine || undefined, from: from || undefined, to: to || undefined, search: search.trim() || undefined,
      });
      if (requestGeneration !== generation.current || requestId !== requestSeq.current.log || !permittedRef.current) return;
      setLogPage({ data: result, cursor: normalizedCursor, previous, loading: false, error: "" });
    } catch (cause) {
      if (requestGeneration !== generation.current || requestId !== requestSeq.current.log || !permittedRef.current) return;
      setLogPage(old => ({ ...old, loading: false, error: getError(cause, tr("logError", en)) }));
    } finally {
      if (requestId === requestSeq.current.log) busy.current.log = false;
    }
  }, [stage, logMachine, from, to, search, en]);

  const loadMixes = useCallback(async (cursor?: string, previous: string[] = []) => {
    if (!permittedRef.current) return;
    const requestGeneration = generation.current;
    const requestId = ++requestSeq.current.mixes;
    const normalizedCursor = cleanCursor(cursor);
    busy.current.mixes = true;
    setMixPage(old => ({ ...old, loading: true, error: "" }));
    try {
      const result = await monitoringApi.mixes({ cursor: normalizedCursor, limit: PAGE_SIZE, machine_id: mixMachine || undefined });
      if (requestGeneration !== generation.current || requestId !== requestSeq.current.mixes || !permittedRef.current) return;
      setMixPage({ data: result, cursor: normalizedCursor, previous, loading: false, error: "" });
    } catch (cause) {
      if (requestGeneration !== generation.current || requestId !== requestSeq.current.mixes || !permittedRef.current) return;
      setMixPage(old => ({ ...old, loading: false, error: getError(cause, tr("mixError", en)) }));
    } finally {
      if (requestId === requestSeq.current.mixes) busy.current.mixes = false;
    }
  }, [mixMachine, en]);

  const loadSummary = useCallback(async () => {
    if (!permittedRef.current || busy.current.summary) return;
    const requestGeneration = generation.current;
    const requestId = ++requestSeq.current.summary;
    busy.current.summary = true;
    setSummaryLoading(true);
    setSummaryError("");
    try {
      const result = await monitoringApi.summary();
      if (requestGeneration !== generation.current || requestId !== requestSeq.current.summary || !permittedRef.current) return;
      setSummary(result);
    } catch (cause) {
      if (requestGeneration !== generation.current || requestId !== requestSeq.current.summary || !permittedRef.current) return;
      setSummaryError(getError(cause, tr("summaryError", en)));
    } finally {
      if (requestGeneration === generation.current && requestId === requestSeq.current.summary && permittedRef.current) {
        busy.current.summary = false;
        setSummaryLoading(false);
      }
    }
  }, [en]);

  const resetDetails = useCallback(() => {
    setOpenRoll(null); setRollDetails({});
    setOpenMix(null); setMixDetails({});
  }, []);

  useEffect(() => {
    const invalidate = () => {
      generation.current++;
      requestSeq.current.log++;
      requestSeq.current.mixes++;
      requestSeq.current.summary++;
      requestSeq.current.roll = {};
      requestSeq.current.mix = {};
      busy.current = { log: false, mixes: false, summary: false, roll: {}, mix: {} };
    };
    invalidate();
    if (!permitted) {
      setLogPage({ data: null, cursor: undefined, previous: [], loading: false, error: "" });
      setMixPage({ data: null, cursor: undefined, previous: [], loading: false, error: "" });
      setSummary(null); setSummaryLoading(false); setSummaryError("");
      resetDetails();
    } else {
      resetDetails();
      setLogPage({ data: null, cursor: undefined, previous: [], loading: false, error: "" });
      setMixPage({ data: null, cursor: undefined, previous: [], loading: false, error: "" });
      setSummary(null);
      setSummaryError("");
    }
    return invalidate;
  }, [permitted, user.id, resetDetails]);

  useEffect(() => {
    if (permitted) void loadSummary();
  }, [permitted, user.id, loadSummary]);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(searchInput), 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (!permitted) return;
    setLogPage(old => ({ ...old, cursor: undefined, previous: [], data: null }));
    void loadLog(undefined, []);
  }, [stage, logMachine, from, to, search, permitted, user.id, loadLog]); // Filter changes start a fresh bounded archive page.

  useEffect(() => {
    if (!permitted) return;
    setMixPage(old => ({ ...old, cursor: undefined, previous: [], data: null }));
    void loadMixes(undefined, []);
  }, [mixMachine, permitted, user.id, loadMixes]);

  const openRollDetail = async (eventKey: string, id: number) => {
    if (!permittedRef.current) return;
    if (openRoll?.eventKey === eventKey) { setOpenRoll(null); return; }
    setOpenRoll({ eventKey, rollId: id });
    const existing = rollDetails[id];
    if (existing?.data || existing?.loading) return;
    const requestGeneration = generation.current;
    const requestId = requestSeq.current.roll[id] = (requestSeq.current.roll[id] ?? 0) + 1;
    busy.current.roll[id] = true;
    setRollDetails(old => ({ ...old, [id]: { data: null, cursor: undefined, previous: [], loading: true, error: "" } }));
    try {
      const result = await monitoringApi.roll(id);
      if (requestGeneration !== generation.current || requestId !== requestSeq.current.roll[id] || !permittedRef.current) return;
      setRollDetails(old => ({ ...old, [id]: { data: result, cursor: undefined, previous: [], loading: false, error: "" } }));
    } catch (cause) {
      if (requestGeneration !== generation.current || requestId !== requestSeq.current.roll[id] || !permittedRef.current) return;
      setRollDetails(old => ({ ...old, [id]: { data: null, cursor: undefined, previous: [], loading: false, error: getError(cause, tr("detailError", en)) } }));
    } finally {
      if (requestId === requestSeq.current.roll[id]) busy.current.roll[id] = false;
    }
  };

  const loadRollPage = async (id: number, cursor?: string, previous: string[] = []) => {
    if (!permittedRef.current) return;
    const normalizedCursor = cleanCursor(cursor);
    const requestId = requestSeq.current.roll[id] = (requestSeq.current.roll[id] ?? 0) + 1;
    busy.current.roll[id] = true;
    setRollDetails(old => ({ ...old, [id]: { ...(old[id] ?? { data: null, previous: [] }), cursor: normalizedCursor, previous, loading: true, error: "" } }));
    const requestGeneration = generation.current;
    try {
      const result = await monitoringApi.roll(id, normalizedCursor);
      if (requestGeneration !== generation.current || requestId !== requestSeq.current.roll[id] || !permittedRef.current) return;
      setRollDetails(old => ({ ...old, [id]: { data: result, cursor: normalizedCursor, previous, loading: false, error: "" } }));
    } catch (cause) {
      if (requestGeneration !== generation.current || requestId !== requestSeq.current.roll[id] || !permittedRef.current) return;
      setRollDetails(old => ({ ...old, [id]: { ...(old[id] ?? { data: null, previous: [] }), cursor: normalizedCursor, previous, loading: false, error: getError(cause, tr("detailError", en)) } }));
    } finally {
      if (requestId === requestSeq.current.roll[id]) busy.current.roll[id] = false;
    }
  };

  const openMixDetail = async (id: number) => {
    if (!permittedRef.current) return;
    if (openMix === id) { setOpenMix(null); return; }
    setOpenMix(id);
    const existing = mixDetails[id];
    if (existing?.data || existing?.loading) return;
    const requestGeneration = generation.current;
    const requestId = requestSeq.current.mix[id] = (requestSeq.current.mix[id] ?? 0) + 1;
    busy.current.mix[id] = true;
    setMixDetails(old => ({ ...old, [id]: { data: null, cursor: undefined, previous: [], loading: true, error: "" } }));
    try {
      const result = await monitoringApi.mix(id);
      if (requestGeneration !== generation.current || requestId !== requestSeq.current.mix[id] || !permittedRef.current) return;
      setMixDetails(old => ({ ...old, [id]: { data: result, cursor: undefined, previous: [], loading: false, error: "" } }));
    } catch (cause) {
      if (requestGeneration !== generation.current || requestId !== requestSeq.current.mix[id] || !permittedRef.current) return;
      setMixDetails(old => ({ ...old, [id]: { data: null, cursor: undefined, previous: [], loading: false, error: getError(cause, tr("detailError", en)) } }));
    } finally {
      if (requestId === requestSeq.current.mix[id]) busy.current.mix[id] = false;
    }
  };

  const loadMixDetailPage = async (id: number, cursor?: string, previous: string[] = []) => {
    if (!permittedRef.current) return;
    const normalizedCursor = cleanCursor(cursor);
    const requestId = requestSeq.current.mix[id] = (requestSeq.current.mix[id] ?? 0) + 1;
    busy.current.mix[id] = true;
    setMixDetails(old => ({ ...old, [id]: { ...(old[id] ?? { data: null, previous: [] }), cursor: normalizedCursor, previous, loading: true, error: "" } }));
    const requestGeneration = generation.current;
    try {
      const result = await monitoringApi.mix(id, normalizedCursor);
      if (requestGeneration !== generation.current || requestId !== requestSeq.current.mix[id] || !permittedRef.current) return;
      setMixDetails(old => ({ ...old, [id]: { data: result, cursor: normalizedCursor, previous, loading: false, error: "" } }));
    } catch (cause) {
      if (requestGeneration !== generation.current || requestId !== requestSeq.current.mix[id] || !permittedRef.current) return;
      setMixDetails(old => ({ ...old, [id]: { ...(old[id] ?? { data: null, previous: [] }), cursor: normalizedCursor, previous, loading: false, error: getError(cause, tr("detailError", en)) } }));
    } finally {
      if (requestId === requestSeq.current.mix[id]) busy.current.mix[id] = false;
    }
  };

  const refreshVisible = () => {
    if (!permittedRef.current) return;
    if (!busy.current.summary) void loadSummary();
    if (section === "log") {
      if (!busy.current.log) void loadLog(logPage.cursor, logPage.previous);
      const id = openRoll?.rollId;
      if (id !== undefined && !busy.current.roll[id]) void loadRollPage(id, rollDetails[id]?.cursor, rollDetails[id]?.previous ?? []);
      setRollDetails(old => openRoll ? { [openRoll.rollId]: old[openRoll.rollId] } : {});
      setMixDetails({});
    } else {
      if (!busy.current.mixes) void loadMixes(mixPage.cursor, mixPage.previous);
      if (openMix !== null && !busy.current.mix[openMix]) void loadMixDetailPage(openMix, mixDetails[openMix]?.cursor, mixDetails[openMix]?.previous ?? []);
      setMixDetails(old => openMix !== null ? { [openMix]: old[openMix] } : {});
      setRollDetails({});
    }
  };
  refreshLatest.current = refreshVisible;

  useEffect(() => {
    if (!permitted) return;
    const tick = () => {
      if (document.visibilityState === "visible") refreshLatest.current();
    };
    const interval = window.setInterval(tick, 30_000);
    window.addEventListener("production-data-changed", tick);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("production-data-changed", tick);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [permitted]);

  const views = availablePlanningViews(user);
  const viewLabels: Record<string, [string, string]> = {
    management: ["إدارة الإنتاج", "Production management"],
    planning: ["التخطيط", "Planning"],
    monitoring: ["مراقبة الإنتاج", "Production monitoring"],
  };
  const viewIcon = (view: string) =>
    view === "management" ? <Factory /> : view === "planning" ? <ListOrdered /> : <Activity />;
  const logMachineOptions = summary?.production_machines ?? [];
  const mixMachineOptions = summary?.machines ?? [];
  const machineLabel = (machine: ProductionMachineOption) => localized(machine.machine_name_ar, machine.machine_name, en, machine.machine_id);
  const pageIndex = (previous: string[]) => previous.length + 1;

  // Quick Riyadh Gregorian date preset helper
  const riyadhDateOffset = (daysBack: number) => {
    const d = new Date(Date.now() - daysBack * 86_400_000);
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh" }).format(d);
  };
  const applyDatePreset = (daysBack: number | null) => {
    if (daysBack === null) { setFrom(""); setTo(""); return; }
    setFrom(riyadhDateOffset(daysBack));
    setTo(riyadhDateOffset(0));
  };
  const hasLogFilters = Boolean(stage || logMachine || from || to || searchInput.trim());
  const clearLogFilters = () => { setStage(""); setLogMachine(""); setFrom(""); setTo(""); setSearchInput(""); setSearch(""); };

  const logRecords = logPage.data?.records ?? [];
  const logStats = useMemo(() => {
    let film = 0, printing = 0, cutting = 0, grossKg = 0, netKg = 0, wasteKg = 0;
    for (const ev of logRecords) {
      if (ev.stage === "film") { film++; grossKg += Number(ev.weight_kg ?? 0) || 0; }
      else if (ev.stage === "printing") { printing++; grossKg += Number(ev.weight_kg ?? 0) || 0; }
      else if (ev.stage === "cutting") {
        cutting++;
        netKg += Number(ev.net_weight_kg ?? 0) || 0;
        wasteKg += Number(ev.waste_kg ?? 0) || 0;
      }
    }
    const wastePct = netKg + wasteKg > 0 ? Math.round((wasteKg / (netKg + wasteKg)) * 1000) / 10 : 0;
    return { count: logRecords.length, film, printing, cutting, grossKg, netKg, wasteKg, wastePct };
  }, [logRecords]);

  const mixTotals = useMemo(() => {
    const list = summary?.machines ?? [];
    return list.reduce(
      (acc, m) => ({
        mixed: acc.mixed + (Number(m.mixed_kg) || 0),
        consumed: acc.consumed + (Number(m.consumed_kg) || 0),
        remaining: acc.remaining + (Number(m.remaining_kg) || 0),
        film: acc.film + (Number(m.film_kg) || 0),
        uncovered: acc.uncovered + (Number(m.uncovered_kg) || 0),
      }),
      { mixed: 0, consumed: 0, remaining: 0, film: 0, uncovered: 0 },
    );
  }, [summary]);

  const toggleSelectAllEvents = () => {
    if (logRecords.length > 0 && logRecords.every(ev => selectedEventIds.has(ev.id))) {
      setSelectedEventIds(new Set());
    } else {
      setSelectedEventIds(new Set(logRecords.map(ev => ev.id)));
    }
  };
  const toggleEventRow = (id: string) => {
    setSelectedEventIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const handlePrintLog = () => {
    const target = selectedEventIds.size > 0
      ? logRecords.filter(ev => selectedEventIds.has(ev.id))
      : logRecords;
    void printPlanningTable({
      title: en ? "Production Monitoring Log" : "تقرير سجل مراقبة الإنتاج",
      subtitle: `${tr("page", en)} ${formatNumber(pageIndex(logPage.previous))}${from || to ? ` · ${from || "…"} → ${to || "…"}` : ""}`,
      language: en ? "en" : "ar",
      orientation: "landscape",
      summary: [
        { label: en ? "Events" : "عدد العمليات", value: formatNumber(target.length) },
        { label: en ? "Film / Print / Cut" : "فيلم / طباعة / قص", value: `${formatNumber(logStats.film)} / ${formatNumber(logStats.printing)} / ${formatNumber(logStats.cutting)}` },
        { label: tr("net", en), value: kg(logStats.netKg) },
        { label: tr("waste", en), value: `${kg(logStats.wasteKg)} (${logStats.wastePct}%)` },
      ],
      columns: [
        { label: tr("stage", en) },
        { label: tr("roll", en), mono: true },
        { label: tr("machine", en) },
        { label: tr("order", en), mono: true },
        { label: tr("productionOrder", en), mono: true },
        { label: tr("actor", en) },
        { label: tr("date", en) },
        { label: tr("weights", en), align: "end", mono: true },
      ],
      rows: target.map(ev => [
        tr(ev.stage, en),
        ev.roll_number || `#${ev.roll_id}`,
        localized(ev.machine_name_ar, ev.machine_name, en, ev.machine_id),
        ev.order_number || "—",
        ev.production_order_number || "—",
        localized(ev.actor_name_ar, ev.actor_name, en, tr("unavailable", en)),
        stamp(ev.registered_at, en),
        ev.stage === "cutting"
          ? `${tr("net", en)}: ${kg(ev.net_weight_kg)} | ${tr("waste", en)}: ${kg(ev.waste_kg)}`
          : kg(ev.weight_kg),
      ]),
    });
  };

  const handlePrintBalances = () => {
    const list = summary?.machines ?? [];
    void printPlanningTable({
      title: en ? "Machine Mix Balances Report" : "تقرير أرصدة الخلط للماكينات",
      subtitle: `${tr("activation", en)}: ${summary ? stamp(summary.activated_at, en) : "—"}`,
      language: en ? "en" : "ar",
      orientation: "landscape",
      summary: [
        { label: tr("mixed", en), value: kg(mixTotals.mixed) },
        { label: tr("consumed", en), value: kg(mixTotals.consumed) },
        { label: tr("remaining", en), value: kg(mixTotals.remaining) },
        { label: tr("uncovered", en), value: kg(mixTotals.uncovered) },
      ],
      columns: [
        { label: tr("machine", en) },
        { label: "ID", mono: true },
        { label: tr("mixed", en), align: "end", mono: true },
        { label: tr("consumed", en), align: "end", mono: true },
        { label: tr("remaining", en), align: "end", mono: true },
        { label: tr("film", en), align: "end", mono: true },
        { label: tr("uncovered", en), align: "end", mono: true },
      ],
      rows: list.map(m => [
        machineLabel(m),
        m.machine_id,
        kg(m.mixed_kg),
        kg(m.consumed_kg),
        kg(m.remaining_kg),
        kg(m.film_kg),
        kg(m.uncovered_kg),
      ]),
    });
  };

  const handlePrintMixes = () => {
    const records = mixPage.data?.records ?? [];
    const target = selectedMixIds.size > 0 ? records.filter(m => selectedMixIds.has(m.id)) : records;
    void printPlanningTable({
      title: en ? "Mix History Archive" : "تقرير سجل الخلطات",
      subtitle: mixMachine ? `${tr("machine", en)}: ${mixMachine}` : tr("allMachines", en),
      language: en ? "en" : "ar",
      orientation: "landscape",
      columns: [
        { label: "#", mono: true },
        { label: tr("machine", en) },
        { label: tr("actor", en) },
        { label: tr("date", en) },
        { label: tr("screw", en), align: "center" },
        { label: tr("total", en), align: "end", mono: true },
        { label: tr("consumed", en), align: "end", mono: true },
        { label: tr("remaining", en), align: "end", mono: true },
        { label: tr("notes", en) },
      ],
      rows: target.map(m => [
        formatMixNumber(m.id),
        localized(m.machine_name_ar, m.machine_name, en, m.machine_id),
        localized(m.actor_name_ar, m.actor_name, en, tr("unavailable", en)),
        stamp(m.created_at, en),
        m.screw || tr("screwUnknown", en),
        kg(m.total_kg),
        kg(m.consumed_kg),
        m.tracked && m.remaining_kg !== null ? kg(m.remaining_kg) : "—",
        m.notes || "—",
      ]),
    });
  };

  return <main className="raw-ops production pm-page planning-page" dir={en ? "ltr" : "rtl"}>
    <PlanningHeader title={tr("planning", en)} description={tr("intro", en)} refreshLabel={tr("refresh", en)} onRefresh={() => refreshLatest.current()} showRefresh={permitted} />
    <PlanningNavigation label={tr("planning", en)} tabs={views.map(view => ({
      href: view.href,
      label: viewLabels[view.view]?.[en ? 1 : 0] ?? view.view,
      active: view.view === "monitoring",
      icon: viewIcon(view.view),
    }))} />
    {!permitted ? <div className="raw-ops-banner error" role="alert">{tr("permission", en)}</div> : <>
      <div className="pm-tabs" aria-label={tr("title", en)}>
        <button type="button" aria-pressed={section === "log"} className={section === "log" ? "active" : ""} onClick={() => setSection("log")}>{tr("log", en)}</button>
        <button type="button" aria-pressed={section === "mixes"} className={section === "mixes" ? "active" : ""} onClick={() => setSection("mixes")}>{tr("mixes", en)}</button>
      </div>

      {section === "log" && <section className="pm-section">
        {/* Live KPI Summary for current log view */}
        <div className="plan-kpi-grid">
          <div className="plan-kpi">
            <span className="plan-kpi-label">{en ? "Events on page" : "العمليات بالصفحة"}</span>
            <strong className="prod-number">{formatNumber(logStats.count)}</strong>
            <small>{tr("film", en)}: {formatNumber(logStats.film)} · {tr("printing", en)}: {formatNumber(logStats.printing)} · {tr("cutting", en)}: {formatNumber(logStats.cutting)}</small>
          </div>
          <div className="plan-kpi">
            <span className="plan-kpi-label">{tr("gross", en)}</span>
            <strong className="prod-number">{kg(logStats.grossKg)}</strong>
            <small>{en ? "Film & printing events" : "عمليات الفيلم والطباعة"}</small>
          </div>
          <div className="plan-kpi">
            <span className="plan-kpi-label">{tr("net", en)}</span>
            <strong className="prod-number">{kg(logStats.netKg)}</strong>
            <small>{en ? "Cutting net output" : "صافي مخرجات القص"}</small>
          </div>
          <div className={`plan-kpi${logStats.wastePct >= 8 ? " plan-kpi-warn" : ""}`}>
            <span className="plan-kpi-label">{tr("waste", en)}</span>
            <strong className="prod-number">{kg(logStats.wasteKg)}</strong>
            <small>{en ? "Waste percentage" : "نسبة الهالك"}: {formatNumber(logStats.wastePct)}%</small>
          </div>
        </div>

        <div className="raw-ops-card pm-filter-card">
          <div className="raw-ops-card-head">
            <h2>{tr("log", en)}</h2>
            <div className="plan-head-actions">
              <div className="plan-preset-pills" role="group" aria-label={en ? "Date presets" : "فترات سريعة"}>
                <button type="button" onClick={() => applyDatePreset(0)}>{en ? "Today" : "اليوم"}</button>
                <button type="button" onClick={() => applyDatePreset(6)}>{en ? "7 days" : "7 أيام"}</button>
                <button type="button" onClick={() => applyDatePreset(29)}>{en ? "30 days" : "30 يوماً"}</button>
                <button type="button" onClick={() => applyDatePreset(null)}>{en ? "All" : "الكل"}</button>
              </div>
              <div className="plan-view-toggle" role="group" aria-label={en ? "Display mode" : "طريقة العرض"}>
                <button type="button" className={logViewMode === "cards" ? "active" : ""} onClick={() => setLogViewMode("cards")} title={en ? "Cards" : "بطاقات"}><LayoutGrid aria-hidden="true" /><span>{en ? "Cards" : "بطاقات"}</span></button>
                <button type="button" className={logViewMode === "table" ? "active" : ""} onClick={() => setLogViewMode("table")} title={en ? "Selectable table" : "جدول قابل للتحديد"}><Table2 aria-hidden="true" /><span>{en ? "Table" : "جدول"}</span></button>
              </div>
              <button type="button" className="raw-btn outline" onClick={handlePrintLog} disabled={logRecords.length === 0} title={en ? "Print A4 report" : "طباعة تقرير A4 بشعار المصنع"}>
                <Printer aria-hidden="true" />
                {selectedEventIds.size > 0 ? `${en ? "Print" : "طباعة"} (${formatNumber(selectedEventIds.size)})` : (en ? "Print A4" : "طباعة A4")}
              </button>
            </div>
          </div>
          <div className="raw-ops-card-body pm-filters">
            <div className="raw-ops-field"><label htmlFor="pm-stage">{tr("stage", en)}</label><select id="pm-stage" value={stage} onChange={event => setStage(event.target.value)}><option value="">{tr("allStages", en)}</option>{stages.map(item => <option key={item} value={item}>{tr(item, en)}</option>)}</select></div>
            <div className="raw-ops-field"><label htmlFor="pm-log-machine">{tr("machine", en)}</label><select id="pm-log-machine" value={logMachine} onChange={event => setLogMachine(event.target.value)}><option value="">{tr("allMachines", en)}</option>{logMachineOptions.map(machine => <option key={machine.machine_id} value={machine.machine_id}>{machineLabel(machine)}</option>)}</select></div>
            <div className="raw-ops-field"><label htmlFor="pm-from">{tr("from", en)}</label><input id="pm-from" type="date" value={from} onChange={event => setFrom(event.target.value)} /></div>
            <div className="raw-ops-field"><label htmlFor="pm-to">{tr("to", en)}</label><input id="pm-to" type="date" value={to} onChange={event => setTo(event.target.value)} /></div>
            <div className="raw-ops-field pm-search"><label htmlFor="pm-search">{tr("search", en)}</label><input id="pm-search" type="search" maxLength={120} value={searchInput} onChange={event => setSearchInput(event.target.value.slice(0, 120))} /></div>
            {hasLogFilters && <button type="button" className="raw-btn quiet plan-clear-btn" onClick={clearLogFilters} title={en ? "Clear filters" : "مسح الفلاتر"}><FilterX aria-hidden="true" />{en ? "Clear" : "مسح"}</button>}
          </div>
        </div>
        {summaryError && <div className="raw-ops-banner error" role="alert"><span>{summaryError}</span><button className="raw-btn quiet" type="button" onClick={() => void loadSummary()}><RefreshCw />{tr("retry", en)}</button></div>}
        {logPage.error && <div className="raw-ops-banner error" role="alert"><span>{logPage.error || tr("logError", en)}</span><button className="raw-btn quiet" type="button" onClick={() => void loadLog(logPage.cursor, logPage.previous)}><RefreshCw />{tr("retry", en)}</button></div>}
        {logPage.loading && !logPage.data ? <LoadingBlock label={tr("loading", en)} /> : logPage.data?.records.length ? (
          logViewMode === "table" ? (
            <div className="raw-ops-card">
              <div className="prod-table-wrap plan-table-wrap">
                <table className="prod-table plan-a4-table">
                  <thead>
                    <tr>
                      <th className="plan-col-check"><input type="checkbox" checked={logRecords.length > 0 && logRecords.every(ev => selectedEventIds.has(ev.id))} onChange={toggleSelectAllEvents} aria-label={en ? "Select all" : "تحديد الكل"} /></th>
                      <th>{tr("stage", en)}</th>
                      <th>{tr("roll", en)}</th>
                      <th>{tr("machine", en)}</th>
                      <th>{tr("order", en)} / {tr("productionOrder", en)}</th>
                      <th>{tr("actor", en)}</th>
                      <th>{tr("date", en)}</th>
                      <th>{tr("weights", en)}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {logRecords.map(ev => {
                      const sel = selectedEventIds.has(ev.id);
                      return (
                        <tr key={ev.id} className={sel ? "is-selected" : undefined}>
                          <td className="plan-col-check"><input type="checkbox" checked={sel} onChange={() => toggleEventRow(ev.id)} aria-label={ev.roll_number || `#${ev.roll_id}`} /></td>
                          <td><span className={`pm-stage stage-${ev.stage}`}>{tr(ev.stage, en)}</span></td>
                          <td><strong className="prod-number">{ev.roll_number || `#${ev.roll_id}`}</strong></td>
                          <td>{localized(ev.machine_name_ar, ev.machine_name, en, ev.machine_id)}</td>
                          <td><div className="plan-cell-stack"><strong className="prod-number">{ev.production_order_number || "—"}</strong><small className="prod-number">{ev.order_number || "—"}</small></div></td>
                          <td>{localized(ev.actor_name_ar, ev.actor_name, en, tr("unavailable", en))}</td>
                          <td><small>{stamp(ev.registered_at, en)}</small></td>
                          <td className="prod-number">
                            {ev.stage === "cutting"
                              ? <div className="plan-cell-stack"><strong>{kg(ev.net_weight_kg)}</strong><small>{tr("waste", en)}: {kg(ev.waste_kg)}</small></div>
                              : <strong>{kg(ev.weight_kg)}</strong>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <Pager next={Boolean(logPage.data.next)} previous={logPage.previous.length > 0} loading={logPage.loading} page={pageIndex(logPage.previous)} en={en}
                onPrevious={() => { const prev = [...logPage.previous]; const cursor = prev.pop(); void loadLog(cursor, prev); }}
                onNext={() => { const next = logPage.data?.next; if (next) void loadLog(next, [...logPage.previous, logPage.cursor ?? ""]); }} />
            </div>
          ) : (
            <div className="pm-events">
              {logPage.data.records.map(event => {
                const isOpen = openRoll?.eventKey === event.id;
                const displayWeight = event.stage === "cutting" ? event.net_weight_kg : event.weight_kg;
                const wasteNum = event.stage === "cutting" ? Number(event.waste_kg ?? 0) : 0;
                const rollText = event.roll_number || `#${event.roll_id}`;
                const machineText = localized(event.machine_name_ar, event.machine_name, en, event.machine_id);
                const actorText = localized(event.actor_name_ar, event.actor_name, en, tr("unavailable", en));
                return <article className={`pm-event stage-border-${event.stage}${isOpen ? " is-open" : ""}`} key={event.id}>
                  <div className="pm-event-top">
                    <time className="pm-event-time" dir="ltr">{stampEvent(event.registered_at, en)}</time>
                    <button
                      className="pm-expand"
                      type="button"
                      aria-expanded={isOpen}
                      aria-controls={`roll-detail-${encodeURIComponent(event.id)}`}
                      onClick={() => void openRollDetail(event.id, event.roll_id)}
                      title={isOpen ? tr("collapse", en) : tr("expandRoll", en)}
                    >
                      <ChevronDown aria-hidden="true" />
                      <span>{isOpen ? tr("collapse", en) : tr("mixSourcesShort", en)}</span>
                    </button>
                  </div>
                  <div className="pm-event-action">
                    <span className={`pm-stage stage-${event.stage}`}>{stageAction(event.stage, en)}</span>
                  </div>
                  <div className="pm-event-lines">
                    <div className="pm-event-line pm-event-roll-line">
                      <span className="pm-line-label">{tr("rollLabel", en)}:</span>{" "}
                      <strong className="pm-roll-code" dir="ltr">{rollText}</strong>{" "}
                      <span className="pm-roll-weight raw-ops-number" dir="ltr">({kg(displayWeight)})</span>
                      {wasteNum > 0 && <small className="pm-roll-waste">· {tr("waste", en)}: <bdi dir="ltr">{kg(event.waste_kg)}</bdi></small>}
                    </div>
                    <div className="pm-event-line">
                      <span className="pm-line-label">{tr("machineLabel", en)}:</span>{" "}
                      <span className="pm-line-val">{machineText}</span>
                    </div>
                    <div className="pm-event-line">
                      <span className="pm-line-label">{tr("byLabel", en)}:</span>{" "}
                      <span className="pm-line-val">{actorText}</span>
                    </div>
                  </div>
                  {isOpen && <div className="pm-detail" id={`roll-detail-${encodeURIComponent(event.id)}`}>
                    <strong>{tr("detail", en)}</strong>
                    {rollDetails[event.roll_id]?.loading && <LoadingBlock label={tr("loading", en)} />}
                    {rollDetails[event.roll_id]?.error && <div className="raw-ops-banner error" role="alert">{rollDetails[event.roll_id].error}<button className="raw-btn quiet" type="button" onClick={() => void loadRollPage(event.roll_id)}> {tr("retry", en)}</button></div>}
                    {rollDetails[event.roll_id]?.data && <>
                      <div className="pm-facts">
                        <span><small>{tr("gross", en)}</small><b className="raw-ops-number">{kg(rollDetails[event.roll_id].data!.weight_kg)}</b></span>
                        <span><small>{tr("portion", en)}</small><b className="raw-ops-number">{kg(rollDetails[event.roll_id].data!.uncovered_kg)}</b></span>
                      </div>
                      {!rollDetails[event.roll_id].data!.tracked && <p className="pm-explainer">{tr("untrackedRoll", en)}</p>}
                      <AllocationRows records={rollDetails[event.roll_id].data!.allocations.records} en={en} emptyLabel={tr("noAllocations", en)} showMixSource />
                      <Pager next={Boolean(rollDetails[event.roll_id].data!.allocations.next)} previous={rollDetails[event.roll_id].previous.length > 0} loading={rollDetails[event.roll_id].loading} page={pageIndex(rollDetails[event.roll_id].previous)} en={en}
                        onPrevious={() => { const prev = [...rollDetails[event.roll_id].previous]; const cursor = prev.pop(); void loadRollPage(event.roll_id, cursor, prev); }}
                        onNext={() => { const detail = rollDetails[event.roll_id]; const next = detail.data?.allocations.next; if (next) void loadRollPage(event.roll_id, next, [...detail.previous, detail.cursor ?? ""]); }} />
                    </>}
                  </div>}
                </article>;
              })}
              <Pager next={Boolean(logPage.data.next)} previous={logPage.previous.length > 0} loading={logPage.loading} page={pageIndex(logPage.previous)} en={en}
                onPrevious={() => { const prev = [...logPage.previous]; const cursor = prev.pop(); void loadLog(cursor, prev); }}
                onNext={() => { const next = logPage.data?.next; if (next) void loadLog(next, [...logPage.previous, logPage.cursor ?? ""]); }} />
            </div>
          )
        ) : !logPage.loading && <div className="raw-ops-empty"><strong>{tr("noLog", en)}</strong></div>}
      </section>}

      {section === "mixes" && <section className="pm-section">
        {/* Aggregate Mix KPI Strip */}
        {summary && (
          <div className="plan-kpi-grid plan-kpi-grid-5">
            <div className="plan-kpi"><span className="plan-kpi-label">{tr("mixed", en)}</span><strong className="prod-number">{kg(mixTotals.mixed)}</strong></div>
            <div className="plan-kpi"><span className="plan-kpi-label">{tr("consumed", en)}</span><strong className="prod-number">{kg(mixTotals.consumed)}</strong></div>
            <div className="plan-kpi"><span className="plan-kpi-label">{tr("remaining", en)}</span><strong className="prod-number">{kg(mixTotals.remaining)}</strong></div>
            <div className="plan-kpi"><span className="plan-kpi-label">{tr("film", en)}</span><strong className="prod-number">{kg(mixTotals.film)}</strong></div>
            <div className={`plan-kpi${mixTotals.uncovered > 0 ? " plan-kpi-warn" : ""}`}><span className="plan-kpi-label">{tr("uncovered", en)}</span><strong className="prod-number">{kg(mixTotals.uncovered)}</strong></div>
          </div>
        )}
        <section className="raw-ops-card pm-summary">
          <div className="raw-ops-card-head">
            <div><h2>{tr("lifetime", en)}</h2><span className="pm-activation">{tr("activation", en)}: {summary ? stamp(summary.activated_at, en) : "—"}</span></div>
            <button type="button" className="raw-btn outline" onClick={handlePrintBalances} disabled={!summary?.machines.length} title={en ? "Print machine balances A4" : "طباعة أرصدة الماكينات A4"}>
              <Printer aria-hidden="true" />{en ? "Print A4" : "طباعة A4"}
            </button>
          </div>
          <div className="raw-ops-card-body">
            <p className="pm-explainer">{tr("activationExplain", en)}</p>
            {summaryError && <div className="raw-ops-banner error" role="alert"><span>{summaryError || tr("summaryError", en)}</span><button className="raw-btn quiet" type="button" onClick={() => void loadSummary()}>{tr("retry", en)}</button></div>}
            {summaryLoading && !summary ? <LoadingBlock label={tr("loading", en)} /> : summary?.machines.length ? <div className="pm-balances">
              {summary.machines.map(machine => <article className="pm-balance" key={machine.machine_id}>
                <div className="pm-balance-title"><strong>{machineLabel(machine)}</strong><small>{machine.machine_id}</small></div>
                <div className="pm-balance-grid">
                  <Balance label={tr("mixed", en)} value={machine.mixed_kg} />
                  <Balance label={tr("consumed", en)} value={machine.consumed_kg} />
                  <Balance label={tr("remaining", en)} value={machine.remaining_kg} emphasis />
                  <Balance label={tr("film", en)} value={machine.film_kg} />
                  <Balance label={tr("uncovered", en)} value={machine.uncovered_kg} />
                </div>
              </article>)}
            </div> : !summaryLoading && <div className="raw-ops-empty"><strong>{tr("noMixes", en)}</strong></div>}
          </div>
        </section>
        <div className="raw-ops-card pm-history">
          <div className="raw-ops-card-head">
            <h2>{tr("history", en)}</h2>
            <button type="button" className="raw-btn outline" onClick={handlePrintMixes} disabled={!mixPage.data?.records.length} title={en ? "Print mix history A4" : "طباعة سجل الخلطات A4"}>
              <Printer aria-hidden="true" />
              {selectedMixIds.size > 0 ? `${en ? "Print" : "طباعة"} (${formatNumber(selectedMixIds.size)})` : (en ? "Print A4" : "طباعة A4")}
            </button>
          </div>
          <div className="raw-ops-card-body pm-filters pm-mix-filter">
            <div className="raw-ops-field"><label htmlFor="pm-mix-machine">{tr("machine", en)}</label><select id="pm-mix-machine" value={mixMachine} onChange={event => setMixMachine(event.target.value)}><option value="">{tr("allMachines", en)}</option>{mixMachineOptions.map(machine => <option key={machine.machine_id} value={machine.machine_id}>{machineLabel(machine)}</option>)}</select></div>
            <p className="raw-ops-helper">{tr("screwNote", en)}</p>
          </div>
          {mixPage.error && <div className="raw-ops-banner error" role="alert"><span>{mixPage.error || tr("mixError", en)}</span><button className="raw-btn quiet" type="button" onClick={() => void loadMixes(mixPage.cursor, mixPage.previous)}>{tr("retry", en)}</button></div>}
          {mixPage.loading && !mixPage.data ? <LoadingBlock label={tr("loading", en)} /> : mixPage.data?.records.length ? <div className="pm-mixes">
            {mixPage.data.records.map(mix => <MixCard key={mix.id} mix={mix} open={openMix === mix.id} detail={mixDetails[mix.id]} en={en}
              selected={selectedMixIds.has(mix.id)}
              onToggleSelect={() => setSelectedMixIds(prev => { const n = new Set(prev); if (n.has(mix.id)) n.delete(mix.id); else n.add(mix.id); return n; })}
              onToggle={() => void openMixDetail(mix.id)}
              onRetry={() => void loadMixDetailPage(mix.id)}
              onPrevious={() => { const detail = mixDetails[mix.id]; const prev = [...detail.previous]; const cursor = prev.pop(); void loadMixDetailPage(mix.id, cursor, prev); }}
              onNext={() => { const detail = mixDetails[mix.id]; const next = detail.data?.allocations.next; if (next) void loadMixDetailPage(mix.id, next, [...detail.previous, detail.cursor ?? ""]); }} />)}
            <Pager next={Boolean(mixPage.data.next)} previous={mixPage.previous.length > 0} loading={mixPage.loading} page={pageIndex(mixPage.previous)} en={en}
              onPrevious={() => { const prev = [...mixPage.previous]; const cursor = prev.pop(); void loadMixes(cursor, prev); }}
              onNext={() => { const next = mixPage.data?.next; if (next) void loadMixes(next, [...mixPage.previous, mixPage.cursor ?? ""]); }} />
          </div> : !mixPage.loading && <div className="raw-ops-empty"><strong>{tr("noMixes", en)}</strong></div>}
        </div>
      </section>}
    </>}
  </main>;
}

function Balance({ label, value, emphasis = false }: { label: string; value: string; emphasis?: boolean }) {
  return <div className={`pm-balance-cell${emphasis ? " emphasis" : ""}`}><small>{label}</small><b className="raw-ops-number">{kg(value)}</b></div>;
}

function AllocationRows({ records, en, emptyLabel, showMixSource = false }: {
  records: MixMonitorDetail["allocations"]["records"] | RollMixDetail["allocations"]["records"];
  en: boolean; emptyLabel: string; showMixSource?: boolean;
}) {
  return records.length ? <div className="pm-allocation-list">
    {records.map((item, index) => <div className="pm-allocation" key={`${item.mix_id}-${item.roll_id}-${index}`}>
      <span><b>{showMixSource ? formatMixNumber(item.mix_id) : item.roll_number || `#${item.roll_id}`}</b><small>{stamp(item.mix_registered_at, en)}</small></span>
      <span className="pm-allocation-screw">{item.screw ? `${en ? "Screw" : "اللولب"} ${item.screw}` : (en ? "Screw unspecified" : "لولب غير محدد")}</span>
      <strong className="raw-ops-number">{kg(item.allocated_kg)}</strong>
    </div>)}
  </div> : <div className="pm-no-allocation">{emptyLabel}</div>;
}

function MixCard({ mix, open, detail, en, selected, onToggleSelect, onToggle, onRetry, onPrevious, onNext }: {
  mix: MixMonitorRecord; open: boolean; detail?: DetailState<MixMonitorDetail>; en: boolean;
  selected: boolean; onToggleSelect: () => void;
  onToggle: () => void; onRetry: () => void; onPrevious: () => void; onNext: () => void;
}) {
  const materialLines = mix.items ?? [];
  return <article className={`pm-mix-card${selected ? " is-selected" : ""}`}>
    <div className="pm-mix-head">
      <div className="pm-mix-id">
        <div className="pm-mix-id-top">
          <input type="checkbox" checked={selected} onChange={onToggleSelect} aria-label={`${en ? "Select" : "تحديد"} ${formatMixNumber(mix.id)}`} />
          <span className="pm-mix-mark">{formatMixNumber(mix.id)}</span>
        </div>
        <strong>{localized(mix.machine_name_ar, mix.machine_name, en, mix.machine_id)}</strong>
        <small>{stamp(mix.created_at, en)} · {localized(mix.actor_name_ar, mix.actor_name, en, en ? "Unavailable" : "غير متاح")}</small>
      </div>
      <div className="pm-mix-total"><small>{tr("total", en)}</small><b className="raw-ops-number">{kg(mix.total_kg)}</b></div>
      <button className="pm-expand" type="button" aria-expanded={open} aria-controls={`mix-detail-${mix.id}`} onClick={onToggle}><ChevronDown aria-hidden="true" />{open ? tr("collapse", en) : tr("expandMix", en)}</button>
    </div>
    <div className="pm-mix-stats">
      <Balance label={tr("consumed", en)} value={mix.consumed_kg} />
      <div className="pm-balance-cell"><small>{tr("remaining", en)}</small><b className="raw-ops-number">{mix.tracked && mix.remaining_kg !== null ? kg(mix.remaining_kg) : "—"}</b></div>
      <div className={`pm-tracking ${mix.tracked ? "is-tracked" : ""}`}><span>{mix.tracked ? tr("tracked", en) : tr("untracked", en)}</span>{!mix.tracked && <small>{tr("untrackedExplain", en)}</small>}</div>
      <div className="pm-screw-fact"><small>{tr("screw", en)}</small><b>{mix.screw ? `${tr("screw", en)} ${mix.screw}` : tr("screwUnknown", en)}</b></div>
    </div>
    {materialLines.length > 0 && <div className="pm-material-lines" aria-label={en ? "Original material lines" : "سطور المواد الأصلية"}>
      {materialLines.map((item, index) => <span className="pm-material" key={`${item.material_id}-${index}`}><b>{localized(item.name_ar, item.name, en, item.code)}</b><small>{item.code}</small><strong className="raw-ops-number">{kg(item.quantity_kg)}</strong></span>)}
    </div>}
    {mix.notes && <p className="pm-notes"><b>{tr("notes", en)}:</b> {mix.notes}</p>}
    {open && <div className="pm-detail" id={`mix-detail-${mix.id}`}>
      {detail?.loading && <LoadingBlock label={tr("loading", en)} />}
      {detail?.error && <div className="raw-ops-banner error" role="alert"><span>{detail.error}</span><button className="raw-btn quiet" type="button" onClick={onRetry}>{tr("retry", en)}</button></div>}
      {detail?.data && <>
        <div className="pm-detail-heading"><strong>{tr("linkedRolls", en)}</strong><span className="raw-ops-helper">{tr("screwNote", en)}</span></div>
        <div className="pm-facts">
          <span><small>{tr("total", en)}</small><b className="raw-ops-number">{kg(detail.data.mix.total_kg)}</b></span>
          <span><small>{tr("consumed", en)}</small><b className="raw-ops-number">{kg(detail.data.mix.consumed_kg)}</b></span>
          <span><small>{tr("remaining", en)}</small><b className="raw-ops-number">{detail.data.mix.tracked && detail.data.mix.remaining_kg !== null ? kg(detail.data.mix.remaining_kg) : "—"}</b></span>
          <span><small>{tr("screw", en)}</small><b>{detail.data.mix.screw ? `${tr("screw", en)} ${detail.data.mix.screw}` : tr("screwUnknown", en)}</b></span>
        </div>
        {!detail.data.mix.tracked && <p className="pm-explainer">{tr("untrackedExplain", en)}</p>}
        <AllocationRows records={detail.data.allocations.records} en={en} emptyLabel={tr("noAllocations", en)} />
        <Pager next={Boolean(detail.data.allocations.next)} previous={Boolean(detail.previous.length)} loading={detail.loading} page={detail.previous.length + 1} en={en} onPrevious={onPrevious} onNext={onNext} />
      </>}
    </div>}
  </article>;
}
