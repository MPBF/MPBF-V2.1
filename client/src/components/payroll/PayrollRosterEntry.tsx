import type { PayrollEmployee } from "../../../../shared/payroll";

type Props = {
  tx: (arabic: string, english: string) => string;
  choices: PayrollEmployee[];
  employeeName: (employee: PayrollEmployee) => string;
  search: string;
  selectedId: number | null;
  overtime: string;
  absence: string;
  attempted: boolean;
  rosterOpen: boolean;
  busy: boolean;
  preview: boolean;
  onOpenRoster: () => void;
  onCloseRoster: () => void;
  onSearch: (value: string) => void;
  onSelect: (employee: PayrollEmployee) => void;
  onOvertime: (value: string) => void;
  onAbsence: (value: string) => void;
  onSubmit: () => void;
};

const valid = (value: string, max: number) =>
  value.trim() !== "" && /^(?:\d{1,3})(?:\.\d{1,2})?$/.test(value) && Number(value) >= 0 && Number(value) <= max;

export function PayrollRosterEntry({
  tx, choices, employeeName, search, selectedId, overtime, absence, attempted, rosterOpen,
  busy, preview, onOpenRoster, onCloseRoster, onSearch, onSelect, onOvertime, onAbsence, onSubmit,
}: Props) {
  return (
    <div className="mp-add-row">
      <div className="mp-add-grid mt-[10px] mb-[10px] pt-[111px] pb-[111px]">
        <div className="mp-field mp-roster-wrap" onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onCloseRoster();
        }}>
          <label htmlFor="mp-add-employee">{tx("ابحث واختر من سجل الموظفين", "Search and select from employee roster")}</label>
          <input id="mp-add-employee" data-testid="payroll-employee-search" autoComplete="off" value={search}
            disabled={busy || preview} placeholder={tx("اكتب الاسم أو رقم المستخدم", "Type name or user ID")}
            role="combobox" aria-autocomplete="list" aria-expanded={rosterOpen} aria-controls={rosterOpen ? "mp-roster-results" : undefined}
            onKeyDown={(event) => {
              if (event.key === "Escape") { onCloseRoster(); return; }
              if (event.key === "ArrowDown") {
                event.preventDefault(); onOpenRoster();
                requestAnimationFrame(() => document.querySelector<HTMLButtonElement>("#mp-roster-results [role=option]")?.focus());
              }
            }}
            onFocus={onOpenRoster} onChange={(event) => onSearch(event.target.value)} />
          {rosterOpen && <div id="mp-roster-results" className="mp-roster-results" role="listbox" aria-label={tx("الموظفون المتاحون", "Available employees")}>
            {choices.slice(0, 30).map((person) => <button type="button" role="option" aria-selected={selectedId === person.id} key={person.id} disabled={busy || preview}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault(); document.getElementById("mp-add-employee")?.focus(); onCloseRoster();
                } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  const sibling = event.key === "ArrowDown" ? event.currentTarget.nextElementSibling : event.currentTarget.previousElementSibling;
                  (sibling as HTMLButtonElement | null)?.focus();
                }
              }}
              onClick={() => {
                onSelect(person);
                requestAnimationFrame(() => document.querySelector<HTMLInputElement>('[data-testid="payroll-add-overtime"]')?.focus());
              }}>
              {employeeName(person)} · ID {person.id}
            </button>)}
            {!choices.length && <div className="mp-empty">{tx("لا يوجد موظف مطابق أو أن جميع الموظفين موجودون.", "No matching employee, or all employees are already included.")}</div>}
          </div>}
        </div>
        <label className="mp-field">{tx("إجمالي ساعات الإضافي", "Total overtime hours")}
          <input data-testid="payroll-add-overtime" aria-invalid={attempted && !valid(overtime, 744)} aria-describedby={attempted && !valid(overtime, 744) ? "mp-add-overtime-error" : undefined}
            type="number" min="0" max="744" step="0.01" inputMode="decimal" value={overtime} disabled={!selectedId || busy || preview}
            onChange={(event) => onOvertime(event.target.value)} />
          {attempted && !valid(overtime, 744) && <small id="mp-add-overtime-error" className="mp-field-error">{tx("أدخل ساعات من 0 إلى 744.", "Enter 0–744 hours.")}</small>}
        </label>
        <label className="mp-field">{tx("إجمالي أيام الغياب", "Total absence days")}
          <input data-testid="payroll-add-absence" aria-invalid={attempted && !valid(absence, 30)} aria-describedby={attempted && !valid(absence, 30) ? "mp-add-absence-error" : undefined}
            type="number" min="0" max="30" step="0.01" inputMode="decimal" value={absence} disabled={!selectedId || busy || preview}
            onChange={(event) => onAbsence(event.target.value)} />
          {attempted && !valid(absence, 30) && <small id="mp-add-absence-error" className="mp-field-error">{tx("أدخل أيامًا من 0 إلى 30.", "Enter 0–30 days.")}</small>}
        </label>
        <button type="button" data-testid="payroll-add-employee-submit" className="mp-btn soft" disabled={!selectedId || busy || preview} onClick={onSubmit}>
          {tx("إضافة للمسودة", "Add to draft")}
        </button>
        <p className="mp-add-hint">{tx("يُستخدم الراتب والبدلات من سجل الرواتب. أدخل القيمتين صراحةً؛ الصفر صالح ولا تُضاف قائمة الموظفين تلقائيًا.", "Salary and allowances come from the salary register. Enter both values explicitly; zero is valid. Employees are never added automatically.")}</p>
      </div>
    </div>
  );
}
