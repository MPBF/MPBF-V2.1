import { useState } from "react";
import type { PayrollAdjustmentType } from "../../../../shared/payroll";

export function PayrollAdjustmentForm({ ar, employee, type, busy, onSubmit, onCancel }: {
  ar: boolean; employee: string; type: PayrollAdjustmentType; busy: boolean;
  onSubmit: (amount: number, unit: "days" | "hours", reason: string) => void; onCancel: () => void;
}) {
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const isReward = type === "reward_overtime";
  const unit: "days" | "hours" = isReward ? "hours" : "days";
  const tx = (arabic: string, english: string) => ar ? arabic : english;
  return <form className="mp-section mp-adjustment-card" aria-label={tx("تعديل إداري", "Administrative adjustment")} onSubmit={event => {
    event.preventDefault();
    if (Number(amount) > 0 && reason.trim()) onSubmit(Number(amount), unit, reason.trim());
  }}>
    <div className="mp-adjustment-head">
      <h3>{isReward
        ? tx("مكافأة إدارية (ساعات إضافية)", "Administrative reward (overtime hours)")
        : tx("خصم إداري (أيام غياب)", "Administrative deduction (absence days)")} — {employee}</h3>
      <p className="mp-helper-note">{isReward
        ? tx("تُضاف الساعات مباشرة إلى ساعات الموظف في المسير دون تغيير سجل الحضور.", "Hours are added directly to employee overtime without changing attendance.")
        : tx("تُضاف الأيام مباشرة إلى أيام غياب الموظف في المسير دون تغيير سجل الحضور.", "Days are added directly to employee absence without changing attendance.")}</p>
    </div>
    <fieldset className="mp-add-row" disabled={busy}>
      <label className="mp-field">
        {isReward ? tx("عدد الساعات", "Hours") : tx("عدد أيام الغياب", "Absence days")}
        <input autoFocus required type="number" min="0.01" max={isReward ? 744 : 30} step="0.01"
          placeholder={isReward ? tx("مثال: 4", "e.g. 4") : tx("مثال: 1", "e.g. 1")}
          value={amount} onChange={event => setAmount(event.target.value)} />
      </label>
      <label className="mp-field">{tx("السبب", "Reason")}
        <input required maxLength={1000} placeholder={tx("سبب المكافأة أو الخصم…", "Reason…")} value={reason} onChange={event => setReason(event.target.value)} />
      </label>
      <button className="mp-btn primary" type="submit" disabled={!reason.trim() || !(Number(amount) > 0)}>
        {busy ? tx("جارٍ الحفظ…", "Saving…") : isReward ? tx("حفظ المكافأة", "Save reward") : tx("حفظ الخصم", "Save deduction")}
      </button>
      <button className="mp-btn" type="button" onClick={onCancel}>{tx("إلغاء", "Cancel")}</button>
    </fieldset>
  </form>;
}
