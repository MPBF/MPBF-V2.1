import { AlertCircle, ArrowDownLeft, ArrowUpLeft, Check, Clock3, Coffee, FilePlus2, Fingerprint, LogIn, LogOut, MessageCircle, Navigation, Play, Send, ShieldAlert } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import PageHero from "../components/PageHero";
import i18n, { intlLocale, translate, translateError } from "../i18n";
import { NetworkRequestError, resilientFetch } from "../lib/resilient-fetch";
import { formatNumber } from "../lib/format-number";
import { groupAttendanceEventsByDay, type AttendanceDayStatus } from "../lib/self-attendance-days";
import {
  buildGpsAccuracyCorrectionRequest,
  effectiveSessionGpsPolicy,
  evaluateGeofenceStatus,
  formatSessionGpsAccuracyBadge,
  locateAttendancePosition,
  resolvePolicyGeofenceSites,
  runAttendancePunch,
  type GeofenceEvaluation,
} from "../lib/self-attendance-gps";
import { isAttendanceCorrectionRequest } from "../../../shared/attendance-request-classification";
import "./user-dashboard.css";

import SelfPayslipsPanel from "../components/SelfPayslipsPanel";

type AttendanceAction = "check_in" | "break_start" | "break_end" | "check_out";
type AttendanceEvent = { id: number; session_id?: number | null; action: AttendanceAction; occurred_at: string; shift_date?: string | null; latitude: number; longitude: number; accuracy: number | null; site_id?: string | null; site_name?: string | null; site_distance_meters?: number | null };
type Recipient = { id: number; display_name: string | null; display_name_ar: string | null };
type Message = { id: number; sender_id: number; recipient_id: number; sender_name: string; recipient_name: string; body: string; reply_to_id: number | null; created_at: string; read_at: string | null };
type RequestRecord = {
  id: number;
  type: "leave" | "permission" | "correction" | "other";
  title: string;
  details: string;
  status: "pending" | "approved" | "rejected";
  response: string | null;
  created_at: string;
  leave_start_date?: string | null;
  leave_end_date?: string | null;
  correction_date?: string | null;
  correction_action?: AttendanceAction | null;
  correction_time?: string | null;
  correction_session_id?: number | null;
};
type Violation = { id: number; title: string; details: string; created_at: string; acknowledged_at: string | null };
type DashboardUser = { id?: number; display_name_ar?: string | null; display_name?: string | null; username?: string | null };
type ActiveShift = {
  id?: string;
  name?: string;
  startTime?: string;
  endTime?: string;
  cutoffTime?: string | null;
  geofenceStatus?: "enabled" | "disabled" | "invalid";
  radiusMeters?: number | null;
  configured?: boolean;
  geofenceEnabled?: boolean;
  centerLat?: number | null;
  centerLng?: number | null;
};
type SessionPolicy = { scheduledAttendance?: boolean; sites?: { id?: string; name?: string; latitude?: number; longitude?: number; radiusMeters: number }[]; gpsAccuracyEnforced?: boolean; gpsAccuracyThresholdMeters?: number; maxSessionMinutes: number; basicWindowMinutes: number; basicBreakMinutes: number; geofenceEnabled: boolean; centerLat: number | null; centerLng: number | null; radiusMeters: number | null; configured: boolean };
type CurrentSession = { id: number; shiftDate?: string; accountingDay?: string; accountingday?: string; incomplete?: boolean; sessionStatus?: "open" | "completed" | "missing_checkout"; startedAt?: string | null; startAt?: string | null; start?: string | null; checkInAt?: string | null; windowEndAt?: string | null; endedAt?: string | null; end?: string | null; gpsAccuracyEnforced?: boolean; gpsAccuracyThresholdMeters?: number };
type AttendanceBlockReason = { code: string; messageAr: string; messageEn: string };
type AttendanceData = { events: AttendanceEvent[]; dayStatuses?: AttendanceDayStatus[]; offDays?: string[]; dayShifts?: Record<string, { nameAr: string; nameEn: string | null }>; absenceAssessmentBlocked?: boolean; status: "out" | "working" | "break"; month: string; daysPresent: number; currentSession?: CurrentSession | null; unresolvedIncompleteSession?: { id: number; shiftDate: string } | null; activeShift: ActiveShift | null; withinShiftWindow: boolean; allowedActions?: string[]; checkInBlockReason?: AttendanceBlockReason | null; policy?: SessionPolicy; serverNow: string; workedSeconds: number; sessionStartedAt: string | null; actionTimes: Partial<Record<AttendanceAction, string>> };

class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

const api = async <T,>(path: string, options: RequestInit = {}): Promise<T> => {
  let response: Response;
  try {
    response = await resilientFetch(`/api/self${path}`, {
      credentials: "include",
      ...options,
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    });
  } catch (cause) {
    if (!(cause instanceof NetworkRequestError)) throw cause;
    const read = ["GET", "HEAD"].includes((options.method ?? "GET").toUpperCase());
    throw new ApiError(translate(read
      ? "تعذر الاتصال بالخادم. تحقق من اتصال الإنترنت ثم أعد تحميل البيانات."
      : "تعذر تأكيد تنفيذ العملية بسبب انقطاع الاتصال. حدّث البيانات قبل تكرارها."), 0, "NETWORK_ERROR");
  }
  const body = await response.json().catch(() => ({})) as { message?: string; code?: string };
  if (!response.ok) throw new ApiError(translateError(body.message || "تعذر تنفيذ الطلب"), response.status, body.code);
  return body as T;
};

