import { AlertTriangle, Check, History, X, XCircle } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";

import i18n, { translate } from "../../i18n";
import { hrApi } from "../../lib/hr-api";
import { resolveCorrectionTimes, type CorrectionAction } from "../../lib/hr-correction-time";
import { riyadhDateTimeInput } from "../../lib/riyadh-time";
import {
  displayEmployeeName,
  displayShiftName,
  formatRiyadhClock,
  formatRiyadhDateTime,
  type CorrectionAuditLog,
  type DailyAttendanceRow,
} from "../../lib/hr-daily-types";

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0"));
const MINUTE_OPTIONS = Array.from({ length: 60 }, (_, minute) => String(minute).padStart(2, "0"));
const isCompleteTime = (value: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const timeParts = (value: string) => ({
  hour: value.match(/^(\d{2}):/)?.[1] ?? "",
  minute: value.match(/:(\d{2})$/)?.[1] ?? (value ? "" : "00"),
});

type ActionField = { id?: number; action: CorrectionAction; occurred_at: string };
type PendingCorrectionRequest = {
  id: number;
  user_id: number;
  title: string;
  details: string;
  correction_date: string | null;
  correction_action: CorrectionAction | null;
  correction_time: string | null;
  status: "pending" | "approved" | "rejected";
  response: string | null;
  created_at: string;
};

const toTimeValue = (iso: string | null | undefined) =>
  iso ? riyadhDateTimeInput(new Date(iso)).slice(11, 16) : "";

const actionLabel = (action: string, isEn: boolean) => {
  if (action === "check_in") return isEn ? "Check-in" : "حضور";
  if (action === "break_start") return isEn ? "Break start" : "بداية استراحة";
  if (action === "break_end") return isEn ? "Break end" : "نهاية استراحة";
  if (action === "check_out") return isEn ? "Check-out" : "انصراف";
  return action;
};

export default function AttendanceCorrectionModal({
  row,
  initialRequestId,
  onClose,
  onSaved,
}: {
  row: DailyAttendanceRow;
  initialRequestId?: number;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const isEn = i18n.language === "en";
  const tx = (ar: string, en: string) => (isEn ? en : ar);

  const byAction = (action: CorrectionAction) =>
    row.expectedEvents.filter((ev) => ev.action === action);

  const duplicateActions = (["check_in", "break_start", "break_end", "check_out"] as CorrectionAction[])
    .filter((action) => byAction(action).length > 1);

  const [checkIn, setCheckIn] = useState<ActionField>(() => {
    const first = byAction("check_in")[0];
    return { ...(first ? { id: first.id } : {}), action: "check_in", occurred_at: toTimeValue(first?.occurredAt) };
  });
  const [checkOut, setCheckOut] = useState<ActionField>(() => {
    const first = byAction("check_out")[0];
    return { ...(first ? { id: first.id } : {}), action: "check_out", occurred_at: toTimeValue(first?.occurredAt) };
  });
  const [breakStart, setBreakStart] = useState<ActionField>(() => {
    const first = byAction("break_start")[0];
    return { ...(first ? { id: first.id } : {}), action: "break_start", occurred_at: toTimeValue(first?.occurredAt) };
  });
  const [breakEnd, setBreakEnd] = useState<ActionField>(() => {
    const first = byAction("break_end")[0];
    return { ...(first ? { id: first.id } : {}), action: "break_end", occurred_at: toTimeValue(first?.occurredAt) };
  });
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [auditLogs, setAuditLogs] = useState<CorrectionAuditLog[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(true);
  const [pendingRequest, setPendingRequest] = useState<PendingCorrectionRequest | null>(null);

  useEffect(() => {
    let active = true;
    setLoadingLogs(true);
    Promise.all([
      hrApi<CorrectionAuditLog[]>(
        `/attendance-corrections?user_id=${row.userId}&shift_date=${encodeURIComponent(row.date)}&limit=20`,
      ).catch(() => [] as CorrectionAuditLog[]),
      hrApi<PendingCorrectionRequest[]>(
        `/correction-requests?user_id=${row.userId}&shift_date=${encodeURIComponent(row.date)}${initialRequestId ? `&request_id=${initialRequestId}` : ""}`,
      ).catch(() => [] as PendingCorrectionRequest[]),
    ])
      .then(([logs, requests]) => {
        if (!active) return;
        setAuditLogs(logs);
        const match = (initialRequestId
          ? requests.find((item) => item.id === initialRequestId && item.status === "pending")
          : null) ?? requests.find((item) => item.status === "pending") ?? null;
        setPendingRequest(match);
        if (match?.correction_action && match.correction_time && isCompleteTime(match.correction_time)) {
          const requestedTime = match.correction_time;
          const setter =
            match.correction_action === "check_in" ? setCheckIn
              : match.correction_action === "check_out" ? setCheckOut
                : match.correction_action === "break_start" ? setBreakStart
                  : setBreakEnd;
          setter((current) => ({ ...current, occurred_at: requestedTime }));
        }
      })
      .finally(() => {
        if (active) setLoadingLogs(false);
      });
    return () => {
      active = false;
    };
  }, [row.userId, row.date, initialRequestId]);

  const fields = [checkIn, checkOut, breakStart, breakEnd];

  const updateField = (action: CorrectionAction, part: "hour" | "minute", value: string) => {
    const setter =
      action === "check_in" ? setCheckIn
        : action === "check_out" ? setCheckOut
          : action === "break_start" ? setBreakStart
            : setBreakEnd;
    setter((current) => {
      if (part === "hour" && value === "") {
        return { ...current, occurred_at: "" };
      }
      const parts = timeParts(current.occurred_at);
      const next = { ...parts, [part]: value };
      const occurred_at =
        next.hour && next.minute ? `${next.hour}:${next.minute}`
          : next.hour ? `${next.hour}:`
            : next.minute && next.minute !== "00" ? `:${next.minute}` : "";
      return { ...current, occurred_at };
    });
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (duplicateActions.length > 0) return;
    if (fields.some((entry) => entry.occurred_at && !isCompleteTime(entry.occurred_at))) {
      setError(tx("أكمل اختيار الساعة والدقيقة لكل وقت تم تغييره.", "Choose both hour and minute for every edited time."));
      return;
    }
    if (!checkIn.occurred_at) {
      setError(tx("وقت الحضور مطلوب لحفظ السجل.", "Check-in time is required to save the record."));
      return;
    }
    if (breakEnd.occurred_at && !breakStart.occurred_at) {
      setError(tx("أدخل وقت بداية الاستراحة قبل وقت نهايتها.", "Enter break start time before break end time."));
      return;
    }
    if (checkOut.occurred_at && breakStart.occurred_at && !breakEnd.occurred_at) {
      setError(tx("أدخل وقت نهاية الاستراحة قبل تسجيل الانصراف.", "Enter break end time before recording check-out."));
      return;
    }

    setBusy(true);
    setError("");
    try {
      const resolved = resolveCorrectionTimes(
        fields.map((entry) => ({ id: entry.id, action: entry.action, time: entry.occurred_at })),
        row.date,
        row.expectedEvents.map((ev) => ({ id: ev.id, action: ev.action, occurred_at: ev.occurredAt })),
      );
      const eventsPayload = fields
        .filter((entry) => entry.occurred_at)
        .map((entry) => ({
          ...(entry.id ? { id: entry.id } : {}),
          action: entry.action,
          occurred_at: resolved[entry.action]!,
        }));

      await hrApi("/attendance-corrections", {
        method: "POST",
        body: JSON.stringify({
          session_id: row.sessionId,
          user_id: row.userId,
          shift_date: row.date,
          reason: reason.trim() || (pendingRequest
            ? `موافقة على طلب التصحيح #${pendingRequest.id}`
            : ""),
          expected_events: row.expectedEvents.map((ev) => ({ id: ev.id, updated_at: ev.updatedAt })),
          events: eventsPayload,
        }),
      });
      if (pendingRequest) {
        await hrApi(`/correction-requests/${pendingRequest.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            status: "approved",
            response: reason.trim() || undefined,
            skip_apply: true,
          }),
        });
        window.dispatchEvent(new Event("notifications-changed"));
      }
      onSaved(pendingRequest
        ? tx("تمت الموافقة على طلب التصحيح وحفظ السجل وإشعار الموظف.", "Correction request approved, record saved, and employee notified.")
        : tx("تم حفظ التصحيح الإداري وتسجيله في سجل التدقيق.", "Administrative correction saved and logged to audit trail."));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleRejectRequest = async () => {
    if (!pendingRequest) return;
    setBusy(true);
    setError("");
    try {
      await hrApi(`/correction-requests/${pendingRequest.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          status: "rejected",
          response: reason.trim() || undefined,
        }),
      });
      window.dispatchEvent(new Event("notifications-changed"));
      onSaved(tx("تم رفض طلب التصحيح وإشعار الموظف.", "Correction request rejected and employee notified."));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const breakConflict =
    (Boolean(breakEnd.occurred_at) && !breakStart.occurred_at) ||
    (Boolean(checkOut.occurred_at) && Boolean(breakStart.occurred_at) && !breakEnd.occurred_at);

  const canSubmit =
    !busy &&
    duplicateActions.length === 0 &&
    isCompleteTime(checkIn.occurred_at) &&
    !fields.some((entry) => entry.occurred_at && !isCompleteTime(entry.occurred_at)) &&
    !breakConflict;

  return (
    <div
      className="hr-modal-backdrop is-top"
      onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}
    >
      <form className="hr-modal hr-correction-modal hr-correction-modal-wide" onSubmit={handleSubmit}>
        <header>
          <div>
            <span>{tx("تصحيح إداري موثّق", "AUDITED ADMINISTRATIVE CORRECTION")}</span>
            <h3>{displayEmployeeName(row)}</h3>
          </div>
          <button type="button" disabled={busy} onClick={onClose} aria-label={translate("إغلاق")}>
            <X />
          </button>
        </header>

        <div className="hr-correction-employee">
          <div>
            <span>{tx("التاريخ المحاسبي", "Accounting date")}</span>
            <strong>{row.date}</strong>
          </div>
          <div>
            <span>{tx("الوردية", "Shift")}</span>
            <strong>
              {displayShiftName(row)}
              {row.shiftStartTime && row.shiftEndTime ? ` (${row.shiftStartTime}–${row.shiftEndTime})` : ""}
            </strong>
          </div>
        </div>

        {pendingRequest && (
          <div
            className="hr-correction-original-box"
            role="status"
            style={{
              background: "color-mix(in srgb, var(--accent, #08756e) 10%, transparent)",
              borderColor: "color-mix(in srgb, var(--accent, #08756e) 35%, transparent)",
            }}
          >
            <strong>
              {tx(
                `طلب تصحيح معلق من الموظف (#${pendingRequest.id}) — تم تعبئة الوقت المقترح:`,
                `Pending employee correction request (#${pendingRequest.id}) — requested time pre-filled:`,
              )}
            </strong>
            <p style={{ margin: "6px 0 0", fontSize: 13 }}>
              {pendingRequest.correction_action ? actionLabel(pendingRequest.correction_action, isEn) : "—"}
              {" ← "}
              <strong dir="ltr">{pendingRequest.correction_time || "—"}</strong>
              {pendingRequest.details ? ` · ${pendingRequest.details}` : ""}
            </p>
          </div>
        )}

        <div className="hr-correction-original-box">
          <strong>{tx("الأوقات الأصلية المسجلة (تُحفظ في سجل التدقيق):", "Original recorded timestamps (preserved in audit log):")}</strong>
          {row.expectedEvents.length ? (
            <ul>
              {row.expectedEvents.map((ev) => (
                <li key={ev.id}>
                  <span>{actionLabel(ev.action, isEn)}</span>
                  <time dir="ltr">{formatRiyadhClock(ev.occurredAt, row.date)}</time>
                  {ev.siteName ? <small>{ev.siteName}</small> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted-text">{tx("لا توجد بصمات أصلية لهذا اليوم.", "No original punches recorded for this date.")}</p>
          )}
        </div>

        {error && (
          <div className="hr-alert error" role="alert" style={{ margin: "10px 18px 0" }}>
            <AlertTriangle size={16} />
            {error}
          </div>
        )}

        {duplicateActions.length > 0 && (
          <div className="hr-correction-blocking" role="alert">
            <AlertTriangle size={18} />
            <div>
              <strong>{tx("توجد حركات مكررة في هذا السجل.", "Duplicate actions detected in this record.")}</strong>
              <p>
                {tx(
                  "تحتوي السجلات التاريخية على حركات مكررة؛ تم الاحتفاظ بكل الحركات لحماية سجل التدقيق.",
                  "Historical records contain duplicate actions. All events are preserved for audit integrity.",
                )}
              </p>
            </div>
          </div>
        )}

        <div className="hr-correction-fields">
          {fields.map((entry, idx) => {
            const labels = [
              tx("حضور", "Check-in"),
              tx("انصراف", "Check-out"),
              tx("بداية استراحة", "Break start"),
              tx("نهاية استراحة", "Break end"),
            ];
            const required = entry.action === "check_in";
            const parts = timeParts(entry.occurred_at);
            const partial = Boolean(entry.occurred_at) && !isCompleteTime(entry.occurred_at);
            const complete = isCompleteTime(entry.occurred_at);
            return (
              <div
                className={`hr-correction-time-field ${complete ? "is-complete" : required ? "needs-correction" : ""}`}
                key={entry.action}
              >
                <span>
                  {labels[idx]}
                  {required ? <b aria-hidden="true"> *</b> : null}
                </span>
                <div className="hr-correction-time-controls">
                  <label>
                    <span>{tx("س", "Hr")}</span>
                    <select
                      dir="ltr"
                      required={required || partial}
                      value={parts.hour}
                      disabled={duplicateActions.length > 0 || busy}
                      onChange={(e) => updateField(entry.action, "hour", e.target.value)}
                    >
                      <option value="">{tx("س", "Hr")}</option>
                      {HOUR_OPTIONS.map((hour) => (
                        <option key={hour} value={hour}>{hour}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>{tx("د", "Min")}</span>
                    <select
                      dir="ltr"
                      required={required || partial}
                      value={parts.minute}
                      disabled={duplicateActions.length > 0 || busy}
                      onChange={(e) => updateField(entry.action, "minute", e.target.value)}
                    >
                      <option value="">{tx("د", "Min")}</option>
                      {MINUTE_OPTIONS.map((minute) => (
                        <option key={minute} value={minute}>{minute}</option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>
            );
          })}
        </div>

        {isCompleteTime(checkIn.occurred_at) && !checkOut.occurred_at && (
          <p className="hr-helper-note" style={{ margin: "0 18px 8px" }} role="note">
            {tx(
              "سيُحفظ بدون انصراف كسجل غير مكتمل حتى استكماله.",
              "Saved without check-out as incomplete until completed.",
            )}
          </p>
        )}

        <div className="hr-correction-reason-box">
          <label>
            <span>
              {tx("سبب التصحيح الإداري (اختياري)", "Reason for correction (optional)")}
            </span>
            <textarea
              rows={2}
              maxLength={1000}
              value={reason}
              disabled={duplicateActions.length > 0 || busy}
              placeholder={tx("اختياري — مثال: نسيان بصمة الانصراف وتأكيد المشرف المباشر", "Optional — e.g. Forgot to punch out, confirmed by shift supervisor")}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
        </div>

        <div className="hr-correction-audit-history">
          <h4>
            <History size={15} /> {tx("سجل تدقيق التصحيحات لهذا اليوم", "Correction audit trail for this date")}
          </h4>
          {loadingLogs ? (
            <p className="muted-text">{tx("جارٍ تحميل سجل التدقيق…", "Loading audit trail…")}</p>
          ) : !auditLogs.length ? (
            <p className="muted-text">{tx("لا توجد تصحيحات سابقة لهذا اليوم.", "No previous corrections for this date.")}</p>
          ) : (
            <ul className="hr-audit-trail-list">
              {auditLogs.map((log) => {
                const actor = isEn
                  ? log.actor_name_en || log.actor_username || `#${log.actor_id}`
                  : log.actor_name_ar || log.actor_name_en || log.actor_username || `#${log.actor_id}`;
                return (
                  <li key={log.id}>
                    <div className="hr-audit-trail-meta">
                      <strong>{actor}</strong>
                      <time>{formatRiyadhDateTime(log.created_at)}</time>
                    </div>
                    {log.reason?.trim() ? <p className="hr-audit-trail-reason">{log.reason}</p> : null}
                    <div className="hr-audit-trail-diff">
                      <div>
                        <span>{tx("الأصل:", "Before:")}</span>{" "}
                        {log.original_events.length
                          ? log.original_events
                            .map((ev) => `${actionLabel(ev.action, isEn)} ${formatRiyadhClock(ev.occurred_at, row.date)}`)
                            .join(" · ")
                          : tx("بدون بصمات", "No punches")}
                      </div>
                      <div>
                        <span>{tx("بعد التصحيح:", "After:")}</span>{" "}
                        {log.corrected_events
                          .map((ev) => `${actionLabel(ev.action, isEn)} ${formatRiyadhClock(ev.occurred_at, row.date)}`)
                          .join(" · ")}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <footer>
          <button className="hr-primary" type="submit" disabled={!canSubmit}>
            <Check size={15} />{" "}
            {busy
              ? translate("جارٍ الحفظ…")
              : pendingRequest
                ? tx("موافقة وحفظ التصحيح", "Approve & save correction")
                : tx("حفظ التصحيح", "Save correction")}
          </button>
          {pendingRequest && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleRejectRequest()}
              style={{ color: "#b91c1c", borderColor: "rgba(185, 28, 28, 0.35)" }}
            >
              <XCircle size={15} />{" "}
              {tx("رفض الطلب", "Reject request")}
            </button>
          )}
          <button type="button" disabled={busy} onClick={onClose}>
            {translate("إغلاق")}
          </button>
        </footer>
      </form>
    </div>
  );
}
