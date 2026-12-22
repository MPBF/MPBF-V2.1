import { useCallback, useEffect, useRef, useState } from "react";
import { CalendarDays, Check, Eye, Plus, RotateCw, ShieldCheck, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  OFFICIAL_HOLIDAY_TYPE_META,
  OFFICIAL_HOLIDAY_TYPES,
  type OfficialHolidayCalendarSnapshot,
  type OfficialHolidayEntry,
  type OfficialHolidayType,
} from "../../../../shared/official-holidays";
import { api } from "../../lib/app-api";
import { renderSettingsMessage, settingsMessage as message, settingsRequestError, type SettingsMessage } from "./settings-messages";

type HolidayDraftRow = {
  id: string;
  type: OfficialHolidayType;
  nameAr: string;
  nameEn: string;
  startDate: string;
  endDate: string;
  note: string;
};

type OfficialHolidaysResponse = {
  approved: OfficialHolidayCalendarSnapshot;
  draft: {
    holidays: OfficialHolidayEntry[];
    updatedAt: string | null;
    updatedBy: number | null;
    draftHash: string;
  };
  hasPendingDraft: boolean;
  canEditDraft: boolean;
  canApprove: boolean;
};

type PreviewDay = {
  date: string;
  weekday: number;
  holidayId: string;
  type: OfficialHolidayType;
  nameAr: string;
  nameEn: string;
  overlapsWeeklyRest: boolean;
  change: "added" | "unchanged";
};

type PreviewResponse = {
  draftHash: string;
  approvedRevision: number;
  weeklyRestDay: string;
  totalDays: number;
  overlappingRestDays: number;
  addedDates: string[];
  removedDates: string[];
  days: PreviewDay[];
};

const WEEKDAY_NAMES_AR = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
const WEEKDAY_NAMES_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function toDraftRows(entries: readonly OfficialHolidayEntry[]): HolidayDraftRow[] {
  return entries.map((entry) => ({
    id: entry.id,
    type: entry.type,
    nameAr: entry.nameAr,
    nameEn: entry.nameEn,
    startDate: entry.startDate,
    endDate: entry.endDate,
    note: entry.note ?? "",
  }));
}

function createBlankHoliday(type: OfficialHolidayType = "eid_al_fitr"): HolidayDraftRow {
  const meta = OFFICIAL_HOLIDAY_TYPE_META[type];
  return {
    id: `holiday-${crypto.randomUUID()}`,
    type,
    nameAr: meta.ar,
    nameEn: meta.en,
    startDate: "",
    endDate: "",
    note: "",
  };
}