const post = (path: string, body: unknown) => api(path, { method: "POST", body: JSON.stringify(body) });
const dateTime = (value: string) => new Intl.DateTimeFormat(intlLocale(), {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Riyadh",
}).format(new Date(value));
const monthName = (value: string) => {
  const [year, month] = value.split("-").map(Number);
  return new Intl.DateTimeFormat(intlLocale(), { month: "long", year: "numeric", timeZone: "Asia/Riyadh", calendar: "gregory" })
    .format(new Date(Date.UTC(year, month - 1, 15, 9)));
};
const actionNames: Record<AttendanceAction, string> = {
  check_in: "حضور", break_start: "استراحة", break_end: "استكمال", check_out: "خروج",
};
const allAttendanceActions: AttendanceAction[] = ["check_in", "break_start", "break_end", "check_out"];
const HOUR_OPTIONS = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0"));
const MINUTE_OPTIONS = Array.from({ length: 60 }, (_, minute) => String(minute).padStart(2, "0"));
const riyadhTodayIso = () => new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
const actionShortTime = (value?: string) => value ? new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Asia/Riyadh" }).format(new Date(value)) : "";
const localized = (arabic: string, english: string) => i18n.language === "en" ? english : arabic;
const requestNames: Record<RequestRecord["type"], string> = { leave: "إجازة", permission: "استئذان", correction: "تصحيح حضور", other: "أخرى" };
const correctionActionLabel = (action: AttendanceAction) => localized(
  action === "check_in" ? "حضور" : action === "break_start" ? "بداية استراحة" : action === "break_end" ? "نهاية استراحة" : "انصراف",
  action === "check_in" ? "Check-in" : action === "break_start" ? "Break start" : action === "break_end" ? "Break end" : "Check-out",
);
const requestStatus: Record<RequestRecord["status"], string> = { pending: "قيد المراجعة", approved: "مقبول", rejected: "مرفوض" };
const attendanceIcons = { check_in: LogIn, break_start: Coffee, break_end: Play, check_out: LogOut } as const;
const formatDuration = (seconds: number) => {
  const safe = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const remaining = safe % 60;
  return [hours, minutes, remaining].map((value) => String(value).padStart(2, "0")).join(":");
};
const actionTime = (value?: string) => value ? new Intl.DateTimeFormat(intlLocale(), { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Riyadh" }).format(new Date(value)) : "—";
const attendanceDayLabel = (value: string) => {
  const [year, month, day] = value.split("-").map(Number);
  return new Intl.DateTimeFormat(intlLocale(), {
    dateStyle: "full",
    calendar: "gregory",
    timeZone: "Asia/Riyadh",
  }).format(new Date(Date.UTC(year, month - 1, day, 12)));
};
const formatCalendarDate = (value: string) => new Intl.DateTimeFormat(intlLocale(), {
  dateStyle: "medium",
  calendar: "gregory",
  timeZone: "Asia/Riyadh",
}).format(new Date(`${value}T12:00:00+03:00`));
const leaveRangeLabel = (start?: string | null, end?: string | null) => {
  if (start && end) return translate("الفترة: {{start}} – {{end}}", { start: formatCalendarDate(start), end: formatCalendarDate(end) });
  if (start) return translate("تبدأ الإجازة في {{date}}", { date: formatCalendarDate(start) });
  if (end) return translate("تنتهي الإجازة في {{date}}", { date: formatCalendarDate(end) });
  return "";
};

async function locate(accuracyLimit?: number) {
  const embedded = (() => { try { return window.self !== window.top; } catch { return true; } })();
  return locateAttendancePosition({
    geolocation: navigator.geolocation,
    accuracyLimit,
    messages: {
      unsupported: translate("المتصفح لا يدعم تحديد الموقع. لا يمكن تسجيل الحضور من هذا الجهاز."),
      permissionDenied: embedded
        ? localized(
          "نافذة المعاينة المدمجة تمنع الوصول إلى موقع الجهاز. افتح التطبيق في تبويب مستقل بالمتصفح لتسجيل هذا الإجراء.",
          "The embedded preview blocks device location. Open the app in a separate browser tab to record this action.",
        )
        : translate("يجب السماح بالوصول إلى الموقع لتسجيل هذا الإجراء."),
      timeout: translate("تعذر تحديد الموقع في الوقت المحدد. حاول مرة أخرى في مكان مفتوح."),
      unavailable: translate("تعذر تحديد الموقع. تحقق من إعدادات الموقع ثم أعد المحاولة."),
      missingAccuracy: localized(
        "المتصفح لم يرسل دقة الموقع. حاول من جهاز يدعم تحديد الموقع.",
        "The browser did not provide location accuracy. Try a device with location services.",
      ),
      lowAccuracy: (measuredMeters) => {
        const measured = new Intl.NumberFormat(intlLocale()).format(measuredMeters);
        return localized(
          "لم تُسجّل الحركة لأن دقة قراءة جهازك " + measured + " متر. جرّب قرب نافذة أو من هاتف داخل الموقع المعتمد ثم أعد المحاولة.",
          "This action was not recorded because your device reported " + measured + " m accuracy. Try near a window or use a phone at the approved site, then retry.",
        );
      },
    },
  });
}

export default function UserDashboard({ user }: { user: DashboardUser }) {
  const [attendance, setAttendance] = useState<AttendanceData | null>(null);
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [requests, setRequests] = useState<RequestRecord[]>([]);
  const [violations, setViolations] = useState<Violation[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [errorTitle, setErrorTitle] = useState("");
  const [gpsRejection, setGpsRejection] = useState<{
    action: AttendanceAction;
    accuracyThreshold: number;
    measuredAccuracyMeters?: number;
  } | null>(null);
  const [notice, setNotice] = useState("");
  const [recipientId, setRecipientId] = useState("");
  const [messageBody, setMessageBody] = useState("");
  const [replyTo, setReplyTo] = useState<number | null>(null);
  const [requestForm, setRequestForm] = useState({
    type: "leave" as RequestRecord["type"],
    title: "",
    details: "",
    leave_start_date: "",
    leave_end_date: "",
    correction_date: "",
    correction_action: "check_out" as AttendanceAction,
    correction_hour: "",
    correction_minute: "00",
  });
  const [timerTick, setTimerTick] = useState(Date.now());
  const [geofenceLamp, setGeofenceLamp] = useState<
    | { state: "idle" | "checking" | "unavailable" }
    | { state: "in_range" | "out_of_range"; evaluation: GeofenceEvaluation }
  >({ state: "idle" });
  const [needsReconnect, setNeedsReconnect] = useState(false);
  const [payslipRefreshToken, setPayslipRefreshToken] = useState(0);
  const [geofenceResumeToken, setGeofenceResumeToken] = useState(0);
  const loadController = useRef<AbortController | null>(null);
  const lastLoadedAtRef = useRef<number>(0);

  const load = useCallback(async (quiet = false) => {
    loadController.current?.abort();
    const controller = new AbortController();
    loadController.current = controller;
    if (!quiet) setLoading(true);
    setError(""); setErrorTitle(""); setGpsRejection(null);
    const results = await Promise.allSettled([
      api<AttendanceData>("/attendance", { signal: controller.signal }),
      api<Recipient[]>("/recipients", { signal: controller.signal }),
      api<Message[]>("/messages", { signal: controller.signal }),
      api<RequestRecord[]>("/requests", { signal: controller.signal }),
      api<Violation[]>("/violations", { signal: controller.signal }),
    ]);
    if (controller.signal.aborted) return;
    loadController.current = null;
    const failures: string[] = [];
    let networkFailure = false;
    const apply = <T,>(result: PromiseSettledResult<T>, setValue: (value: T) => void, section: string) => {
      if (result.status === "fulfilled") setValue(result.value);
      else {
        networkFailure ||= result.reason instanceof ApiError &&
          (result.reason.code === "NETWORK_ERROR" || [502, 503, 504].includes(result.reason.status));
        failures.push(`${translate(section)}: ${(result.reason as Error)?.message || translate("تعذر تحميل البيانات")}`);
      }
    };
    apply(results[0], setAttendance, "الحضور");
    apply(results[1], setRecipients, "قائمة المستلمين");
    apply(results[2], setMessages, "الرسائل");
    apply(results[3], setRequests, "الطلبات");
    apply(results[4], setViolations, "المخالفات");
    if (failures.length) setError(results.every(result =>
      result.status === "rejected" && result.reason instanceof ApiError && result.reason.code === "NETWORK_ERROR")
      ? translate("تعذر الاتصال بالخادم. تحقق من اتصال الإنترنت ثم أعد تحميل البيانات.")
      : failures.join(" · "));
    setNeedsReconnect(networkFailure);
    if (!failures.length) lastLoadedAtRef.current = Date.now();
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
    return () => { loadController.current?.abort(); };
  }, [load]);
  useEffect(() => {
    const update = () => { void load(true); };
    window.addEventListener("attendance:updated", update);
    return () => window.removeEventListener("attendance:updated", update);
  }, [load]);
  useEffect(() => {
    let lastHiddenAt = 0;
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        lastHiddenAt = Date.now();
        return;
      }
      const hiddenDuration = lastHiddenAt ? Date.now() - lastHiddenAt : 0;
      const stale = Date.now() - lastLoadedAtRef.current >= 20_000;
      if ((needsReconnect || stale) && !loadController.current) {
        void load(!needsReconnect);
      }
      if (hiddenDuration >= 10_000 || stale) {
        setGeofenceResumeToken((n) => n + 1);
      }
    };
    const onResume = () => {
      if (document.visibilityState === "hidden") return;
      const stale = Date.now() - lastLoadedAtRef.current >= 20_000;
      if ((needsReconnect || stale) && !loadController.current) {
        void load(!needsReconnect);
      }
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        void load(true);
        setGeofenceResumeToken((n) => n + 1);
      }
    };
    window.addEventListener("online", onResume);
    window.addEventListener("focus", onResume);
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("online", onResume);
      window.removeEventListener("focus", onResume);
      window.removeEventListener("pageshow", onPageShow);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [load, needsReconnect]);
  useEffect(() => {
    if (attendance?.status !== "working") return;
    const timer = window.setInterval(() => setTimerTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [attendance?.status]);

  const legacyAttendanceActions = useMemo(() => {
    if (attendance?.status === "working") return ["break_start", "check_out"] as AttendanceAction[];
    if (attendance?.status === "break") return ["break_end"] as AttendanceAction[];
    return ["check_in"] as AttendanceAction[];
  }, [attendance?.status]);
  const attendanceActions = useMemo(() => {
    const valid = new Set(allAttendanceActions);
    const serverActions = attendance?.allowedActions;
    return serverActions
      ? serverActions.filter((action): action is AttendanceAction => valid.has(action as AttendanceAction))
      : legacyAttendanceActions;
  }, [attendance?.allowedActions, legacyAttendanceActions]);
  const attendanceDays = useMemo(() => {
    const grouped = groupAttendanceEventsByDay(
      attendance?.events ?? [],
      (attendance?.dayStatuses ?? []).filter(({ status }) => !attendance?.absenceAssessmentBlocked || status !== "absent"),
    );
    const byDay = new Map(grouped.map((entry) => [entry.day, entry]));
    const offDaySet = new Set(attendance?.offDays ?? []);
    const month = attendance?.month || riyadhTodayIso().slice(0, 7);
    const today = attendance?.serverNow
      ? new Date(new Date(attendance.serverNow).getTime() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10)
      : riyadhTodayIso();

    for (let dayNum = 1; dayNum <= 31; dayNum++) {
      const day = `${month}-${String(dayNum).padStart(2, "0")}`;
      const parsed = new Date(`${day}T00:00:00Z`);
      if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) break;
      if (day > today) break;
      const existing = byDay.get(day);
      if (!existing) {
        byDay.set(day, { day, events: [], ...(offDaySet.has(day) ? { status: "leave" as const } : {}) });
      } else if (existing.events.length === 0 && !existing.status && offDaySet.has(day)) {
        byDay.set(day, { ...existing, status: "leave" as const });
      }
    }

    return Array.from(byDay.values()).sort((a, b) => a.day.localeCompare(b.day));
  }, [attendance?.events, attendance?.dayStatuses, attendance?.offDays, attendance?.absenceAssessmentBlocked, attendance?.month, attendance?.serverNow]);

  const correctionDayOptions = useMemo(() => {
    const map = new Map<string, { day: string; events: AttendanceEvent[]; status?: "absent" | "leave" }>();
    for (const entry of attendanceDays) {
      map.set(entry.day, { day: entry.day, events: entry.events, status: entry.status });
    }
    const extraDays = [
      attendance?.unresolvedIncompleteSession?.shiftDate,
      attendance?.currentSession?.shiftDate,
      riyadhTodayIso(),
    ];
    for (const day of extraDays) {
      if (day && !map.has(day)) {
        map.set(day, { day, events: [] });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.day.localeCompare(a.day));
  }, [attendanceDays, attendance?.unresolvedIncompleteSession?.shiftDate, attendance?.currentSession?.shiftDate]);

  const selectedCorrectionDay = useMemo(
    () => correctionDayOptions.find((entry) => entry.day === requestForm.correction_date) ?? null,
    [correctionDayOptions, requestForm.correction_date],
  );

  const effectiveGpsPolicy = effectiveSessionGpsPolicy(attendance?.currentSession, attendance?.policy);

  const registerAttendance = async (action: AttendanceAction) => {
    setBusy(action); setError(""); setErrorTitle(""); setGpsRejection(null); setNotice("");
    try {
      const outcome = await runAttendancePunch({
        action,
        currentSession: attendance?.currentSession,
        policy: attendance?.policy,
        locate,
        post,
        localized,
        outsideGeofenceTitle: translate("تعذر تسجيل الحضور من هذا الموقع"),
        onSuccess: async () => {
          setNotice(translate("تم {{action}} بنجاح بعد التحقق من الموقع.", { action: translate(actionNames[action]) }));
          await load(true);
        },
      });
      if (!outcome.ok) {
        setError(outcome.error);
        if (outcome.errorTitle) setErrorTitle(outcome.errorTitle);
        if (outcome.code === "LOW_LOCATION_ACCURACY") {
          setGpsRejection({
            action,
            accuracyThreshold: outcome.accuracyThreshold,
            measuredAccuracyMeters: outcome.measuredAccuracyMeters,
          });
        }
      }
    } finally {
      setBusy("");
    }
  };

  const openGpsCorrectionRequest = () => {
    if (!gpsRejection) return;
    const gpsDraft = buildGpsAccuracyCorrectionRequest({
      action: gpsRejection.action,
      accuracyThresholdMeters: gpsRejection.accuracyThreshold,
      measuredAccuracyMeters: gpsRejection.measuredAccuracyMeters,
      formatMeters: formatNumber,
      localized,
    });
    setRequestForm({
      type: "correction",
      title: gpsDraft.title,
      details: gpsDraft.details,
      leave_start_date: "",
      leave_end_date: "",
      correction_date: attendance?.currentSession?.shiftDate || riyadhTodayIso(),
      correction_action: gpsRejection.action,
      correction_hour: "",
      correction_minute: "00",
    });
    document.getElementById("self-request-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
    document.getElementById("self-request-correction-hour")?.focus({ preventScroll: true });
  };

  const sendMessage = async (event: FormEvent) => {
    event.preventDefault();
    if (!recipientId || !messageBody.trim()) return;
    setBusy("message"); setError(""); setErrorTitle(""); setGpsRejection(null); setNotice("");
    try {
      await post("/messages", { recipient_id: Number(recipientId), body: messageBody.trim(), ...(replyTo ? { reply_to_id: replyTo } : {}) });
      setMessageBody(""); setReplyTo(null);
      setNotice(translate("تم إرسال الرسالة."));
      await load(true);
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(""); }
  };

  const markRead = async (message: Message) => {
    setBusy(`read-${message.id}`); setError(""); setErrorTitle(""); setGpsRejection(null);
    try { await post(`/messages/${message.id}/read`, {}); await load(true); }
    catch (cause) { setError((cause as Error).message); }
    finally { setBusy(""); }
  };

  const submitRequest = async (event: FormEvent) => {
    event.preventDefault();
    setError(""); setErrorTitle(""); setGpsRejection(null); setNotice("");
    if (requestForm.type === "leave") {
      if (!requestForm.leave_start_date || !requestForm.leave_end_date) {
        setError(translate("أدخل تاريخ بداية ونهاية صحيحين للإجازة."));
        return;
      }
      if (requestForm.leave_start_date > requestForm.leave_end_date) {
        setError(translate("تاريخ نهاية الإجازة يجب أن يكون في يوم البداية أو بعده."));
        return;
      }
    }
    if (requestForm.type === "correction") {
      if (!requestForm.correction_date) {
        setError(localized("اختر سجل اليوم المراد تصحيحه من القائمة.", "Select the attendance day to correct."));
        return;
      }
      if (!requestForm.correction_hour || !requestForm.correction_minute) {
        setError(localized("اختر الساعة والدقيقة للوقت الصحيح المطلوب.", "Select both hour and minute for the requested correct time."));
        return;
      }
    }
    setBusy("request"); setError(""); setErrorTitle(""); setGpsRejection(null); setNotice("");
    try {
      const correctionTime = requestForm.type === "correction"
        ? `${requestForm.correction_hour}:${requestForm.correction_minute}`
        : undefined;
      const matchedSessionId = requestForm.type === "correction"
        ? (selectedCorrectionDay?.events.find((ev) => ev.session_id)?.session_id ?? undefined)
        : undefined;
      await post("/requests", {
        type: requestForm.type,
        title: requestForm.type === "correction" ? requestForm.title.trim() : requestForm.title,
        details: requestForm.type === "correction" ? requestForm.details.trim() : requestForm.details,
        ...(requestForm.type === "leave" ? {
          leave_start_date: requestForm.leave_start_date,
          leave_end_date: requestForm.leave_end_date,
        } : {}),
        ...(requestForm.type === "correction" ? {
          correction_date: requestForm.correction_date,
          correction_action: requestForm.correction_action,
          correction_time: correctionTime,
          ...(matchedSessionId ? { correction_session_id: matchedSessionId } : {}),
        } : {}),
      });
      setRequestForm({
        type: "leave",
        title: "",
        details: "",
        leave_start_date: "",
        leave_end_date: "",
        correction_date: "",
        correction_action: "check_out",
        correction_hour: "",
        correction_minute: "00",
      });
      setNotice(requestForm.type === "correction"
        ? localized("تم إرسال طلب التصحيح وإشعار الإدارة به.", "Correction request sent and management has been notified.")
        : translate("تم إرسال الطلب إلى الإدارة."));
      window.dispatchEvent(new Event("notifications-changed"));
      await load(true);
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(""); }
  };

  const acknowledge = async (violation: Violation) => {
    setBusy(`violation-${violation.id}`); setError(""); setErrorTitle(""); setGpsRejection(null); setNotice("");
    try {
      await post(`/violations/${violation.id}/ack`, {});
      setNotice(translate("تم تأكيد الاطلاع على المخالفة."));
      await load(true);
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(""); }
  };

  const displayName = (i18n.language === "en" ? user.display_name || user.display_name_ar : user.display_name_ar || user.display_name) || user.username || translate("زميل");
  const currentMissingCheckout = attendance?.currentSession?.sessionStatus === "missing_checkout";
  const missingCheckout = currentMissingCheckout || Boolean(attendance?.unresolvedIncompleteSession);
  const statusLabel = currentMissingCheckout
    ? localized("انصراف مفقود", "Missing checkout")
    : translate(attendance?.status === "working" ? "على رأس العمل" : attendance?.status === "break" ? "في الاستراحة" : "خارج العمل");
  const sessionStart = attendance?.currentSession?.checkInAt || attendance?.currentSession?.startedAt || attendance?.currentSession?.startAt || attendance?.currentSession?.start || attendance?.sessionStartedAt;
  const sessionDeadline = attendance?.currentSession?.windowEndAt
    ? new Date(attendance.currentSession.windowEndAt)
    : sessionStart && attendance?.policy
      ? new Date(new Date(sessionStart).getTime() + attendance.policy.maxSessionMinutes * 60_000)
      : null;
  const geofenceConfigured = attendance?.policy?.configured ?? attendance?.activeShift?.configured ??
    (attendance?.activeShift?.geofenceStatus === "enabled");
  const geofenceEnabled = attendance?.policy?.geofenceEnabled ?? attendance?.activeShift?.geofenceEnabled ??
    (attendance?.activeShift?.geofenceStatus !== "disabled");
  const factorySites = attendance?.policy?.sites ?? [];
  const resolvedGeofenceSites = useMemo(
    () => resolvePolicyGeofenceSites(attendance?.policy),
    [attendance?.policy],
  );
  const geofenceWatchKey = useMemo(
    () => (geofenceConfigured && geofenceEnabled ? JSON.stringify(resolvedGeofenceSites) : ""),
    [geofenceConfigured, geofenceEnabled, resolvedGeofenceSites],
  );
  useEffect(() => {
    if (!geofenceWatchKey || !resolvedGeofenceSites.length) {
      setGeofenceLamp({ state: "idle" });
      return;
    }
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGeofenceLamp({ state: "unavailable" });
      return;
    }
    let active = true;
    setGeofenceLamp({ state: "checking" });
    const onPosition = ({ coords }: GeolocationPosition) => {
      if (!active) return;
      const evaluation = evaluateGeofenceStatus(coords, resolvedGeofenceSites);
      if (!evaluation) {
        setGeofenceLamp({ state: "unavailable" });
        return;
      }
      setGeofenceLamp({
        state: evaluation.inRange ? "in_range" : "out_of_range",
        evaluation,
      });
    };
    const onError = () => {
      if (!active) return;
      setGeofenceLamp({ state: "unavailable" });
    };
    const watchId = navigator.geolocation.watchPosition(onPosition, onError, {
      enableHighAccuracy: true,
      timeout: 15_000,
      maximumAge: 10_000,
    });
    return () => {
      active = false;
      navigator.geolocation.clearWatch(watchId);
    };
  }, [geofenceWatchKey, resolvedGeofenceSites, geofenceResumeToken]);
  const locationRadius = factorySites.length === 1 ? factorySites[0].radiusMeters
    : factorySites.length > 1 ? null : attendance?.policy?.radiusMeters ?? attendance?.activeShift?.radiusMeters;
  const sessionGpsAccuracyBadge = formatSessionGpsAccuracyBadge(
    effectiveGpsPolicy,
    geofenceConfigured,
    formatNumber,
    localized,
  );
  const canRecord = Boolean(attendance?.withinShiftWindow &&
    (attendance?.allowedActions !== undefined || geofenceConfigured));
  const missingDay = currentMissingCheckout
    ? attendance?.currentSession?.accountingDay || attendance?.currentSession?.accountingday || attendance?.currentSession?.shiftDate
    : attendance?.unresolvedIncompleteSession?.shiftDate;
  const liveWorkedSeconds = attendance ? attendance.workedSeconds + (attendance.status === "working" ? Math.max(0, Math.floor((timerTick - new Date(attendance.serverNow).getTime()) / 1000)) : 0) : 0;

  return (
    <div className="self-page" dir={document.documentElement.dir}>
      <PageHero kicker={translate("مساحة الموظف · {{name}}", { name: displayName })} title={translate("لوحة المستخدم")} description="تابع يومك وسجلاتك وتواصل مع فريقك من مكان واحد." onRefresh={() => { void load(); setPayslipRefreshToken((current) => current + 1); }} refreshing={loading || !!busy} />

      {error && (
        <div className="self-alert self-alert-error" role="alert">
          <AlertCircle size={18} />
          <div className="self-alert-copy">
            {errorTitle ? <strong>{errorTitle}</strong> : null}
            <span>{error}</span>
            {(needsReconnect || gpsRejection) && (
              <div className="self-alert-actions">
                {needsReconnect && (
                  <button type="button" className="btn btn-muted" disabled={loading || !!busy} onClick={() => void load()}>
                    {translate("إعادة المحاولة")}
                  </button>
                )}
                {gpsRejection && (
                  <button
                    type="button"
                    className="self-correction-request"
                    data-testid="gps-low-accuracy-correction-btn"
                    onClick={openGpsCorrectionRequest}
                  >
                    {localized("طلب تصحيح إداري", "Request HR correction")}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {notice && <div className="self-alert self-alert-success" role="status"><Check size={18} /><span>{notice}</span></div>}

      <div className="self-summary" aria-label={translate("إحصاءاتك الشخصية")}>
        <div className="self-summary-item"><span>{translate("أيام الحضور هذا الشهر")}</span><strong>{attendance?.daysPresent ?? "—"}</strong></div>
        <div className="self-summary-item"><span>{translate("الرسائل غير المقروءة")}</span><strong>{messages.filter((message) => message.recipient_id === user.id && !message.read_at).length}</strong></div>
        <div className="self-summary-item"><span>{translate("طلبات قيد المراجعة")}</span><strong>{requests.filter((request) => request.status === "pending").length}</strong></div>
        <div className="self-summary-item"><span>{translate("مخالفات بانتظار الاطلاع")}</span><strong>{violations.filter((violation) => !violation.acknowledged_at).length}</strong></div>
      </div>

      <section className="self-attendance self-panel" aria-labelledby="self-attendance-title">
        <div className="self-attendance-main">
          <div className="self-section-kicker"><Fingerprint size={15} />{" "}{translate("نظام البصمة")}</div>
          <div className="self-attendance-status-line">
            <h3 id="self-attendance-title">{loading && !attendance ? translate("جارٍ تحميل الحالة…") : statusLabel}</h3>
            <span className={`self-current-status is-${missingCheckout ? "missing_checkout" : attendance?.status || "out"}`}>{statusLabel}</span>
            {geofenceLamp.state !== "idle" && (
              <span
                className={`self-geofence-lamp is-${geofenceLamp.state === "in_range" ? "in-range" : geofenceLamp.state === "out_of_range" ? "out-of-range" : geofenceLamp.state}`}
                role="status"
                aria-live="polite"
                data-testid="geofence-range-lamp"
              >
                <span className="self-geofence-lamp-dot" aria-hidden="true" />
                {geofenceLamp.state === "in_range" ? (
                  <>
                    <span>{localized("ضمن النطاق", "Within range")}</span>
                    <small>
                      {geofenceLamp.evaluation.siteName ? `${geofenceLamp.evaluation.siteName} · ` : ""}
                      {formatNumber(geofenceLamp.evaluation.distanceMeters)} {localized("م", "m")}
                    </small>
                  </>
                ) : geofenceLamp.state === "out_of_range" ? (
                  <>
                    <span>{localized("خارج النطاق", "Outside range")}</span>
                    <small>{formatNumber(geofenceLamp.evaluation.distanceMeters)} {localized("م", "m")}</small>
                  </>
                ) : geofenceLamp.state === "checking" ? (
                  <span>{localized("جارٍ فحص النطاق…", "Checking range…")}</span>
                ) : (
                  <span>{localized("تعذر فحص الموقع", "Location unavailable")}</span>
                )}
              </span>
            )}
          </div>
          <div className={`self-shift-context ${geofenceConfigured ? (geofenceEnabled ? "is-enabled" : "is-disabled") : "is-invalid"}`}>
            <span className="self-shift-icon"><Navigation size={18} /></span>
            <div className="self-shift-copy">
              <span className="self-shift-label">{localized("إعدادات جلسة الحضور", "Attendance session policy")}</span>
              {loading && !attendance ? <strong>{translate("جارٍ تحميل الحالة…")}</strong> : (
                <>
                  <div className="self-shift-title">
                    <strong>{geofenceConfigured
                      ? geofenceEnabled ? localized("التحقق من الموقع مفعّل", "Location verification is on") : localized("التحقق من الموقع غير مفعّل", "Location verification is off")
                      : localized("إعداد الموقع مطلوب", "Location setup required")}</strong>
                    {!attendance?.policy?.scheduledAttendance && geofenceConfigured && geofenceEnabled && locationRadius != null &&
                      <span>{localized("نطاق", "Radius")} {formatNumber(locationRadius)} {localized("م", "m")}</span>}
                    {!attendance?.policy?.scheduledAttendance && geofenceConfigured && geofenceEnabled && factorySites.length > 1 &&
                      <span>{formatNumber(factorySites.length)} {localized("مواقع معتمدة", "approved sites")}</span>}
                    {sessionGpsAccuracyBadge && (
                      <span data-testid="session-gps-accuracy-limit">
                        {i18n.language === "en" || !sessionGpsAccuracyBadge.includes("GPS")
                          ? sessionGpsAccuracyBadge
                          : (
                            <>
                              {sessionGpsAccuracyBadge.slice(0, sessionGpsAccuracyBadge.indexOf("GPS"))}
                              <bdi>GPS</bdi>
                              {sessionGpsAccuracyBadge.slice(sessionGpsAccuracyBadge.indexOf("GPS") + 3)}
                            </>
                          )}
                      </span>
                    )}
                  </div>
                  <div className="self-shift-geofence">
                    <span className="self-shift-badge">
                      {!geofenceConfigured
                        ? localized("التسجيل متوقف حتى الإعداد", "Recording paused until configured")
                        : geofenceEnabled ? localized("موقع معتمد مطلوب لكل حركة", "Approved site required for each action")
                          : localized("التسجيل مسموح من أي موقع", "Attendance allowed from any location")}
                    </span>
                    <small>
                      {attendance?.policy?.scheduledAttendance && attendance.activeShift?.startTime && attendance.activeShift.endTime
                        ? `${attendance.activeShift.name ? `${attendance.activeShift.name} · ` : ""}${attendance.activeShift.startTime} – ${attendance.activeShift.endTime}${attendance.activeShift.cutoffTime ? ` · ${localized("إغلاق الدورة", "Cutoff")} ${attendance.activeShift.cutoffTime}` : ""}`
                        : attendance?.policy ? localized(
                          `حد الجلسة ${attendance.policy.maxSessionMinutes} دقيقة · الأساسي ${attendance.policy.basicWindowMinutes} دقيقة · الاستراحة الأساسية ${attendance.policy.basicBreakMinutes} دقيقة.`,
                          `${attendance.policy.maxSessionMinutes}-minute session limit · ${attendance.policy.basicWindowMinutes}-minute basic window · ${attendance.policy.basicBreakMinutes}-minute basic break.`,
                        )
                        : localized("تبدأ الجلسة من وقت حضورك؛ لا تعتمد صلاحية التسجيل على وردية أو وقت ثابت.", "Your session starts at check-in; recording is not tied to a shift or fixed time window.")}
                    </small>
                    {!geofenceConfigured && <small className="self-policy-actionable">
                      {localized("اطلب من مسؤول إعدادات المصنع اعتماد موقع الحضور قبل التسجيل.", "Ask a factory settings administrator to approve an attendance site before recording attendance.")}
                    </small>}
                  </div>
                </>
              )}
            </div>
          </div>
          <div className={`self-live-timer is-${attendance?.status || "out"}`}>
            <div><span>{translate("وقت العمل الفعلي")}</span><strong dir="ltr">{formatDuration(liveWorkedSeconds)}</strong></div>
            <small>{missingCheckout
              ? localized("انتهت مهلة الجلسة دون تسجيل الانصراف؛ الساعات غير نهائية.", "Session expired without checkout; hours are not final.")
              : attendance?.status === "working" ? translate("العداد يعمل الآن")
                : attendance?.status === "break" ? translate("العداد متوقف مؤقتًا أثناء الاستراحة")
                  : attendance?.sessionStartedAt ? translate("انتهت جلسة العمل") : translate("يبدأ عند تسجيل الحضور")}</small>
          </div>
          {sessionDeadline && attendance?.currentSession?.sessionStatus === "open" && <div className="self-session-expiry">
            <Clock3 size={15} /><span>{localized("آخر موعد للانصراف", "Checkout deadline")}</span>
            <time dateTime={sessionDeadline.toISOString()}>{dateTime(sessionDeadline.toISOString())}</time>
          </div>}
          {missingCheckout && <div className="self-window-warning self-missing-checkout" role="status">
            <ShieldAlert size={16} /><span>{localized(
              `الجلسة بتاريخ ${missingDay || "—"} تحتاج مراجعة. لم تُحتسب ساعات نهائية.`,
              `The session for ${missingDay || "—"} needs review. No final hours have been credited.`,
            )}</span>
            <button type="button" className="self-correction-request" onClick={() => {
              setRequestForm({
                type: "correction",
                title: "",
                details: localized("أرجو مراجعة جلسة الحضور ذات الانصراف المفقود وتصحيح وقت الانصراف.", "Please review this missing-checkout attendance session and correct its checkout time."),
                leave_start_date: "",
                leave_end_date: "",
                correction_date: missingDay || riyadhTodayIso(),
                correction_action: "check_out",
                correction_hour: "",
                correction_minute: "00",
              });
              document.getElementById("self-request-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}>{localized("طلب تصحيح من الموارد البشرية", "Request HR correction")}</button>
          </div>}
          {attendance && attendanceActions.length === 0 && !missingCheckout && (
            <div className="self-window-warning" role="note" data-testid="attendance-block-reason">
              {attendance.checkInBlockReason?.code === "SESSION_ALREADY_COMPLETED" || attendance.currentSession?.sessionStatus === "completed"
                ? <Check size={15} />
                : <Clock3 size={15} />}{" "}
              {attendance.checkInBlockReason
                ? localized(attendance.checkInBlockReason.messageAr, attendance.checkInBlockReason.messageEn)
                : attendance.currentSession?.sessionStatus === "completed"
                  ? localized("اكتملت جلسة اليوم. لا يمكن تسجيل جلسة ثانية في اليوم المحاسبي نفسه.", "Today’s session is complete. A second session cannot be recorded on the same accounting day.")
                  : localized("لا توجد حركة متاحة الآن.", "No attendance action is available right now.")}
            </div>
          )}
          <div className="self-attendance-actions">
            {allAttendanceActions.map((action) => { const Icon = attendanceIcons[action]; return <div className={`self-attendance-action action-${action}`} key={action}><button
              className={`self-attendance-btn action-${action}`}
              type="button"
              onClick={() => void registerAttendance(action)}
              disabled={loading || !!busy || !attendance || !canRecord || !attendanceActions.includes(action)}
            >
              {busy === action ? <span className="self-spinner" /> : <Icon size={19} />}
              {busy === action ? translate("جارٍ التحقق…") : translate(actionNames[action])}
            </button><time>{actionTime(attendance?.actionTimes[action])}</time></div>; })}
          </div>
        </div>
      </section>

      <section className="self-panel">
        <div className="self-panel-heading"><div><span className="self-section-kicker"><Clock3 size={15} />{" "}{translate("سجل الشهر")}</span><h3>{translate("أحداث الحضور")}</h3></div><span className="self-muted">{attendance?.month ? monthName(attendance.month) : translate("الشهر الحالي")}</span></div>
        {attendance?.absenceAssessmentBlocked && <div className="self-window-warning self-attendance-assessment-note" role="note"><AlertCircle size={15} />{" "}{translate("تعذر تقييم الغياب لبعض الأيام لأن هناك إجازات معتمدة قديمة بلا تواريخ أو جدول ورديات غير صالح. راجع الموارد البشرية قبل الاعتماد على سجل الغياب.")}</div>}
        {loading && !attendance ? <div className="self-empty">{translate("جارٍ تحميل سجل الحضور…")}</div> : !attendanceDays.length ? <div className="self-empty">{translate("لا توجد أحداث حضور مسجلة لهذا الشهر.")}</div> : (
          <div className="self-attendance-day-list">
            {attendanceDays.map(({ day, events, status }) => {
              const dayShift = attendance?.dayShifts?.[day];
              const dayShiftName = dayShift ? (i18n.language === "en" ? dayShift.nameEn || "" : dayShift.nameAr || dayShift.nameEn || "") : "";
              return <article className="self-attendance-day" data-day={day} key={day}>
              <time className="self-attendance-day-date" dateTime={day}>
                {attendanceDayLabel(day)}{dayShiftName ? ` (${dayShiftName})` : ""}
              </time>
              <div className="self-attendance-day-events" role="group" aria-label={`${attendanceDayLabel(day)} · ${translate("أحداث الحضور")}`} tabIndex={0}>
                {events.length ? events.map((event) => {
                  const Icon = attendanceIcons[event.action];
                  const timestampLabel = dateTime(event.occurred_at);
                  return <div className={`self-attendance-day-event action-${event.action}`} key={event.id}>
                    <span className="self-attendance-event-action"><Icon size={14} aria-hidden="true" />{translate(actionNames[event.action])}</span>
                    <time dateTime={event.occurred_at} aria-label={timestampLabel} title={timestampLabel}>{actionTime(event.occurred_at)}</time>
                  </div>;
                }) : status ? <span className={`self-attendance-day-status status-${status}`}>{translate(status === "absent" ? "غائب" : "إجازة")}</span> : <span className="self-muted">{dayShiftName ? localized("لم يُسجّل بعد", "Not recorded yet") : localized("بدون وردية", "No shift")}</span>}
              </div>
            </article>;
            })}
          </div>
        )}
      </section>

      <SelfPayslipsPanel refreshToken={payslipRefreshToken} />

      <div className="self-columns">
        <section className="self-panel">
          <div className="self-panel-heading"><div><span className="self-section-kicker"><MessageCircle size={15} />{" "}{translate("تواصل الفريق")}</span><h3>{translate("الرسائل الداخلية")}</h3></div><span className="self-count">{messages.length}</span></div>
          <form className="self-form" onSubmit={sendMessage}>
            <div className="self-field">
              <label htmlFor="self-recipient">{translate("إلى")}</label>
              <select id="self-recipient" value={recipientId} onChange={(event) => setRecipientId(event.target.value)} required>
                <option value="">{translate("اختر مستلمًا")}</option>
                {recipients.map((recipient) => <option key={recipient.id} value={recipient.id}>{(i18n.language === "en" ? recipient.display_name || recipient.display_name_ar : recipient.display_name_ar || recipient.display_name) || `${translate("مستخدم")} ${recipient.id}`}</option>)}
              </select>
            </div>
            {replyTo && <div className="self-replying">{translate("الرد على رسالة #")}{replyTo}<button type="button" onClick={() => setReplyTo(null)}>{translate("إلغاء")}</button></div>}
            <label className="self-field" htmlFor="self-message"><span>{translate("الرسالة")}</span><textarea id="self-message" value={messageBody} onChange={(event) => setMessageBody(event.target.value)} rows={3} maxLength={5000} placeholder={translate("اكتب رسالتك هنا…")} required /></label>
            <button className="self-submit" type="submit" disabled={busy === "message" || !recipientId || !messageBody.trim()}><Send size={16} />{busy === "message" ? translate("جارٍ الإرسال…") : translate("إرسال الرسالة")}</button>
          </form>
          <div className="self-list">
            {loading && !messages.length ? <div className="self-empty">{translate("جارٍ تحميل الرسائل…")}</div> : !messages.length ? <div className="self-empty">{translate("لا توجد رسائل بعد.")}</div> : messages.map((message) => (
              <article className={`self-message ${!message.read_at && message.recipient_id === user.id ? "is-unread" : ""}`} key={message.id}>
                <div className="self-message-top"><strong>{message.sender_id === user.id ? <><ArrowUpLeft size={13} />{" "}{translate("إلى")}{" "}{message.recipient_name}</> : <><ArrowDownLeft size={13} />{" "}{translate("من")}{" "}{message.sender_name}</>}</strong><time dateTime={message.created_at}>{dateTime(message.created_at)}</time></div>
                {message.reply_to_id && <small className="self-reply-reference">{translate("رد على رسالة سابقة")}</small>}
                <p>{message.body}</p>
                <div className="self-message-actions">
                  <button type="button" onClick={() => { setReplyTo(message.id); if (message.sender_id !== user.id) setRecipientId(String(message.sender_id)); else setRecipientId(String(message.recipient_id)); }}><MessageCircle size={13} />{" "}{translate("رد")}</button>
                  {message.recipient_id === user.id && !message.read_at && <button type="button" disabled={busy === `read-${message.id}`} onClick={() => void markRead(message)}><Check size={13} /> {busy === `read-${message.id}` ? translate("جارٍ الحفظ…") : translate("تحديد كمقروءة")}</button>}
                  {message.read_at && message.sender_id === user.id && <small>{translate("قُرئت")}{" "}{dateTime(message.read_at)}</small>}
                </div>
              </article>
            ))}
          </div>
        </section>

        <section className="self-panel self-request-panel" id="self-request-panel">
          <div className="self-panel-heading"><div><span className="self-section-kicker"><FilePlus2 size={15} />{" "}{translate("خدمات الموظفين")}</span><h3>{translate("طلب إداري")}</h3></div></div>
          <form className="self-form" onSubmit={submitRequest}>
            <div className="self-form-grid">
              <div className="self-field">
                <label htmlFor="self-request-type">{translate("نوع الطلب")}</label>
                <select
                  id="self-request-type"
                  value={requestForm.type}
                  onChange={(event) => {
                    const nextType = event.target.value as RequestRecord["type"];
                    setRequestForm((current) => ({
                      ...current,
                      type: nextType,
                      ...(nextType === "correction" && !current.correction_date
                        ? { correction_date: correctionDayOptions[0]?.day || riyadhTodayIso() }
                        : {}),
                    }));
                  }}
                >
                  <option value="leave">{translate("إجازة")}</option>
                  <option value="permission">{translate("استئذان")}</option>
                  <option value="correction">{localized("تصحيح حضور", "Attendance correction")}</option>
                  <option value="other">{translate("أخرى")}</option>
                </select>
              </div>
              {requestForm.type !== "correction" && (
                <div className="self-field"><label htmlFor="self-request-title">{translate("العنوان")}</label><input id="self-request-title" value={requestForm.title} maxLength={200} onChange={(event) => setRequestForm({ ...requestForm, title: event.target.value })} required /></div>
              )}
              {requestForm.type === "correction" && (
                <div className="self-field">
                  <label htmlFor="self-request-correction-date">{localized("السجل / اليوم المراد تصحيحه", "Attendance record / day")}</label>
                  <select
                    id="self-request-correction-date"
                    value={requestForm.correction_date}
                    onChange={(event) => setRequestForm({ ...requestForm, correction_date: event.target.value })}
                    required
                  >
                    <option value="">{localized("اختر السجل…", "Select record…")}</option>
                    {correctionDayOptions.map((entry) => {
                      const summary = entry.events.length
                        ? entry.events.map((ev) => `${translate(actionNames[ev.action])} ${actionShortTime(ev.occurred_at)}`).join(" · ")
                        : entry.status === "absent"
                          ? translate("غائب")
                          : entry.status === "leave"
                            ? translate("إجازة")
                            : localized("بدون بصمة", "No punches");
                      return (
                        <option key={entry.day} value={entry.day}>
                          {entry.day} — {summary}
                        </option>
                      );
                    })}
                  </select>
                </div>
              )}
            </div>
            {requestForm.type === "correction" && (
              <div className="self-form-grid">
                <div className="self-field">
                  <label htmlFor="self-request-correction-action">{localized("العملية المراد تصحيحها", "Operation to correct")}</label>
                  <select
                    id="self-request-correction-action"
                    value={requestForm.correction_action}
                    onChange={(event) => setRequestForm({ ...requestForm, correction_action: event.target.value as AttendanceAction })}
                    required
                  >
                    {allAttendanceActions.map((action) => {
                      const existing = selectedCorrectionDay?.events.find((ev) => ev.action === action);
                      const suffix = existing
                        ? localized(` (الحالي: ${actionShortTime(existing.occurred_at)})`, ` (current: ${actionShortTime(existing.occurred_at)})`)
                        : localized(" (غير مسجل)", " (not recorded)");
                      return (
                        <option key={action} value={action}>
                          {correctionActionLabel(action)}{suffix}
                        </option>
                      );
                    })}
                  </select>
                </div>
                <div className="self-field">
                  <label htmlFor="self-request-correction-hour">{localized("الوقت الصحيح المطلوب", "Requested correct time")}</label>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                    <select
                      id="self-request-correction-hour"
                      dir="ltr"
                      aria-label={localized("الساعة", "Hour")}
                      value={requestForm.correction_hour}
                      onChange={(event) => setRequestForm({ ...requestForm, correction_hour: event.target.value })}
                      required
                    >
                      <option value="">{localized("الساعة", "Hour")}</option>
                      {HOUR_OPTIONS.map((hour) => (
                        <option key={hour} value={hour}>{hour}</option>
                      ))}
                    </select>
                    <select
                      id="self-request-correction-minute"
                      dir="ltr"
                      aria-label={localized("الدقيقة", "Minute")}
                      value={requestForm.correction_minute}
                      onChange={(event) => setRequestForm({ ...requestForm, correction_minute: event.target.value })}
                      required
                    >
                      {MINUTE_OPTIONS.map((minute) => (
                        <option key={minute} value={minute}>{minute}</option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
            )}
            {requestForm.type === "leave" && <div className="self-leave-date-fields">
              <label className="self-field" htmlFor="self-request-leave-start"><span>{translate("بداية الإجازة")}</span><input id="self-request-leave-start" type="date" value={requestForm.leave_start_date} max={requestForm.leave_end_date || undefined} onChange={(event) => setRequestForm({ ...requestForm, leave_start_date: event.target.value })} required /></label>
              <label className="self-field" htmlFor="self-request-leave-end"><span>{translate("نهاية الإجازة")}</span><input id="self-request-leave-end" type="date" value={requestForm.leave_end_date} min={requestForm.leave_start_date || undefined} onChange={(event) => setRequestForm({ ...requestForm, leave_end_date: event.target.value })} required /></label>
            </div>}
            <label className="self-field" htmlFor="self-request-details">
              <span>{requestForm.type === "correction" ? localized("ملاحظة / السبب (اختياري)", "Reason / note (optional)") : translate("التفاصيل")}</span>
              <textarea
                id="self-request-details"
                value={requestForm.details}
                onChange={(event) => setRequestForm({ ...requestForm, details: event.target.value })}
                rows={requestForm.type === "correction" ? 2 : 3}
                maxLength={5000}
                required={requestForm.type !== "correction"}
              />
            </label>
            <button className="self-submit" type="submit" disabled={busy === "request"}><Send size={16} />{busy === "request" ? translate("جارٍ الإرسال…") : translate("إرسال الطلب")}</button>
          </form>
          <div className="self-list">
            {!requests.length ? <div className="self-empty">{translate("لم ترسل أي طلبات حتى الآن.")}</div> : requests.map((request) => {
              const displayType = isAttendanceCorrectionRequest(request)
                ? translate("تصحيح حضور")
                : translate(requestNames[request.type] || request.type);
              return <article className="self-request" key={request.id}>
              <div className="self-request-top"><span className={`self-status status-${request.status}`}>{translate(requestStatus[request.status] || "قيد المراجعة")}</span><small>{displayType} · {dateTime(request.created_at)}</small></div>
              <h4>{request.title}</h4><p>{request.details}</p>
              {request.type === "leave" && (request.leave_start_date || request.leave_end_date) && <small className="self-request-leave-range">{leaveRangeLabel(request.leave_start_date, request.leave_end_date)}</small>}
              {request.type === "correction" && request.correction_date && request.correction_action && request.correction_time && (
                <small className="self-request-leave-range">
                  {localized("السجل", "Record")}: {request.correction_date} · {correctionActionLabel(request.correction_action)} ← <bdi dir="ltr">{request.correction_time}</bdi>
                </small>
              )}
              {request.response && <div className="self-response"><strong>{translate("رد الإدارة")}</strong><p>{request.response}</p></div>}
            </article>;
            })}
          </div>
        </section>
      </div>

      <section className="self-panel">
        <div className="self-panel-heading"><div><span className="self-section-kicker"><ShieldAlert size={15} />{" "}{translate("المتابعة الإدارية")}</span><h3>{translate("المخالفات")}</h3></div><span className="self-count">{violations.length}</span></div>
        {!violations.length ? <div className="self-empty">{translate("لا توجد مخالفات مسجلة.")}</div> : <div className="self-violation-list">
          {violations.map((violation) => <article className="self-violation" key={violation.id}>
            <div className="self-violation-mark"><ShieldAlert size={19} /></div>
            <div className="self-violation-content"><div className="self-violation-top"><strong>{violation.title}</strong><time dateTime={violation.created_at}>{dateTime(violation.created_at)}</time></div><p>{violation.details}</p></div>
            {violation.acknowledged_at
              ? <span className="self-acknowledged"><Check size={14} />{" "}{translate("تم الاطلاع")}{" "}{dateTime(violation.acknowledged_at)}</span>
              : <button className="self-ack-btn" type="button" disabled={busy === `violation-${violation.id}`} onClick={() => void acknowledge(violation)}>{busy === `violation-${violation.id}` ? translate("جارٍ الحفظ…") : translate("تأكيد الاطلاع")}</button>}
          </article>)}
        </div>}
      </section>
    </div>
  );
}
