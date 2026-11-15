import { useEffect, useState } from "react";

import { NOTIFICATION_VARIABLES, variableAllowed, type NotificationVariableValue } from "../../../../shared/notification-variables";
import i18n from "../../i18n";
import { api } from "../../lib/app-api";

import type { WhatsAppTemplate } from "../../../../shared/notifications";

const tx = (ar: string, en: string) => i18n.language === "en" ? en : ar;
type Option = { id: string; label: string };
type Props = {
  template: WhatsAppTemplate;
  values: NotificationVariableValue[];
  permissions: string[];
  disabled: boolean;
  onChange: (values: NotificationVariableValue[]) => void;
};

function VariableSlot({ source, index, value, permissions, disabled, onChange }: {
  source: string;
  index: number;
  value: NotificationVariableValue;
  permissions: string[];
  disabled: boolean;
  onChange: (value: NotificationVariableValue) => void;
}) {
  const definition = NOTIFICATION_VARIABLES.find((item) => item.key === source);
  const [search, setSearch] = useState("");
  const [options, setOptions] = useState<Option[]>([]);
  const [loading, setLoading] = useState(false);
  const [optionError, setOptionError] = useState("");
  const allowed = Boolean(definition && variableAllowed(definition, permissions));
  const recordKind = definition?.record;
  const label = definition ? (i18n.language === "en" ? definition.en : definition.ar) : source;
  const slotLabel = `${tx("المتغير", "Variable")} {{${index + 1}}}`;
  const inputType = definition?.kind === "number" ? "number" : definition?.kind === "date" ? "date" : definition?.kind === "time" ? "time" : "text";

  useEffect(() => {
    if (!recordKind || value.mode !== "record" || !allowed) {
      setOptions([]);
      setOptionError("");
      return;
    }
    let active = true;
    setLoading(true);
    setOptionError("");
    api(`/notifications/variables/options?kind=${recordKind}&search=${encodeURIComponent(search)}&language=${i18n.language === "en" ? "en" : "ar"}`)
      .then((result) => { if (active) setOptions((result.rows || []) as Option[]); })
      .catch((error) => { if (active) setOptionError((error as Error).message || tx("تعذر تحميل الخيارات.", "Could not load options.")); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [recordKind, value.mode, search, allowed]);

  const updateMode = (mode: NotificationVariableValue["mode"]) => onChange({ mode, value: mode === "auto" ? undefined : "" });
  return <fieldset className="notify-variable-slot" disabled={disabled}>
    <legend>{slotLabel}</legend>
    <div className="notify-variable-source">
      <span>{label}</span><span className="notify-tag">{tx("المصدر المحفوظ", "Saved source")}</span>
    </div>
    {!allowed && <p className="notify-inline-error" role="note">{tx("لا تملك صلاحية الوصول إلى هذا المصدر. لا يمكن تجاوزه بقيمة يدوية.", "You do not have permission for this source. A manual value cannot bypass that restriction.")}</p>}
    {allowed && <div className="notify-variable-mode">
      {!definition?.record && definition?.group !== "custom" && <label><input type="radio" name={`variable-mode-${index}`} checked={value.mode === "auto"} onChange={() => updateMode("auto")} />{tx("تلقائي", "Automatic")}</label>}
      <label><input type="radio" name={`variable-mode-${index}`} checked={value.mode === "manual"} onChange={() => updateMode("manual")} />{tx("قيمة يدوية", "Manual value")}</label>
      {recordKind && <label><input type="radio" name={`variable-mode-${index}`} checked={value.mode === "record"} onChange={() => updateMode("record")} />{tx("اختيار سجل", "Choose record")}</label>}
    </div>}
    {allowed && value.mode === "manual" && <div className="field">
      <label htmlFor={`variable-value-${index}`}>{tx("القيمة اليدوية", "Manual value")} · {label}</label>
      <input
        id={`variable-value-${index}`}
        type={inputType}
        inputMode={definition?.kind === "duration" ? "numeric" : undefined}
        pattern={definition?.kind === "duration" ? "[0-9]{1,4}:[0-5][0-9]" : undefined}
        placeholder={definition?.kind === "duration" ? "HH:MM" : undefined}
        value={value.value || ""}
        required
        onChange={(event) => onChange({ mode: "manual", value: event.target.value })}
      />
      <small className="cell-sub">
        {definition?.kind === "duration"
          ? tx("أدخل المدة بصيغة HH:MM.", "Enter duration as HH:MM.")
          : definition?.group === "calendar" && definition.kind === "date"
            ? tx("أدخل تاريخاً؛ سيُنسّق اليوم أو الشهر أو السنة حسب المتغير.", "Enter a date; day, month, or year is formatted for the mapped variable.")
            : tx("تُستخدم القيمة نفسها لجميع المستلمين المحددين.", "This value is shared by all selected recipients.")}
      </small>
    </div>}
    {allowed && value.mode === "record" && recordKind && <div className="field">
      <label htmlFor={`variable-record-search-${index}`}>{tx("البحث في السجلات", "Search records")} · {label}</label>
      <input id={`variable-record-search-${index}`} type="search" value={search} placeholder={tx("اكتب للبحث", "Type to search")} onChange={(event) => setSearch(event.target.value)} />
      <label htmlFor={`variable-record-${index}`}>{tx("السجل المحدد", "Selected record")}</label>
      <select id={`variable-record-${index}`} value={value.value || ""} required onChange={(event) => onChange({ mode: "record", value: event.target.value })}>
        <option value="">{loading ? tx("جارٍ التحميل…", "Loading…") : tx("اختر سجلاً", "Choose a record")}</option>
        {options.map((option) => <option value={option.id} key={option.id}>{option.label}</option>)}
      </select>
      {optionError && <small className="notify-inline-error" role="alert">{optionError}</small>}
      {!loading && !optionError && !options.length && <small className="cell-sub">{tx("لا توجد سجلات مطابقة.", "No matching records.")}</small>}
    </div>}
  </fieldset>;
}

export default function VariableValueFields({ template, values, permissions, disabled, onChange }: Props) {
  const mapping = template.variable_mapping;
  const sources = mapping?.sources || [];
  if (!template.parameter_count) return null;
  if (!mapping?.valid || mapping.template_signature !== template.template_signature || sources.length !== template.parameter_count) return null;
  return <div className="notify-variable-values">
    <div className="notify-note">{tx("القيم اليدوية والسجلات المختارة تنطبق على جميع المستلمين. القيم التلقائية للمستلم والحضور تُحسب لكل موظف.", "Manual values and selected records apply to every recipient. Automatic recipient and attendance values are calculated per employee.")}</div>
    {sources.map((source, index) => <VariableSlot
      key={`${template.id}-${index}-${source}`}
      source={source}
      index={index}
      value={values[index] || { mode: "auto" }}
      permissions={permissions}
      disabled={disabled}
      onChange={(next) => onChange(values.map((current, slot) => slot === index ? next : current))}
    />)}
  </div>;
}
