import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { ArrowDownToLine, CalendarClock, Check, FileSpreadsheet, ShieldCheck, Upload } from "lucide-react";

import i18n from "../i18n";
import { hrApi } from "../lib/hr-api";
import type { AttendanceWorkbookPreview } from "../../../shared/attendance-workbook";
import "./attendance-workbook.css";

type Props = {
  month: string;
  userId: string;
  sectionId: string;
  disabled: boolean;
  onSaved: () => void;
};
type Operation = "download" | "preview" | "commit";

const copy = (ar: string, en: string) => i18n.language === "en" ? en : ar;
const languageHeader = () => (i18n.language === "en" ? "en" : "ar");
const monthQuery = (month: string, userId: string, sectionId: string) => new URLSearchParams({
  month,
  ...(userId ? { user_id: userId } : {}),
  ...(sectionId ? { section_id: sectionId } : {}),
}).toString();
const labels = [
  ["الحضور", "Check-in"],
  ["بدء الاستراحة", "Break start"],
  ["إنهاء الاستراحة", "Break end"],
  ["الانصراف", "Check-out"],
] as const;

async function serverError(response: Response, fallback: string) {
  const body = await response.json().catch(() => null) as { message?: unknown } | null;
  return typeof body?.message === "string" && body.message.trim() ? body.message : fallback;
}

function localTime(value: string | undefined) {
  return value?.trim() || "";
}

function employeeLabel(name: string | undefined, userId: number) {
  const value = name?.trim();
  if (!value || (i18n.language === "en" && /\p{Script=Arabic}/u.test(value))) {
    return i18n.language === "en" ? `User ID ${userId}` : `معرّف المستخدم ${userId}`;
  }
  return value;
}