export default function OfficialHolidaysSettings({ refreshToken }: { refreshToken: number }) {
  const { i18n } = useTranslation();
  const isEn = i18n.language.startsWith("en");
  const label = (ar: string, en: string) => (isEn ? en : ar);

  const [state, setState] = useState<OfficialHolidaysResponse | null>(null);
  const [draftRows, setDraftRows] = useState<HolidayDraftRow[]>([]);
  const [localDirty, setLocalDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [savingDraft, setSavingDraft] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [approving, setApproving] = useState(false);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [error, setError] = useState<SettingsMessage>("");
  const [statusMessage, setStatusMessage] = useState<SettingsMessage>("");
  const requestId = useRef(0);

  const load = useCallback(async () => {
    const req = ++requestId.current;
    setLoading(true);
    setError("");
    try {
      const response = (await api("/factory-attendance/official-holidays")) as OfficialHolidaysResponse;
      if (req !== requestId.current) return;
      setState(response);
      setDraftRows(toDraftRows(response.draft.holidays));
      setLocalDirty(false);
      setPreview(null);
    } catch (cause) {
      if (req === requestId.current) setError(settingsRequestError(cause));
    } finally {
      if (req === requestId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshToken]);

  const updateRow = (index: number, patch: Partial<HolidayDraftRow>) => {
    setDraftRows((current) => current.map((row, idx) => (idx === index ? { ...row, ...patch } : row)));
    setLocalDirty(true);
    setPreview(null);
    setStatusMessage("");
    setError("");
  };

  const changeRowType = (index: number, nextType: OfficialHolidayType) => {
    const prevRow = draftRows[index];
    const prevMeta = OFFICIAL_HOLIDAY_TYPE_META[prevRow.type];
    const nextMeta = OFFICIAL_HOLIDAY_TYPE_META[nextType];
    const keepCustomAr = prevRow.nameAr.trim() && prevRow.nameAr.trim() !== prevMeta.ar;
    const keepCustomEn = prevRow.nameEn.trim() && prevRow.nameEn.trim() !== prevMeta.en;
    updateRow(index, {
      type: nextType,
      nameAr: keepCustomAr ? prevRow.nameAr : nextMeta.ar,
      nameEn: keepCustomEn ? prevRow.nameEn : nextMeta.en,
    });
  };

  const addHoliday = () => {
    setDraftRows((current) => [...current, createBlankHoliday("eid_al_fitr")]);
    setLocalDirty(true);
    setPreview(null);
    setStatusMessage("");
    setError("");
  };

  const removeHoliday = (index: number) => {
    setDraftRows((current) => current.filter((_, idx) => idx !== index));
    setLocalDirty(true);
    setPreview(null);
    setStatusMessage("");
    setError("");
  };

  const payloadHolidays = () =>
    draftRows.map((row) => ({
      id: row.id,
      type: row.type,
      nameAr: row.nameAr.trim() || OFFICIAL_HOLIDAY_TYPE_META[row.type].ar,
      nameEn: row.nameEn.trim() || OFFICIAL_HOLIDAY_TYPE_META[row.type].en,
      startDate: row.startDate.trim(),
      endDate: row.endDate.trim() || row.startDate.trim(),
      ...(row.note.trim() ? { note: row.note.trim() } : {}),
    }));

  const saveDraft = async () => {
    if (!state?.canEditDraft || savingDraft) return;
    if (draftRows.some((row) => !row.startDate.trim())) {
      setError(message("أدخل تاريخ بداية كل عطلة قبل حفظ المسودة.", "Enter a start date for every holiday before saving the draft."));
      return;
    }
    setSavingDraft(true);
    setError("");
    setStatusMessage("");
    try {
      const response = (await api("/factory-attendance/official-holidays/draft", {
        method: "PUT",
        body: JSON.stringify({ holidays: payloadHolidays() }),
      })) as OfficialHolidaysResponse;
      setState(response);
      setDraftRows(toDraftRows(response.draft.holidays));
      setLocalDirty(false);
      setPreview(null);
      setStatusMessage(message(
        "تم حفظ مسودة تقويم العطل الرسمية. عاين التواريخ ثم اعتمدها بصلاحية الاعتماد لتصبح نافذة.",
        "Official holidays draft saved. Preview the dates and approve with approval permission to make them effective.",
      ));
    } catch (cause) {
      setError(settingsRequestError(cause));
    } finally {
      setSavingDraft(false);
    }
  };

  const runPreview = async () => {
    if (previewing) return;
    if (localDirty && state?.canEditDraft && draftRows.some((row) => !row.startDate.trim())) {
      setError(message("أدخل تاريخ بداية كل عطلة قبل المعاينة.", "Enter a start date for every holiday before previewing."));
      return;
    }
    setPreviewing(true);
    setError("");
    setStatusMessage("");
    try {
      const response = (await api("/factory-attendance/official-holidays/preview", {
        method: "POST",
        body: JSON.stringify(localDirty && state?.canEditDraft ? { holidays: payloadHolidays() } : {}),
      })) as PreviewResponse;
      setPreview(response);
    } catch (cause) {
      setError(settingsRequestError(cause));
    } finally {
      setPreviewing(false);
    }
  };

  const approveCalendar = async () => {
    if (!state?.canApprove || !preview || localDirty || approving) return;
    setApproving(true);
    setError("");
    setStatusMessage("");
    try {
      const response = (await api("/factory-attendance/official-holidays/approve", {
        method: "POST",
        body: JSON.stringify({ draftHash: preview.draftHash }),
      })) as OfficialHolidaysResponse;
      setState(response);
      setDraftRows(toDraftRows(response.draft.holidays));
      setLocalDirty(false);
      setPreview(null);
      setStatusMessage(message(
        `تم اعتماد تقويم العطل الرسمية (المراجعة ${response.approved.approvedRevision}). يُطبّق على الحضور والمسودات الجديدة فقط دون تغيير المسيرات المعتمدة.`,
        `Official holidays calendar approved (revision ${response.approved.approvedRevision}). Applies to new attendance and payroll drafts only without altering approved payroll.`,
      ));
      window.dispatchEvent(new Event("attendance:updated"));
    } catch (cause) {
      setError(settingsRequestError(cause));
    } finally {
      setApproving(false);
    }
  };

  const canCommitApproval = Boolean(
    state?.canApprove &&
    preview &&
    !localDirty &&
    preview.draftHash === state.draft.draftHash &&
    !approving,
  );

  return (
    <section className="panel settings-section" aria-labelledby="official-holidays-heading">
      <div className="panel-head">
        <div>
          <div className="eyebrow">{label("تقويم العطل الرسمية", "Official holidays calendar")}</div>
          <h3 id="official-holidays-heading">{label("العطل الرسمية المعتمدة للمصنع", "Approved factory official holidays")}</h3>
          <p className="cell-sub">
            {label(
              "مستقل عن يوم الراحة الأسبوعي. يشمل الأعياد والعطل الوطنية الرسمية فقط، وتُحتسب كامل ساعات العمل الفعلية خلالها كإضافي قياسي بمعامل المادة 107 دون غياب لمن لا يعمل ودون مضاعفة عند التداخل مع يوم الراحة. يُطبّق على الحضور والمسودات الجديدة فقط دون أثر رجعي.",
              "Independent from the weekly rest day. Covers official Eid and national holidays only; all actual worked hours count as standard Article 107 overtime with no absence for non-working staff and no double-counting on weekly rest days. Applies prospectively to new attendance and payroll drafts only.",
            )}
          </p>
        </div>
        <button type="button" className="btn" disabled={loading || savingDraft || approving} onClick={() => void load()}>
          <RotateCw size={15} /> {label("تحديث", "Refresh")}
        </button>
      </div>

      {error && <div className="error" role="alert">{renderSettingsMessage(error, isEn)}</div>}
      {statusMessage && <p className="success" role="status"><Check size={16} /> {renderSettingsMessage(statusMessage, isEn)}</p>}
      {loading && !state && <div role="status">{label("جارٍ تحميل تقويم العطل الرسمية…", "Loading official holidays calendar…")}</div>}

      {state && (
        <div className="settings-holidays-stack">
          <div className="settings-holidays-status">
            <div>
              <strong>
                <ShieldCheck size={16} aria-hidden="true" />{" "}
                {state.approved.approvedRevision > 0
                  ? label(
                      `التقويم المعتمد الحالي — المراجعة #${state.approved.approvedRevision} (${state.approved.holidays.length} عطلة)`,
                      `Current approved calendar — Revision #${state.approved.approvedRevision} (${state.approved.holidays.length} holidays)`,
                    )
                  : label("لا يوجد تقويم عطل رسمية معتمد بعد", "No approved official holidays calendar yet")}
              </strong>
              {state.approved.approvedAt && (
                <small className="cell-sub">
                  {label("آخر اعتماد:", "Last approved:")}{" "}
                  {new Date(state.approved.approvedAt).toLocaleString(isEn ? "en-GB" : "ar-SA")}
                  {state.approved.approvedByName ? ` · ${state.approved.approvedByName}` : ""}
                </small>
              )}
            </div>
            {state.hasPendingDraft && (
              <span className="settings-site-status is-draft">
                {label("توجد مسودة بانتظار المعاينة والاعتماد", "Draft awaiting preview & approval")}
              </span>
            )}
          </div>

          <div className="settings-holidays-editor">
            <div className="panel-head">
              <div>
                <h4>{label("مسودة تواريخ العطل الرسمية", "Official holiday dates draft")}</h4>
                <p className="cell-sub">
                  {label(
                    "لا يفترض النظام أي تواريخ تلقائيًا. أضف الأعياد والعطل الوطنية المعتمدة ثم احفظ المسودة وعاينها قبل الاعتماد.",
                    "No dates are assumed automatically. Add official Eid and national holidays, save the draft, and preview before approval.",
                  )}
                </p>
              </div>
              {state.canEditDraft && (
                <button type="button" className="btn btn-primary" disabled={savingDraft || approving} onClick={addHoliday}>
                  <Plus size={16} /> {label("إضافة عطلة رسمية", "Add official holiday")}
                </button>
              )}
            </div>

            {draftRows.length === 0 ? (
              <div className="empty-state">
                <CalendarDays size={20} aria-hidden="true" />
                <p>{label("لا توجد عطل مضافة في المسودة الحالية.", "No holidays in the current draft.")}</p>
              </div>
            ) : (
              <div className="settings-site-list">
                {draftRows.map((row, index) => (
                  <div className="settings-holiday-row" key={row.id}>
                    <label className="field">
                      <span>{label("نوع العطلة", "Holiday type")}</span>
                      <select
                        disabled={!state.canEditDraft || savingDraft || approving}
                        value={row.type}
                        onChange={(event) => changeRowType(index, event.target.value as OfficialHolidayType)}
                      >
                        {OFFICIAL_HOLIDAY_TYPES.map((type) => (
                          <option key={type} value={type}>
                            {isEn ? OFFICIAL_HOLIDAY_TYPE_META[type].en : OFFICIAL_HOLIDAY_TYPE_META[type].ar}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span>{label("الاسم بالعربية", "Arabic name")}</span>
                      <input
                        maxLength={120}
                        disabled={!state.canEditDraft || savingDraft || approving}
                        value={row.nameAr}
                        onChange={(event) => updateRow(index, { nameAr: event.target.value })}
                      />
                    </label>
                    <label className="field">
                      <span>{label("الاسم بالإنجليزية", "English name")}</span>
                      <input
                        maxLength={120}
                        disabled={!state.canEditDraft || savingDraft || approving}
                        value={row.nameEn}
                        onChange={(event) => updateRow(index, { nameEn: event.target.value })}
                      />
                    </label>
                    <label className="field">
                      <span>{label("من تاريخ", "Start date")}</span>
                      <input
                        type="date"
                        disabled={!state.canEditDraft || savingDraft || approving}
                        value={row.startDate}
                        onChange={(event) => {
                          const startDate = event.target.value;
                          updateRow(index, {
                            startDate,
                            endDate: !row.endDate || row.endDate < startDate ? startDate : row.endDate,
                          });
                        }}
                      />
                    </label>
                    <label className="field">
                      <span>{label("إلى تاريخ", "End date")}</span>
                      <input
                        type="date"
                        min={row.startDate || undefined}
                        disabled={!state.canEditDraft || savingDraft || approving}
                        value={row.endDate}
                        onChange={(event) => updateRow(index, { endDate: event.target.value })}
                      />
                    </label>
                    {state.canEditDraft && (
                      <button
                        type="button"
                        className="btn"
                        disabled={savingDraft || approving}
                        onClick={() => removeHoliday(index)}
                        aria-label={`${label("إزالة", "Remove")} ${row.nameAr}`}
                      >
                        <Trash2 size={15} /> {label("إزالة", "Remove")}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}

            <div className="settings-save-row">
              {state.canEditDraft && (
                <button type="button" className="btn" disabled={savingDraft || approving} onClick={() => void saveDraft()}>
                  {savingDraft ? label("جارٍ حفظ المسودة…", "Saving draft…") : label("حفظ المسودة", "Save draft")}
                </button>
              )}
              <button type="button" className="btn" disabled={previewing || savingDraft || approving} onClick={() => void runPreview()}>
                <Eye size={15} /> {previewing ? label("جارٍ تجهيز المعاينة…", "Preparing preview…") : label("معاينة التواريخ قبل الاعتماد", "Preview dates before approval")}
              </button>
              {state.canApprove ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!canCommitApproval}
                  onClick={() => void approveCalendar()}
                >
                  <ShieldCheck size={15} /> {approving ? label("جارٍ الاعتماد…", "Approving…") : label("اعتماد التقويم الرسمي", "Approve official calendar")}
                </button>
              ) : (
                <small className="cell-sub">
                  {label(
                    "اعتماد التقويم يتطلب صلاحية مستقلة (اعتماد تقويم العطل الرسمية).",
                    "Approving the calendar requires the separate Official Holidays Approval permission.",
                  )}
                </small>
              )}
            </div>
            {localDirty && state.canEditDraft && (
              <small className="cell-sub">
                {label("احفظ المسودة أولًا ثم عاين التواريخ لتفعيل زر الاعتماد.", "Save the draft first, then preview dates to enable approval.")}
              </small>
            )}
          </div>

          {preview && (
            <div className="settings-holiday-preview" role="region" aria-label={label("معاينة تواريخ العطل الرسمية", "Official holidays preview")}>
              <div className="panel-head">
                <div>
                  <h4>{label("معاينة التواريخ التفصيلية", "Expanded date preview")}</h4>
                  <p className="cell-sub">
                    {label(
                      `إجمالي الأيام: ${preview.totalDays} · مضافة: ${preview.addedDates.length} · مُزالة: ${preview.removedDates.length} · متداخلة مع يوم الراحة الأسبوعي: ${preview.overlappingRestDays} (لا يُحتسب الإضافي مرتين).`,
                      `Total days: ${preview.totalDays} · Added: ${preview.addedDates.length} · Removed: ${preview.removedDates.length} · Overlapping weekly rest day: ${preview.overlappingRestDays} (no double-counting).`,
                    )}
                  </p>
                </div>
              </div>
              {preview.days.length === 0 ? (
                <p className="cell-sub">{label("سيتم اعتماد تقويم فارغ (دون عطل رسمية نشطة).", "An empty calendar (no active official holidays) will be approved.")}</p>
              ) : (
                <div className="settings-holiday-preview-list">
                  {preview.days.map((day) => (
                    <div className="settings-holiday-preview-item" key={day.date}>
                      <strong dir="ltr">{day.date}</strong>
                      <span>{isEn ? WEEKDAY_NAMES_EN[day.weekday] : WEEKDAY_NAMES_AR[day.weekday]}</span>
                      <span>{isEn ? day.nameEn : day.nameAr}</span>
                      {day.overlapsWeeklyRest && (
                        <span className="settings-site-status is-draft">
                          {label("يصادف يوم الراحة (إضافي مرة واحدة)", "Coincides with weekly rest (counted once)")}
                        </span>
                      )}
                      {day.change === "added" && (
                        <span className="settings-site-status is-approved">
                          {label("جديد", "Added")}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {preview.removedDates.length > 0 && (
                <p className="cell-sub">
                  {label("تواريخ ستُزال من الاعتماد الجديد (دون تعديل السجلات السابقة):", "Dates removed from new approval (past records stay unchanged):")}{" "}
                  <span dir="ltr">{preview.removedDates.join(", ")}</span>
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
