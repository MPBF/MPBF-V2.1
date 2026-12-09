import { useState } from "react";
import type { PayrollAdjustmentType } from "../../../../shared/payroll";

export function PayrollAdjustmentForm({ ar, employee, type, busy, onSubmit, onCancel }: {
  ar: boolean; employee: string; type: PayrollAdjustmentType; busy: boolean;
  onSubmit: (amount: number, unit: "days" | "hours", reason: string) => void; onCancel: () => void;
}) {
  const [amount, setAmount] = useState("");
  const [unit, setUnit] = useState<"days" | "hours">("hours");
  const [reason, setReason] = useState("");
  const tx = (arabic: string, english: string) => ar ? arabic : english;
  return <form className="mp-section" aria-label={tx("تعديل مالي موثق", "Audited payroll adjustment")} onSubmit={event => {
    event.preventDefault();
    if (Number(amount) > 0 && reason.trim()) onSubmit(Number(amount), unit, reason.trim());
  }}>
    <h3>{type === "reward_overtime" ? tx("مكافأة بساعات إضافي", "Reward as overtime hours")
      : tx("خصم بأيام أو ساعات غياب", "Deduction as absence days or hours")} — {employee}</h3>
    <p>{tx("يُضاف التعديل إلى الحضور الأصلي، ويحفظ مع السبب والمستخدم والتوقيت، ولا يغيّر سجل الحضور.",
      "Adds to original attendance and records reason, acting user and time. Does not change attendance.")}</p>
    <fieldset className="mp-add-row" disabled={busy}>
      <label className="mp-field">{tx("الكمية المضافة", "Added quantity")}
        <input autoFocus required type="number" min="0.01" max={unit === "days" ? 30 : 744} step="0.01"
          value={amount} onChange={event => setAmount(event.target.value)} />
      </label>
      {type === "deduction_absence" && <label className="mp-field">{tx("الوحدة", "Unit")}
        <select value={unit} onChange={event => setUnit(event.target.value as "days" | "hours")}>
          <option value="hours">{tx("ساعات", "Hours")}</option><option value="days">{tx("أيام", "Days")}</option>
        </select>
      </label>}
      <label className="mp-field">{tx("السبب الإلزامي", "Required reason")}
        <input required maxLength={1000} value={reason} onChange={event => setReason(event.target.value)} />
      </label>
      <button className="mp-btn primary" type="submit" disabled={!reason.trim() || !(Number(amount) > 0)}>{tx("معاينة الإضافة", "Preview addition")}</button>
      <button className="mp-btn" type="button" onClick={onCancel}>{tx("إلغاء", "Cancel")}</button>
    </fieldset>
  </form>;
}