export default function AttendanceWorkbook({ month, userId, sectionId, disabled, onSaved }: Props) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<AttendanceWorkbookPreview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState<Operation | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const sequence = useRef(0);
  const operationId = useRef(0);
  const locked = useRef(false);
  const operationRef = useRef<Operation | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const filterKey = `${month}|${userId}|${sectionId}`;
  const latestFilterKey = useRef(filterKey);
  latestFilterKey.current = filterKey;
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      sequence.current += 1;
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    sequence.current += 1;
    setPreview(null);
    setConfirmed(false);
    setFile(null);
    setError("");
    setNotice("");
    if (operationRef.current !== "commit") {
      abortRef.current?.abort();
      abortRef.current = null;
      locked.current = false;
      operationRef.current = null;
      operationId.current += 1;
      setBusy(null);
    }
  }, [filterKey]);

  const clearPreview = () => {
    sequence.current += 1;
    if (operationRef.current !== "commit") {
      abortRef.current?.abort();
      abortRef.current = null;
      locked.current = false;
      operationRef.current = null;
      operationId.current += 1;
      setBusy(null);
    }
    setPreview(null);
    setConfirmed(false);
    setError("");
    setNotice("");
  };

  const begin = (kind: Operation) => {
    if (disabled || locked.current) return null;
    locked.current = true;
    operationRef.current = kind;
    const id = ++operationId.current;
    const requestSequence = sequence.current;
    setBusy(kind);
    setError("");
    setNotice("");
    return { id, requestSequence, key: latestFilterKey.current };
  };

  const current = (request: { requestSequence: number; key: string }) =>
    mounted.current && sequence.current === request.requestSequence && latestFilterKey.current === request.key;

  const finish = (id: number) => {
    if (operationId.current !== id) return;
    locked.current = false;
    operationRef.current = null;
    abortRef.current = null;
    if (mounted.current) setBusy(null);
  };

  const download = async () => {
    const request = begin("download");
    if (!request) return;
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const response = await fetch(`/api/hr/attendance-workbook?${monthQuery(month, userId, sectionId)}`, {
        credentials: "include",
        headers: { "Accept-Language": languageHeader() },
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(await serverError(response, copy("تعذر تنزيل ملف الأوقات. حاول مرة أخرى.", "Could not download the times workbook. Please try again.")));
      }
      const blob = await response.blob();
      if (!current(request)) return;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `attendance-actual-${month}.xlsx`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1200);
      setNotice(copy("تم تنزيل ملف الأوقات المسجلة فعليًا.", "Actual recorded-times workbook downloaded."));
    } catch (cause) {
      if (current(request) && (cause as Error).name !== "AbortError") {
        setError(cause instanceof Error ? cause.message : copy("تعذر تنزيل ملف الأوقات. حاول مرة أخرى.", "Could not download the times workbook. Please try again."));
      }
    } finally {
      finish(request.id);
    }
  };

  const chooseFile = (event: ChangeEvent<HTMLInputElement>) => {
    const next = event.target.files?.[0] ?? null;
    // The selected File is kept in state; allow selecting that same edited file again.
    event.target.value = "";
    clearPreview();
    if (next && !/\.xlsx$/i.test(next.name)) {
      setFile(null);
      setError(copy("اختر ملف Excel بامتداد .xlsx.", "Choose an Excel workbook with an .xlsx extension."));
      event.target.value = "";
      return;
    }
    if (next && next.size > 3 * 1024 * 1024) {
      setFile(null);
      setError(copy("حجم الملف يتجاوز الحد الأقصى البالغ 3 ميجابايت.", "The file exceeds the 3 MiB size limit."));
      event.target.value = "";
      return;
    }
    setFile(next);
  };

  const requestPreview = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!file) {
      setError(copy("اختر ملف الأوقات الفعلية أولاً.", "Choose the actual-times workbook first."));
      return;
    }
    const request = begin("preview");
    if (!request) return;
    setPreview(null);
    setConfirmed(false);
    const controller = new AbortController();
    abortRef.current = controller;
    const form = new FormData();
    form.append("file", file);
    try {
      const response = await fetch(`/api/hr/attendance-workbook/preview?${monthQuery(month, userId, sectionId)}`, {
        method: "POST",
        credentials: "include",
        headers: { "Accept-Language": languageHeader() },
        body: form,
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(await serverError(response, copy("تعذر فحص الملف. حاول مرة أخرى.", "Could not review the workbook. Please try again.")));
      }
      const result = await response.json() as AttendanceWorkbookPreview;
      if (!current(request)) return;
      setPreview(result);
      setConfirmed(false);
      if (!result.errorCount && result.changedCount > 0) {
        setNotice(copy("اكتملت المراجعة. لا تُحفظ أي تغييرات قبل تأكيدك.", "Review is ready. No changes are saved until you confirm."));
      }
    } catch (cause) {
      if (current(request) && (cause as Error).name !== "AbortError") {
        setError(cause instanceof Error ? cause.message : copy("تعذر قراءة الملف.", "Could not read the workbook."));
      }
    } finally {
      finish(request.id);
    }
  };

  const commit = async () => {
    if (!preview || preview.errorCount > 0 || preview.changedCount < 1 || !confirmed || disabled || locked.current) return;
    const request = begin("commit");
    if (!request) return;
    try {
      const result = await hrApi<{ success: true; corrected: number }>("/attendance-workbook/commit", {
        method: "POST",
        headers: { "Accept-Language": languageHeader(), "Content-Type": "application/json" },
        body: JSON.stringify({ previewId: preview.id }),
      });
      if (!result.success) throw new Error(copy("لم يؤكد النظام حفظ التصحيحات.", "The system did not confirm that corrections were saved."));
      if (current(request)) {
        setPreview(null);
        setFile(null);
        setConfirmed(false);
        setNotice(copy(`تم تصحيح ${result.corrected} سجل حضور.`, `${result.corrected} attendance records corrected.`));
      }
      onSavedRef.current();
    } catch (cause) {
      if (current(request)) setError(cause instanceof Error ? cause.message : copy("تعذر حفظ التصحيحات. بقيت المراجعة متاحة لإعادة المحاولة.", "Could not save corrections. The review remains available to retry."));
    } finally {
      finish(request.id);
    }
  };

  const blockedPreview = Boolean(preview && (preview.errorCount > 0 || preview.changedCount < 1));
  return (
    <section className="attendance-workbook" aria-labelledby="attendance-workbook-title" aria-busy={Boolean(busy)}>
      <div className="attendance-workbook-top">
        <div className="attendance-workbook-heading">
          <span className="attendance-workbook-kicker"><CalendarClock size={15} />{copy("تدقيق ملف الشهر", "MONTHLY WORKBOOK REVIEW")}</span>
          <h3 id="attendance-workbook-title">{copy("تصحيح الأوقات الفعلية", "Correct actual times")}</h3>
          <p>{copy("راجع الأوقات المسجلة فعليًا قبل الحفظ. هذا المسار لتصحيح سجلات الحضور، وليس لاستيراد مسير الرواتب.", "Review actual recorded times before saving. This corrects attendance records; it is not a payroll import.")}</p>
        </div>
        <button type="button" className="attendance-workbook-download" onClick={() => void download()} disabled={disabled || !!busy}>
          <ArrowDownToLine size={17} />
          <span>{busy === "download" ? copy("جارٍ التنزيل…", "Downloading…") : copy("تنزيل قالب الشهر", "Download month workbook")}</span>
        </button>
      </div>

      <div className="attendance-workbook-guidance">
        <div><span className="attendance-workbook-guidance-mark"><ShieldCheck size={17} /></span><p>{copy("الخلايا الفارغة تُبقي القيمة الحالية كما هي. لا تُخمّن الأسماء؛ طابق الموظف باستخدام المعرّف.", "Blank cells preserve existing values. Names are not used to guess employees; match employees by ID.")}</p></div>
        <div><span className="attendance-workbook-guidance-mark"><CalendarClock size={17} /></span><p>{copy("الوردية الليلية تُسند إلى يوم بدايتها. لن يتغير مسير الرواتب المحفوظ.", "Overnight shifts belong to their shift start day. Saved payroll records are not changed.")}</p></div>
      </div>

      <form className="attendance-workbook-upload" onSubmit={(event) => void requestPreview(event)}>
        <label className="attendance-workbook-file" htmlFor="attendance-workbook-file">
          <span className="attendance-workbook-file-icon"><FileSpreadsheet size={20} /></span>
          <span className="attendance-workbook-file-copy"><strong>{file?.name ?? copy("اختر ملف الأوقات", "Choose a times workbook")}</strong><small>{file ? `${(file.size / 1024).toFixed(1)} KB` : copy("ملف Excel للشهر المحدد", "Excel file for the selected month")}</small></span>
          <span className="attendance-workbook-file-action">{copy("اختيار ملف", "Browse")}</span>
          <input id="attendance-workbook-file" type="file" accept=".xlsx" onChange={chooseFile} disabled={disabled || !!busy} />
        </label>
        <button type="submit" className="attendance-workbook-review" disabled={disabled || !!busy || !file}>
          <Upload size={16} />{busy === "preview" ? copy("جارٍ فحص الملف…", "Checking workbook…") : copy("فحص التغييرات", "Review changes")}
        </button>
      </form>

      {error && <p className="attendance-workbook-message is-error" role="alert">{error}</p>}
      {notice && !error && <p className="attendance-workbook-message is-success" role="status">{notice}</p>}

      {preview && <div className="attendance-workbook-preview" aria-live="polite">
        <div className="attendance-workbook-summary">
          <div><span>{copy("التغييرات", "Changes")}</span><strong>{preview.changedCount.toLocaleString()}</strong></div>
          <div className={preview.errorCount ? "has-errors" : ""}><span>{copy("أخطاء", "Errors")}</span><strong>{preview.errorCount.toLocaleString()}</strong></div>
          <div><span>{copy("دون تغيير", "Unchanged")}</span><strong>{preview.unchangedCount.toLocaleString()}</strong></div>
        </div>
        <div className="attendance-workbook-table-wrap" role="region" tabIndex={0} aria-label={copy("تفاصيل تغييرات الأوقات الفعلية", "Actual-times change details")}>
          <table className="attendance-workbook-table">
            <thead><tr>
              <th>{copy("الصف", "Row")}</th><th>{copy("الموظف", "Employee")}</th><th>{copy("يوم الوردية", "Shift day")}</th>
              {labels.map(([ar, en]) => <th key={ar}>{copy(ar, en)}</th>)}<th>{copy("النتيجة", "Result")}</th>
            </tr></thead>
            <tbody>{preview.rows.map((row) => <tr key={`${row.row}-${row.userId}-${row.date}`} className={row.error ? "has-error" : ""}>
              <td data-label={copy("الصف", "Row")}>{row.row}</td>
              <td data-label={copy("الموظف", "Employee")}><strong>{employeeLabel(row.name, row.userId)}</strong><small dir="ltr">#{row.userId}</small></td>
              <td data-label={copy("يوم الوردية", "Shift day")} dir="ltr">{row.date}</td>
              {labels.map(([, en], index) => <td key={en} data-label={copy(labels[index][0], en)}><span className="attendance-workbook-time-pair"><span dir="ltr">{localTime(row.before?.[index]) || "—"}</span><span aria-hidden="true">→</span><strong dir="ltr">{localTime(row.after?.[index]) || "—"}</strong></span></td>)}
              <td data-label={copy("النتيجة", "Result")}>{row.error ? <span className="attendance-workbook-row-error">{row.error}</span> : <span className="attendance-workbook-row-change"><Check size={14} />{copy("تغيير", "Change")}</span>}</td>
            </tr>)}</tbody>
          </table>
          {!preview.rows.length && <p className="attendance-workbook-no-rows">{copy("لا توجد صفوف تحتاج إلى مراجعة.", "There are no rows to review.")}</p>}
        </div>
        <div className="attendance-workbook-confirm-area">
          {blockedPreview ? <p role="status">{preview.errorCount > 0
            ? copy("لا يمكن الحفظ مع وجود أخطاء. صحح الملف وأعد فحصه.", "Saving is blocked while errors remain. Correct the workbook and review it again.")
            : copy("لا توجد تغييرات فعلية لحفظها.", "There are no actual changes to save.")}</p> : <>
            <label className="attendance-workbook-confirm">
              <input type="checkbox" checked={confirmed} disabled={disabled || !!busy} onChange={(event) => setConfirmed(event.target.checked)} />
              <span>{copy("أؤكد استبدال أوقات الحضور الفعلية بهذه القيم.", "I confirm replacing actual attendance times with these values.")}</span>
            </label>
            <button type="button" className="attendance-workbook-commit" onClick={() => void commit()} disabled={disabled || !!busy || !confirmed}>
              {busy === "commit" ? copy("جارٍ حفظ التصحيحات…", "Saving corrections…") : copy("حفظ تصحيحات الأوقات الفعلية", "Save actual-time corrections")}
            </button>
          </>}
          <small>{copy(`تنتهي صلاحية هذه المراجعة: ${new Intl.DateTimeFormat(i18n.language === "en" ? "en" : "ar", { calendar: "gregory", timeZone: "Asia/Riyadh", dateStyle: "medium", timeStyle: "short" }).format(new Date(preview.expiresAt))}`, `This review expires: ${new Intl.DateTimeFormat("en", { calendar: "gregory", timeZone: "Asia/Riyadh", dateStyle: "medium", timeStyle: "short" }).format(new Date(preview.expiresAt))}`)}</small>
        </div>
      </div>}
    </section>
  );
}
