import { Check, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { intlLocale } from "../../i18n";
import type { PayrollChange, PayrollPreview as PayrollPreviewData } from "../../../../shared/payroll";

type ImportDiff = {
  added: number[];
  updated: number[];
  removed: number[];
  names: (ids: number[]) => string;
};
type Props = {
  preview: PayrollPreviewData;
  ar: boolean;
  canManage: boolean;
  busy: boolean;
  isImport: boolean;
  importDiff: ImportDiff | null;
  tx: (arabic: string, english: string) => string;
  number: Intl.NumberFormat;
  money: (value: string | number | undefined) => string;
  employeeName: (userId: number) => string;
  displayRaw: (raw: string) => string;
  onCommit: () => void;
  onCancel: () => void;
};

export function PayrollPreview({
  preview, ar, canManage, busy, isImport, importDiff, tx, number, money, employeeName, displayRaw, onCommit, onCancel,
}: Props) {
  const totals = Object.values(preview.totals);
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    section.current?.focus({ preventScroll: true });
    section.current?.scrollIntoView({ block: "start", behavior: "instant" });
  }, [preview.id]);
  return <section ref={section} tabIndex={-1} className="mp-preview" aria-label={tx("معاينة قبل تأكيد الحفظ", "Preview before commit")}>
    <div className="mp-section-head">
      <div><span className="mp-eyebrow">{tx("مراجعة قبل التنفيذ", "REVIEW BEFORE COMMIT")}</span><h3>{tx("تحقق من المعاينة", "Review the preview")}</h3>
        <p>{tx("لم يتغير المسير المحفوظ بعد. التأكيد أدناه هو الخطوة الوحيدة التي تحفظ.", "Saved payroll is unchanged. The confirmation below is the only step that commits.")}</p>
      </div>
      <div className="mp-actions">
        {canManage && <button type="button" data-testid="payroll-commit-preview" className="mp-btn primary" disabled={busy} onClick={onCommit}>
          <Check size={15} aria-hidden="true" />{busy ? tx("جارٍ الحفظ…", "Saving…") : tx("تأكيد وحفظ المسير", "Confirm and save payroll")}
        </button>}
        <button type="button" data-testid="payroll-cancel-preview" className="mp-btn" disabled={busy} onClick={onCancel}>
          {tx("إلغاء المعاينة", "Cancel preview")} <X size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
    <div className="mp-preview-body">
      {isImport && importDiff && <section className="mp-import-diff" aria-label={tx("فروقات استبدال الموظفين", "Employee replacement differences")}>
        <h4>{tx("سيستبدل الاستيراد قائمة الشهر بالكامل", "Import replaces the entire month roster")}</h4>
        <div className="mp-import-counts">
          <span>{tx("إضافات", "Added")}: {number.format(importDiff.added.length)}</span>
          <span>{tx("تحديثات", "Updated")}: {number.format(importDiff.updated.length)}</span>
          <span>{tx("إزالات", "Removed")}: {number.format(importDiff.removed.length)}</span>
        </div>
        <p><strong>{tx("المضافون", "Added employees")}:</strong> {importDiff.names(importDiff.added)}</p>
        <p><strong>{tx("المحدّثون", "Updated employees")}:</strong> {importDiff.names(importDiff.updated)}</p>
        <p><strong>{tx("المزالون", "Removed employees")}:</strong> {importDiff.names(importDiff.removed)}</p>
      </section>}
      <div className="mp-preview-summary">
        <span>{tx("تغييرات", "Changes")}: {number.format(preview.changes.length)}</span>
        <span>{tx("قيد المراجعة", "Pending")}: {number.format(totals.reduce((sum, item) => sum + item.pending, 0))}</span>
        <span>{totals.length > 0 && totals.every((item) => item.ready) ? tx("المعاينة جاهزة", "Preview ready") : tx("المعاينة غير نهائية", "Preview not final")}</span>
        <span>{tx("صافي الرواتب", "Net payroll")}: {money(totals.reduce((sum, item) => sum + Number(item.net), 0))}</span>
        <span>{tx("المراجعة", "Revision")}: {number.format(preview.revision)}</span>
        <span>{tx("انتهاء المعاينة", "Preview expires")}: {new Intl.DateTimeFormat(intlLocale(), { dateStyle: "medium", timeStyle: "short" }).format(new Date(preview.expiresAt))}</span>
      </div>
      {!preview.changes.length ? <div className="mp-empty">{tx("لا توجد فروقات بين البيانات الحالية والمعاينة.", "No differences between the current data and this preview.")}
        </div> : <div className="mp-changes">{preview.changes.map((change: PayrollChange, index) => (
        <article className="mp-change" key={`${change.userId}-${change.date || "month"}-${index}`}>
          <div className="mp-change-meta"><strong>{employeeName(change.userId)}</strong>
            <small>ID {number.format(change.userId)}{change.date ? ` · ${change.date}` : ` · ${tx("بيانات شهرية", "monthly values")}`}</small>
          </div>
          <div className="mp-change-values">
            <div><b>{tx("قبل", "Before")}</b><pre dir={ar ? "rtl" : "ltr"}>{displayRaw(change.before)}</pre></div>
            <div><b>{tx("بعد", "After")}</b><pre dir={ar ? "rtl" : "ltr"}>{displayRaw(change.after)}</pre></div>
          </div>
        </article>
      ))}</div>}
    </div>
  </section>;
}
