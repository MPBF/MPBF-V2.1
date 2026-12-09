import { CalendarDays, Edit3, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import i18n, { translate } from "../../i18n";
import { hrApi } from "../../lib/hr-api";
import {
  displayEmployeeName,
  displayShiftName,
  formatHM,
  formatMinutesShort,
  formatRiyadhClock,
  STATUS_META,
  statusLabel,
  type DailyAttendanceResponse,
  type DailyAttendanceRow,
  type PeriodAttendanceSummaryRow,
} from "../../lib/hr-daily-types";
import { overtimeSourceLabel } from "../../../../shared/official-holidays";

export default function PeriodEmployeeDetailModal({
  employee,
  from,
  to,
  onClose,
  onCorrect,
  reloadVersion,
}: {
  employee: PeriodAttendanceSummaryRow;
  from: string;
  to: string;
  onClose: () => void;
  onCorrect: (row: DailyAttendanceRow) => void;
  reloadVersion: number;
}) {
  const isEn = i18n.language === "en";
  const tx = (ar: string, en: string) => (isEn ? en : ar);

  const [rows, setRows] = useState<DailyAttendanceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadDetails = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ from, to, user_id: String(employee.id) });
      const data = await hrApi<DailyAttendanceResponse>(`/daily-attendance?${params.toString()}`);
      setRows(data.rows);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setLoading(false);
    }
  }, [employee.id, from, to]);

  useEffect(() => {
    void loadDetails();
  }, [loadDetails, reloadVersion]);

  const hasLoaded = !loading || rows.length > 0;
  const scheduledDays = hasLoaded ? rows.filter((r) => r.isScheduledWorkday).length : employee.scheduledDays;
  const attendedDays = hasLoaded
    ? rows.filter((r) => r.status === "present" || r.status === "late" || r.status === "early_departure").length
    : employee.attendedDays;
  const absentDays = hasLoaded ? rows.filter((r) => r.status === "absent").length : employee.absentDays;
  const leaveDays = hasLoaded ? rows.filter((r) => r.status === "leave").length : employee.leaveDays;
  const incompleteDays = hasLoaded ? rows.filter((r) => r.status === "incomplete").length : employee.incompleteDays;
  const evaluable = attendedDays + absentDays + incompleteDays;
  const adherenceRate = hasLoaded
    ? (evaluable > 0 ? Math.min(100, Math.round((attendedDays / evaluable) * 1000) / 10) : null)
    : employee.adherenceRate;
  const totalRegular = rows.reduce((sum, r) => sum + r.regularMinutes, 0);
  const totalOvertime = rows.reduce((sum, r) => sum + r.overtimeMinutes, 0);
  const totalLate = rows.reduce((sum, r) => sum + r.lateMinutes, 0);
  const totalEarly = rows.reduce((sum, r) => sum + r.earlyDepartureMinutes, 0);

  return (
    <div className="hr-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="hr-modal hr-drilldown-modal" role="dialog" aria-modal="true">
        <header>
          <div>
            <span>
              <CalendarDays size={13} style={{ verticalAlign: "middle" }} />{" "}
              {from} ← {to}
            </span>
            <h3>{displayEmployeeName(employee)}</h3>
          </div>
          <button type="button" onClick={onClose} aria-label={translate("إغلاق")}>
            <X />
          </button>
        </header>

        <div className="hr-drilldown-kpis">
          <div>
            <span>{tx("أيام العمل المجدولة", "Scheduled")}</span>
            <strong>{scheduledDays}</strong>
          </div>
          <div>
            <span>{tx("أيام الحضور", "Attended")}</span>
            <strong>{attendedDays}</strong>
          </div>
          <div>
            <span>{tx("الغياب", "Absent")}</span>
            <strong className={absentDays ? "hr-negative" : ""}>{absentDays}</strong>
          </div>
          <div>
            <span>{tx("الإجازات", "Leaves")}</span>
            <strong>{leaveDays}</strong>
          </div>
          <div>
            <span>{tx("الساعات الأساسية", "Regular")}</span>
            <strong dir="ltr">{formatHM(totalRegular)}</strong>
          </div>
          <div>
            <span>{tx("الإضافي", "Overtime")}</span>
            <strong dir="ltr">{formatHM(totalOvertime)}</strong>
          </div>
          <div>
            <span>{tx("نسبة الالتزام", "Adherence")}</span>
            <strong>{adherenceRate == null ? "—" : `${adherenceRate}%`}</strong>
          </div>
        </div>

        {error && <div className="hr-alert error" style={{ margin: "10px 18px" }}>{error}</div>}

        <div className="hr-drilldown-body">
          {loading ? (
            <div className="hr-empty">{translate("جارٍ التحميل…")}</div>
          ) : (
            <div className="hr-table-wrap">
              <table className="hr-data-table hr-drilldown-table">
                <thead>
                  <tr>
                    <th>{tx("التاريخ", "Date")}</th>
                    <th>{tx("الوردية", "Shift")}</th>
                    <th>{tx("الحضور", "Check-in")}</th>
                    <th>{tx("الانصراف", "Check-out")}</th>
                    <th>{tx("الموقع", "Site")}</th>
                    <th>{tx("أساسي", "Regular")}</th>
                    <th>{tx("إضافي", "Overtime")}</th>
                    <th>{tx("تأخير", "Late")}</th>
                    <th>{tx("انصراف مبكر", "Early")}</th>
                    <th>{tx("الحالة", "Status")}</th>
                    <th>{tx("إجراء", "Action")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const tone = STATUS_META[row.status].tone;
                    return (
                      <tr key={row.key} className={row.status === "incomplete" || row.status === "absent" ? "hr-audit-overdue" : undefined}>
                        <td dir="ltr">{row.date}</td>
                        <td>{displayShiftName(row)}</td>
                        <td dir="ltr">{formatRiyadhClock(row.checkInAt, row.date)}</td>
                        <td dir="ltr">{formatRiyadhClock(row.checkOutAt, row.date)}</td>
                        <td>{row.siteName || "—"}</td>
                        <td dir="ltr" className="hr-audit-minutes">{row.actualMinutes > 0 ? formatHM(row.regularMinutes) : "—"}</td>
                        <td dir="ltr" className="hr-audit-minutes">
                          {row.overtimeMinutes > 0 ? formatHM(row.overtimeMinutes) : "—"}
                          {row.overtimeMinutes > 0 && row.overtimeSource ? (
                            <small className="hr-ot-source">
                              {overtimeSourceLabel(row.overtimeSource, isEn, isEn ? row.officialHolidayNameEn : row.officialHolidayNameAr)}
                            </small>
                          ) : null}
                        </td>
                        <td>{formatMinutesShort(row.lateMinutes)}</td>
                        <td>{formatMinutesShort(row.earlyDepartureMinutes)}</td>
                        <td>
                          <span className={`hr-daily-badge tone-${tone}`}>{statusLabel(row.status)}</span>
                          {row.isOfficialHoliday && (row.officialHolidayNameAr || row.officialHolidayNameEn) ? (
                            <small className="hr-ot-source">{isEn ? (row.officialHolidayNameEn || row.officialHolidayNameAr) : (row.officialHolidayNameAr || row.officialHolidayNameEn)}</small>
                          ) : null}
                        </td>
                        <td>
                          <button type="button" className="hr-icon-action" onClick={() => onCorrect(row)}>
                            <Edit3 size={14} /> {tx("تصحيح", "Correct")}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={5}><strong>{tx("الإجمالي المتطابق مع ملخص الفترة", "Total (reconciled with period summary)")}</strong></td>
                    <td dir="ltr" className="hr-audit-minutes"><strong>{formatHM(totalRegular)}</strong></td>
                    <td dir="ltr" className="hr-audit-minutes"><strong>{formatHM(totalOvertime)}</strong></td>
                    <td><strong>{formatMinutesShort(totalLate)}</strong></td>
                    <td><strong>{formatMinutesShort(totalEarly)}</strong></td>
                    <td colSpan={2} />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
