import { useId } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { FileDown, MoreHorizontal, Printer, Trash2 } from "lucide-react";

export function PayrollRowActions({ employee, ar, disabled, exportReason, onReview, onPrint, onDownload, removeDisabled, onRemove }: {
  employee: string;
  ar: boolean;
  disabled: boolean;
  exportReason: string;
  onReview: () => void;
  onPrint: () => void;
  onDownload: () => void;
  removeDisabled: boolean;
  onRemove: () => void;
}) {
  const tx = (arabic: string, english: string) => ar ? arabic : english;
  const reasonId = useId();
  return <DropdownMenu.Root dir={ar ? "rtl" : "ltr"}>
    <DropdownMenu.Trigger asChild>
      <button type="button" className="mp-row-menu-trigger" aria-label={`${tx("إجراءات الموظف", "Actions for")} ${employee}`} aria-haspopup="menu">
        <MoreHorizontal size={18} aria-hidden="true" />
      </button>
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content className="mp-row-menu" align="end" sideOffset={5} collisionPadding={10}>
        <DropdownMenu.Label className="mp-row-menu-label">{employee}</DropdownMenu.Label>
        <DropdownMenu.Item className="mp-row-menu-item" onSelect={onReview}>{tx("تفاصيل الأيام", "Attendance details")}</DropdownMenu.Item>
        <DropdownMenu.Separator className="mp-row-menu-separator" />
        <DropdownMenu.Item className="mp-row-menu-item" disabled={disabled} aria-describedby={exportReason ? reasonId : undefined} onSelect={onPrint}>
          <Printer size={15} aria-hidden="true" />{tx("طباعة قسيمة الراتب", "Print payslip")}
        </DropdownMenu.Item>
        <DropdownMenu.Item className="mp-row-menu-item" disabled={disabled} aria-describedby={exportReason ? reasonId : undefined} onSelect={onDownload}>
          <FileDown size={15} aria-hidden="true" />{tx("تنزيل قسيمة PDF", "Download payslip PDF")}
        </DropdownMenu.Item>
        <DropdownMenu.Separator className="mp-row-menu-separator" />
        <DropdownMenu.Item data-testid="payroll-remove-employee" className="mp-row-menu-item" disabled={removeDisabled} onSelect={onRemove}>
          <Trash2 size={15} aria-hidden="true" />{tx("إزالة من المسير", "Remove from payroll")}
        </DropdownMenu.Item>
        {exportReason && <p id={reasonId} className="mp-row-menu-note">{exportReason}</p>}
        <DropdownMenu.Arrow className="mp-row-menu-arrow" />
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>;
}
