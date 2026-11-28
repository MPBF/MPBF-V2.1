import { Check, Save } from "lucide-react";
import { useState } from "react";

import { NOTIFICATION_VARIABLES, variableAllowed } from "../../../../shared/notification-variables";
import i18n from "../../i18n";
import { api } from "../../lib/app-api";

import type { WhatsAppTemplate } from "../../../../shared/notifications";

const tx = (ar: string, en: string) => i18n.language === "en" ? en : ar;

type Props = {
  template: WhatsAppTemplate;
  permissions: string[];
  canManage: boolean;
  onSaved: (template: WhatsAppTemplate) => void;
  onError: (message: string) => void;
};

export default function VariableMappingEditor({ template, permissions, canManage, onSaved, onError }: Props) {
  const savedSources = template.variable_mapping?.sources || [];
  const [sources, setSources] = useState<string[]>(() => Array.from(
    { length: template.parameter_count },
    (_, index) => savedSources[index] || "",
  ));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const mapping = template.variable_mapping;
  const mappingCurrent = Boolean(mapping?.valid
    && mapping.template_signature === template.template_signature
    && mapping.sources.length === template.parameter_count);

  const setSource = (index: number, value: string) => {
    setSources((current) => current.map((source, slot) => slot === index ? value : source));
    setSaved(false);
  };
  const save = async () => {
    if (!canManage || saving || template.status !== "APPROVED" || !template.supported || !template.template_signature || sources.length !== template.parameter_count || sources.some((source) => !source)) return;
    setSaving(true);
    setSaved(false);
    try {
      const updated = await api(`/notifications/templates/${template.id}/variables`, {
        method: "PUT",
        body: JSON.stringify({
          sources,
          template_signature: template.template_signature,
          expected_revision: mapping?.revision ?? null,
        }),
      });
      onSaved(updated as WhatsAppTemplate);
      setSaved(true);
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  if (!template.parameter_count) {
    return <div className="notify-note">{tx("هذا القالب لا يحتوي على متغيرات.", "This template has no variables.")}</div>;
  }

  return <div className="notify-variable-editor">
    <div className={`notify-note ${mappingCurrent ? "" : "warning"}`} role="status">
      <strong>{mappingCurrent ? tx("ربط المتغيرات محفوظ", "Variable mapping saved") : tx("يلزم ربط المتغيرات", "Variable mapping required")}</strong>
      <span>{mappingCurrent
        ? tx("يُحفظ الربط محلياً لهذا القالب واللغة؛ لا يُرسل إلى Meta.", "Saved locally for this template and language; this is not submitted to Meta.")
        : tx("عيّن مصدراً لكل خانة. يتطلب الإرسال ربطاً صالحاً يطابق نسخة القالب الحالية.", "Assign a source to every slot. Sending requires a valid mapping for the current template version.")}</span>
    </div>
    <div className="notify-variable-map-grid">
      {sources.map((source, index) => {
        const id = `variable-map-${template.id}-${index}`;
        return <div className="field" key={id}>
          <label htmlFor={id}>{tx("مصدر المتغير", "Variable source")} <span dir="ltr">{`{{${index + 1}}}`}</span></label>
          <select id={id} value={source} disabled={!canManage || saving || template.status !== "APPROVED" || !template.supported} onChange={(event) => setSource(index, event.target.value)}>
            <option value="">{tx("اختر مصدراً", "Choose a source")}</option>
            {NOTIFICATION_VARIABLES.map((definition) => {
              const allowed = variableAllowed(definition, permissions);
              const label = i18n.language === "en" ? definition.en : definition.ar;
              return <option key={definition.key} value={definition.key} disabled={!allowed}>
                {label}{!allowed ? ` · ${tx("لا توجد صلاحية", "No permission")}` : ""}
              </option>;
            })}
          </select>
        </div>;
      })}
    </div>
    {canManage && <div className="notify-toolbar">
      <button type="button" className="btn btn-primary" disabled={saving || template.status !== "APPROVED" || !template.supported || !template.template_signature || sources.some((source) => !source)} onClick={() => void save()}>
        {saved ? <Check size={16} /> : <Save size={16} />}
        {saving ? tx("جارٍ الحفظ…", "Saving…") : saved ? tx("تم الحفظ", "Saved") : tx("حفظ ربط المتغيرات", "Save variable mapping")}
      </button>
      {!template.template_signature && <small className="cell-sub">{tx("تتطلب مزامنة القالب أولاً.", "Synchronize the template before assigning variables.")}</small>}
    </div>}
  </div>;
}
