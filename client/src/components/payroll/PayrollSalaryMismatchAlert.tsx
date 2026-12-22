import { AlertTriangle } from "lucide-react";
import type { PayrollSalaryField, PayrollSalaryMismatch } from "../../../../shared/payroll";

export function salaryFieldLabel(field: PayrollSalaryField, tx: (arabic: string, english: string) => string): string {
  if (field === "salary") return tx("الأساسي", "Base salary");
  if (field === "food") return tx("بدل الطعام", "Food allowance");
  return tx("البدلات الأخرى", "Other allowances");
}

export function PayrollSalaryMismatchAlert({
  mismatches,
  approved,
  tx,
  number,
  money,
  employeeName,
}: {
  mismatches: PayrollSalaryMismatch[];
  approved: boolean;
  tx: (arabic: string, english: string) => string;
  number: Intl.NumberFormat;
  money: (value: string | number | undefined) => string;
  employeeName: (userId: number) => string;
}) {
  if (!mismatches.length) return null;

  return (
    <section
      className="mp-alert warning mp-salary-mismatch"
      role="status"
      data-testid="payroll-salary-mismatch-alert"
      aria-label={tx("تنبيه اختلاف الرواتب عن السجل الحالي", "Salary register mismatch notice")}
    >
      <div className="mp-salary-mismatch-head">
        <AlertTriangle size={16} aria-hidden="true" />
        <strong>
          {tx(
            `تنبيه: يختلف الراتب أو البدلات عن سجل الرواتب الحالي لعدد ${number.format(mismatches.length)} ${mismatches.length === 1 ? "موظف" : "موظفين"}`,
            `Notice: ${number.format(mismatches.length)} ${mismatches.length === 1 ? "employee differs" : "employees differ"} from the current salary register`,
          )}
        </strong>
      </div>
      <p className="mp-salary-mismatch-note">
        {approved
          ? tx(
            "هذا الشهر معتمد ومقفل؛ القيم المحفوظة لقطة مستقلة لا تُعدَّل ولا يُعاد حسابها تلقائيًا، وقد يكون الاختلاف مقصودًا.",
            "This month is approved and locked; saved amounts are independent snapshots and are never modified or recalculated automatically. Differences may be intentional.",
          )
          : tx(
            "القيم المحفوظة في بند الشهر لقطات مستقلة لا تُعدَّل تلقائيًا؛ قد يكون الاختلاف مقصودًا.",
            "Saved monthly payroll amounts are independent snapshots and are not modified automatically; differences may be intentional.",
          )}
      </p>
      <ul className="mp-salary-mismatch-list">
        {mismatches.map((mismatch) => (
          <li
            key={mismatch.userId}
            className="mp-salary-mismatch-item"
            data-testid={`payroll-salary-mismatch-item-${mismatch.userId}`}
          >
            <div className="mp-salary-mismatch-person">
              <strong>{employeeName(mismatch.userId)}</strong>
              <small className="mp-sub">ID {number.format(mismatch.userId)}</small>
            </div>
            <div className="mp-salary-mismatch-diffs">
              {mismatch.fields.map((diff) => (
                <span
                  key={diff.field}
                  className="mp-salary-mismatch-chip"
                  data-testid={`payroll-salary-mismatch-${mismatch.userId}-${diff.field}`}
                >
                  <b>{salaryFieldLabel(diff.field, tx)}:</b>{" "}
                  <span>{tx("في المسير", "In payroll")}</span>{" "}
                  <span className="mp-money">{money(diff.entryAmount)}</span>
                  <span aria-hidden="true"> · </span>
                  <span>{tx("في سجل الرواتب", "In salary register")}</span>{" "}
                  <span className="mp-money">{money(diff.currentAmount)}</span>
                </span>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
