import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { PayrollEmployee } from "../../../../shared/payroll";

export type PayrollAddDraft = {
  key: string;
  search: string;
  selectedId: number | null;
  overtime: string;
  absence: string;
  attempted: boolean;
};

type Props = {
  tx: (arabic: string, english: string) => string;
  row: PayrollAddDraft;
  rowNumber: string;
  first: boolean;
  choices: PayrollEmployee[];
  employeeName: (employee: PayrollEmployee) => string;
  busy: boolean;
  preview: boolean;
  canManage: boolean;
  onChange: (key: string, field: keyof Omit<PayrollAddDraft, "key">, value: string | number | null | boolean) => void;
  onSubmit: (key: string) => void;
};

const valid = (value: string, max: number) =>
  value.trim() !== "" && /^(?:\d{1,3})(?:\.\d{1,2})?$/.test(value) && Number(value) >= 0 && Number(value) <= max;

export function PayrollRosterEntry({
  tx, row, rowNumber, first, choices, employeeName, busy, preview, canManage,
  onChange, onSubmit,
}: Props) {
  const id = useId().replace(/:/g, "");
  const inputId = `mp-add-employee-${id}`;
  const listId = `mp-roster-results-${id}`;
  const overtimeId = `mp-add-overtime-${id}`;
  const absenceId = `mp-add-absence-${id}`;
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const overtimeRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const suppressNextFocusOpen = useRef(false);
  const [open, setOpen] = useState(false);
  const [popup, setPopup] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);
  const selected = row.selectedId !== null;
  const disabled = busy || preview || !canManage;
  const openRoster = () => {
    if (disabled) return;
    setOpen(true);
  };

  useLayoutEffect(() => {
    if (!open || !inputRef.current) return;
    const place = () => {
      const rect = inputRef.current?.getBoundingClientRect();
      if (!rect) return;
      const tableRect = rootRef.current?.closest(".mp-table-scroll")?.getBoundingClientRect();
      const visibleLeft = Math.max(rect.left, tableRect?.left ?? 0, 0);
      const visibleRight = Math.min(rect.right, tableRect?.right ?? window.innerWidth, window.innerWidth);
      const visibleTop = Math.max(rect.top, tableRect?.top ?? 0, 0);
      const visibleBottom = Math.min(rect.bottom, tableRect?.bottom ?? window.innerHeight, window.innerHeight);
      if (visibleRight <= visibleLeft || visibleBottom <= visibleTop) {
        setOpen(false);
        setPopup(null);
        return;
      }
      const width = Math.min(rect.width, window.innerWidth - 16);
      const left = Math.max(8, Math.min(visibleLeft, window.innerWidth - width - 8));
      const below = window.innerHeight - visibleBottom;
      const above = visibleTop;
      const maxHeight = Math.max(100, Math.min(240, Math.max(below, above) - 12));
      const top = below >= Math.min(240, maxHeight) || below >= above
        ? visibleBottom + 4 : Math.max(8, visibleTop - maxHeight - 4);
      setPopup({ top, left, width, maxHeight });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const dismissOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target) || listRef.current?.contains(target)) return;
      setOpen(false);
    };
    const dismissOnFocusExit = (event: FocusEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target) || listRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("focusin", dismissOnFocusExit);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("focusin", dismissOnFocusExit);
    };
  }, [open]);

  const select = (person: PayrollEmployee) => {
    onChange(row.key, "selectedId", person.id);
    onChange(row.key, "search", `${employeeName(person)} · ID ${person.id}`);
    setOpen(false);
    requestAnimationFrame(() => overtimeRef.current?.focus());
  };

  return (
    <tr className="mp-entry-row">
      <td className="mp-col-select" />
      <td className="mp-row-number">{rowNumber}</td>
      <th scope="row" className="mp-employee-col mp-group-end">
        <div className="mp-entry-employee" ref={rootRef}>
          <input
            ref={inputRef}
            id={inputId}
            data-testid={first ? "payroll-employee-search" : `payroll-employee-search-${row.key}`}
            autoComplete="off"
            value={row.search}
            disabled={disabled}
            placeholder={tx("ابحث بالاسم أو الرقم", "Search name or ID")}
            role="combobox"
            aria-label={`${tx("ابحث واختر موظفًا", "Search and select employee")} ${rowNumber}`}
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            aria-activedescendant={undefined}
            onFocus={() => {
              if (suppressNextFocusOpen.current) {
                suppressNextFocusOpen.current = false;
                return;
              }
              openRoster();
            }}
            onChange={(event) => {
              onChange(row.key, "search", event.target.value);
              onChange(row.key, "selectedId", null);
              openRoster();
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setOpen(false);
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                openRoster();
                requestAnimationFrame(() => listRef.current?.querySelector<HTMLButtonElement>('[role="option"]')?.focus());
              }
            }}
          />
          {open && popup && typeof document !== "undefined" && createPortal(
            <div
              ref={listRef}
              id={listId}
              className="mp-roster-results mp-roster-results-portal"
              role="listbox"
              aria-label={tx("الموظفون المتاحون", "Available employees")}
              style={{ position: "fixed", top: popup.top, left: popup.left, width: popup.width, maxHeight: popup.maxHeight }}
            >
              {choices.slice(0, 30).map((person) => (
                <button
                  id={`${listId}-option-${person.id}`}
                  type="button"
                  role="option"
                  aria-selected={row.selectedId === person.id}
                  key={person.id}
                  disabled={disabled}
                  onMouseDown={(event) => event.preventDefault()}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.preventDefault();
                      setOpen(false);
                      suppressNextFocusOpen.current = true;
                      inputRef.current?.focus();
                    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                      event.preventDefault();
                      const sibling = event.key === "ArrowDown" ? event.currentTarget.nextElementSibling : event.currentTarget.previousElementSibling;
                      if (sibling instanceof HTMLButtonElement) sibling.focus();
                      else if (event.key === "ArrowUp") inputRef.current?.focus();
                    } else if (event.key === "Enter") {
                      event.preventDefault();
                      select(person);
                    }
                  }}
                  onClick={() => select(person)}
                >
                  {employeeName(person)} · ID {person.id}
                </button>
              ))}
              {!choices.length && <div className="mp-empty">{tx("لا يوجد موظف مطابق أو أن جميع الموظفين موجودون.", "No matching employee, or all employees are already included.")}</div>}
            </div>,
            document.body,
          )}
        </div>
      </th>
      <td className="mp-numeric"><span className="mp-entry-dash">—</span></td>
      <td>
        <input ref={overtimeRef} id={overtimeId} aria-label={`${tx("ساعات إضافي", "Overtime hours")} — ${rowNumber}`}
          data-testid={first ? "payroll-add-overtime" : `payroll-add-overtime-${row.key}`}
          className="mp-inline-input" aria-invalid={row.attempted && !valid(row.overtime, 744)}
          aria-describedby={row.attempted && !valid(row.overtime, 744) ? `${overtimeId}-error` : undefined}
          type="number" min="0" max="744" step="0.01" inputMode="decimal" value={row.overtime}
          disabled={!selected || disabled} onChange={(event) => onChange(row.key, "overtime", event.target.value)} />
        {row.attempted && !valid(row.overtime, 744) && <small id={`${overtimeId}-error`} className="mp-field-error">{tx("أدخل ساعات من 0 إلى 744.", "Enter 0–744 hours.")}</small>}
      </td>
      <td className="mp-group-end">
        <input id={absenceId} aria-label={`${tx("أيام غياب", "Absence days")} — ${rowNumber}`}
          data-testid={first ? "payroll-add-absence" : `payroll-add-absence-${row.key}`}
          className="mp-inline-input" aria-invalid={row.attempted && !valid(row.absence, 30)}
          aria-describedby={row.attempted && !valid(row.absence, 30) ? `${absenceId}-error` : undefined}
          type="number" min="0" max="30" step="0.01" inputMode="decimal" value={row.absence}
          disabled={!selected || disabled} onChange={(event) => onChange(row.key, "absence", event.target.value)} />
        {row.attempted && !valid(row.absence, 30) && <small id={`${absenceId}-error`} className="mp-field-error">{tx("أدخل أيامًا من 0 إلى 30.", "Enter 0–30 days.")}</small>}
      </td>
      <td className="mp-numeric"><span className="mp-entry-dash">—</span></td>
      <td className="mp-numeric mp-net-cell mp-group-end"><span className="mp-entry-dash">—</span></td>
      <td className="mp-col-actions">
        <button type="button" data-testid={first ? "payroll-add-employee-submit" : `payroll-add-employee-submit-${row.key}`}
          className="mp-btn soft mp-entry-add" disabled={!selected || disabled}
          title={tx("إضافة الموظف إلى المسودة", "Add employee to draft")}
          onClick={() => onSubmit(row.key)}>
          {tx("إضافة", "Add")}
        </button>
      </td>
    </tr>
  );
}
