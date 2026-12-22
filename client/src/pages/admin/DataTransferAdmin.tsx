import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ArrowLeftRight, Check, CheckCircle2, ChevronDown, Clock3, Download, FileArchive, FileSpreadsheet, FileText, RefreshCw, RotateCcw, Save, ShieldCheck, Upload, X } from "lucide-react";
import type { TransferApplyResult, TransferApproval, TransferFile, TransferMapping, TransferOperation, TransferPreview, TransferPreviewRow, TransferRow, TransferSchema, TransferTable, TransferTemplate } from "../../../../shared/data-transfer";
import "./DataTransferAdmin.css";
import DatabaseBackupsPanel from "./DatabaseBackupsPanel";
import { clearableMappingColumns, exactMappingSuggestions, mappedNullColumns, writableMappingColumns } from "../../lib/data-transfer-mapping";
import ImportRowRepair from "./ImportRowRepair";
import { analyticsFailure, trackEvent } from "../../lib/analytics";
import { useTransferNavigationGuard } from "../../lib/use-transfer-navigation-guard";

type Props = { refreshToken?: number; onDirtyChange?: (dirty: boolean) => void; onBusyChange?: (busy: boolean) => void };
type ErrorInfo = { message: string; detail: string };
class TransferRequestError extends Error { constructor(message:string,public status:number){super(message);} }
// Transfer values must not pass through the ordinary Arabic-digit normalizer.
async function api(path:string,options:RequestInit={}) {
  const response=await fetch(`/api${path}`,{credentials:"include",headers:{"Content-Type":"application/json"},...options});
  const body=await response.json();
  if(!response.ok)throw new TransferRequestError(body.message_en||body.message||"Transfer request failed",response.status);
  return body;
}

const groups: Record<string, [string, string]> = {
  catalogue: ["الكتالوج", "Catalogue"],
  production: ["الإنتاج", "Production"],
  warehouse: ["المستودع", "Warehouse"],
  accounts: ["الحسابات", "Accounts"],
  discovered: ["جداول البيانات الأخرى", "Other data tables"],
};
const knownErrors: Record<string, [string, string]> = {
  "Invalid JSON string array": ["قائمة القيم بصيغة JSON غير صالحة. صحّح الأقواس وعلامات الاقتباس.", "Invalid JSON list. Check brackets and quotation marks."],
  "Array must contain text or null values": ["يجب أن تحتوي القائمة على نصوص أو قيم فارغة فقط، دون كائنات أو قوائم متداخلة.", "The list must contain strings or null values only, without objects or nested lists."],
  "Product dimensions must be valid whole numbers": ["مقاسات المنتج يجب أن تكون أعدادًا صحيحة؛ العرض والسماكة وطول القص يجب أن تكون أكبر من صفر عند إدخالها.", "Product dimensions must be whole numbers; width, thickness and cutting length must be positive when provided."],
  "Value must be bounded text without null bytes": ["القيمة تتجاوز 10,000 حرف أو تحتوي محرفًا غير مسموح. للصور الكبيرة، اترك العمود دون ربط.", "The value exceeds 10,000 characters or contains a forbidden character. Leave large image columns unmapped."],
  "Unsupported JSON package": ["تنسيق JSON غير مدعوم. استخدم قائمة سجلات مسطحة أو حزمة JSON مصدّرة من النظام.", "Unsupported JSON structure. Use an array of flat records or a JSON package exported by this system."],
  "Malformed JSON": ["ملف JSON غير صالح. تحقق من تنسيقه ثم أعد رفعه.", "Invalid JSON file. Check its syntax and upload it again."],
  "JSON rows must be flat objects": ["يجب أن يحتوي JSON على قائمة سجلات. الحقول تدعم النصوص والأرقام والقيم المنطقية والفارغة وقوائم النصوص، دون كائنات متداخلة.", "JSON must contain an array of records with text, numeric, boolean, null or string-list fields, without nested objects."],
  "Whole number required": ["أدخل عددًا صحيحًا دون كسور.", "Enter a whole number without fractions."],
  "Integer out of range": ["العدد خارج النطاق المسموح لهذا الحقل.", "The number is outside the allowed range for this field."],
  "Exact decimal text required": ["أدخل رقمًا عشريًا صالحًا دون فواصل آلاف.", "Enter a valid decimal number without thousands separators."],
  "Decimal scale exceeded": ["عدد المنازل العشرية أكبر من المسموح؛ صحّح القيمة دون تقريب تلقائي.", "Too many decimal places; correct the value. No automatic rounding is applied."],
  "Text exceeds column length": ["النص أطول من الحد المسموح لهذا الحقل.", "The text exceeds this field's allowed length."],
  "Product density must be positive": ["كثافة المنتج يجب أن تكون أكبر من صفر.", "Product density must be greater than zero."],
  "Duplicate match key in file": ["المعرّف مكرر داخل الملف؛ صحّح السجلات المتعارضة.", "The match key is duplicated in this file; correct the conflicting records."],
  "JSON numeric precision unavailable": ["تعذّر الحفاظ على دقة الأرقام في هذا الملف. اكتب الأرقام بين علامتي اقتباس ثم أعد رفعه.", "Numeric precision could not be preserved. Quote numeric values and upload the file again."],
  "Package checksum mismatch": ["حزمة JSON تغيّرت أو تلفت. أعد تصديرها من النظام ثم ارفعها مجددًا.", "The JSON package was modified or damaged. Export it again and upload the new copy."],
  "Table checksum mismatch": ["بيانات أحد جداول الحزمة تغيّرت أو تلفت. أعد تصدير الملف ثم ارفعه مجددًا.", "A table in this package was modified or damaged. Export and upload it again."],
  "Row limit": ["عدد سجلات الملف يتجاوز الحد المسموح وهو 2,000 سجل. قسّم الملف إلى دفعات أصغر.", "The file exceeds the 2,000-record limit. Split it into smaller batches."],
  "Empty file": ["الملف فارغ ولا يحتوي على سجلات للاستيراد.", "The file is empty and contains no records to import."],
  "Invalid or duplicate headers": ["أسماء أعمدة الملف فارغة أو غير صالحة أو تتجاوز الحد المسموح.", "File column names are empty, invalid or exceed the allowed limit."],
  "No valid new records to import": ["لا توجد سجلات جديدة صالحة للاستيراد. صحّح السجلات المستبعدة أولًا.", "No valid new records to import. Correct rejected records first."],
  "Selected sales representative is invalid": ["المندوب المحدد غير صالح. اختر مندوب مبيعات من القائمة.", "The selected sales representative is invalid. Choose a sales representative from the list."],
  "Foreign relationship is missing": ["السجل المرتبط غير موجود أو تعذر استيراده. صحّح المرجع أو السجل المرتبط.", "A related record is missing or could not be imported. Correct the reference or the related record."],
  "Database constraint rejected this record; review its values and related records": ["رفضت قاعدة البيانات هذا السجل. راجع قيمه والسجلات المرتبطة به.", "The database rejected this record. Review its values and related records."],
  "Import policy changed; create a new preview": ["تغيّرت سياسة الاستيراد إلى السجلات الجديدة فقط. أنشئ معاينة جديدة قبل المتابعة.", "Imports now allow new records only. Create a new preview before continuing."],
  "Table imports only allow new records; updates are not permitted": ["استيراد الجداول يضيف السجلات الجديدة فقط ولا يسمح بتحديث الموجودة.", "Table imports add new records only; existing records cannot be updated."],
  "Required field missing for new row": ["حقل مطلوب مفقود في السجل الجديد.", "A required field is missing for this new record."],
  "Invalid explicit empty-value choice": ["خيار مسح القيم الفارغة غير صالح. اربط العمود بالملف أولاً، واختر فقط الحقول التي تقبل قيمة فارغة.", "Invalid blank-value clearing choice. Map the column first and select only nullable fields."],
  "Unsafe identifier": ["اسم حقل غير آمن", "Unsafe field identifier"],
  "Invalid ISO timestamp": ["التاريخ والوقت غير صالحين. استخدم تاريخًا مثل 2026-01-22T18:12:57.076Z.", "Invalid date and time. Use a timestamp such as 2026-01-22T18:12:57.076Z."],
  "Invalid ISO date": ["التاريخ غير صالح. استخدم الصيغة سنة-شهر-يوم، مثل 2026-01-22.", "Invalid date. Use year-month-day, such as 2026-01-22."],
  "File too large": ["حجم الملف يتجاوز الحد المسموح", "The file exceeds the allowed size"],
  "Too many rows": ["عدد الصفوف يتجاوز الحد المسموح", "The file contains too many rows"],
  "Unsupported file type": ["نوع الملف غير مدعوم", "Unsupported file type"],
  "Preview expired": ["انتهت صلاحية المعاينة، أنشئ معاينة جديدة", "Preview expired; create a new preview"],
  "Invalid preview": ["المعاينة غير صالحة أو انتهت صلاحيتها", "The preview is invalid or has expired"],
  "current administrator": ["لا يمكن إزالة صلاحيات المسؤول الحالي أو منعه من الوصول.", "The current administrator cannot remove their own access."],
  "current admin": ["لا يمكن إزالة صلاحيات المسؤول الحالي أو منعه من الوصول.", "The current administrator cannot remove their own access."],
  "last administrator": ["لا يمكن إزالة صلاحيات المسؤول الأخير.", "The last administrator's access cannot be removed."],
  "last admin": ["لا يمكن إزالة صلاحيات المسؤول الأخير.", "The last administrator's access cannot be removed."],
  "admin confirmation": ["تتطلب هذه العملية تأكيداً صريحاً من المسؤول.", "This operation requires explicit administrator confirmation."],
  "administrator confirmation": ["تتطلب هذه العملية تأكيداً صريحاً من المسؤول.", "This operation requires explicit administrator confirmation."],
  "admin-grant": ["تتطلب هذه العملية تأكيداً صريحاً من المسؤول.", "This operation requires explicit administrator confirmation."],
  "security settings": ["إعدادات الأمان مستثناة من الاستيراد والتصدير.", "Security settings are excluded from import and export."],
  "settings excluded": ["إعدادات الأمان مستثناة من الاستيراد والتصدير.", "Security settings are excluded from import and export."],
  "duplicate username": ["اسم المستخدم مستخدم بالفعل؛ اختر اسماً آخر.", "That username is already in use; choose another."],
  "username": ["تعذر التحقق من اسم المستخدم. استخدم اسماً صالحاً وغير مستخدم.", "The username could not be accepted. Use a valid, unused username."],
  "role permission": ["تعذر التحقق من صلاحيات الدور؛ استخدم دوراً وصلاحيات معتمدة.", "Role permissions could not be validated; use an approved role and permissions."],
  "role-permission": ["تعذر التحقق من صلاحيات الدور؛ استخدم دوراً وصلاحيات معتمدة.", "Role permissions could not be validated; use an approved role and permissions."],
  "numeric id": ["يجب تأكيد أن المعرّفات الرقمية تشير إلى سجلات قاعدة البيانات الحالية.", "Confirm that numeric IDs refer to records in the current database."],
  "numeric local id": ["يجب تأكيد أن المعرّفات الرقمية تشير إلى سجلات قاعدة البيانات الحالية.", "Confirm that numeric IDs refer to records in the current database."],
  "local id": ["يجب تأكيد أن المعرّفات الرقمية تشير إلى سجلات قاعدة البيانات الحالية.", "Confirm that numeric IDs refer to records in the current database."],
};

function knownErrorMessage(raw: string, tr: (ar: string, en: string) => string) {
  const normalizedRaw = raw.toLowerCase().replace(/[_-]+/g, " ");
  const match = Object.entries(knownErrors).find(([key]) => normalizedRaw.includes(key.toLowerCase().replace(/[_-]+/g, " ")));
  return match ? tr(match[1][0], match[1][1]) : null;
}

function localError(error: unknown, tr: (ar: string, en: string) => string): ErrorInfo {
  const raw = error instanceof Error ? error.message : "";
  return {
    message: knownErrorMessage(raw, tr) || tr("تعذر إكمال العملية. تحقق من الاتصال والصلاحيات ثم حاول مجدداً.", "The operation could not be completed. Check your connection and permissions, then retry."),
    detail: raw ? `SERVER_RESPONSE · ${raw}` : "REQUEST_FAILED",
  };
}

function numberLabel(value: number, language: string) {
  return new Intl.NumberFormat(language === "ar" ? "ar-SA-u-nu-latn" : "en-GB").format(value);
}

function dateLabel(value: string, language: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat(language === "ar" ? "ar-SA" : "en-GB", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

async function downloadResponse(url: string, filename: string, method = "GET", body?: unknown) {
  const response = await fetch(url, {
    method,
    credentials: "include",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.message_en || data.message || `HTTP_${response.status}`);
  }
  const blob = await response.blob();
  const disposition = response.headers.get("content-disposition") || "";
  const serverName = disposition.match(/filename="?([^";]+)"?/i)?.[1];
  const link = document.createElement("a");
  const objectUrl = URL.createObjectURL(blob);
  link.href = objectUrl;
  link.download = serverName || filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

export default function DataTransferAdmin({ refreshToken = 0, onDirtyChange, onBusyChange }: Props) {
  const { i18n } = useTranslation();
  const language = i18n.language.startsWith("en") ? "en" : "ar";
  const tr = (ar: string, en: string) => language === "ar" ? ar : en;
  const [schema, setSchema] = useState<TransferSchema | null>(null);
  const [operations, setOperations] = useState<TransferOperation[]>([]);
  const [templates, setTemplates] = useState<TransferTemplate[]>([]);
  const [file, setFile] = useState<TransferFile | null>(null);
  const [fileIdentity, setFileIdentity] = useState(0);
  const [fileName, setFileName] = useState("");
  const [fileTableName, setFileTableName] = useState("");
  const [importTargetName, setImportTargetName] = useState("");
  const [mappingColumns, setMappingColumns] = useState<Record<string, string>>({});
  const [mappingSearch, setMappingSearch] = useState("");
  const [mappingExpanded, setMappingExpanded] = useState(false);
  const [matchKey, setMatchKey] = useState<string[]>([]);
  const [nullColumns, setNullColumns] = useState<string[]>([]);
  const [mappingConfigs, setMappingConfigs] = useState<Record<string, TransferMapping>>({});
  const [preview, setPreview] = useState<TransferPreview | null>(null);
  const [approvals, setApprovals] = useState<Record<number, string[]>>({});
  const [confirmNew, setConfirmNew] = useState(false);
  const [confirmLocalIds, setConfirmLocalIds] = useState(false);
  const [confirmAdminGrants, setConfirmAdminGrants] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState<ErrorInfo | null>(null);
  const [notice, setNotice] = useState("");
  const [noticeIsRejected, setNoticeIsRejected] = useState(false);
  const [templateName, setTemplateName] = useState("");
  const [selectedTemplate, setSelectedTemplate] = useState("");
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const initializedMappingKey = useRef("");
  const importTargetRef = useRef("");
  const workflowHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const lastImportButtonRef = useRef<HTMLButtonElement | null>(null);
  const pendingApply = useRef<{previewId:string;approvals:TransferApproval[];confirmNew:boolean;confirmAdminGrants:boolean}|null>(null);
  const [uncertain,setUncertain] = useState(false);
  const [editingRow, setEditingRow] = useState<number | null>(null);
  const [lastImport, setLastImport] = useState<TransferApplyResult | null>(null);
  const [activeSection, setActiveSection] = useState<"tables" | "backups">("tables");
  const [backupsMounted, setBackupsMounted] = useState(false);
  const [backupChildDirty, setBackupChildDirty] = useState(false);
  const [backupChildBusy, setBackupChildBusy] = useState(false);
  const [backupRestoreActive, setBackupRestoreActive] = useState(false);
  const restorePreviewTarget = useRef<HTMLDivElement | null>(null);
  const tablePreviewTarget = useRef<HTMLDivElement | null>(null);

  const selectedFileTable = file?.tables.find((item) => item.name === fileTableName) || null;
  const targetTable = schema?.tables.find((table) => table.name === importTargetName && table.approved && table.importable) || null;
  const mappingSchemaKey = `${fileIdentity}:${file?.receipt || fileName}|${schema?.version || ""}|${targetTable?.name || ""}|${selectedFileTable?.name || ""}|${selectedFileTable?.headers.join("\u001f") || ""}`;
  const compatibleTemplates = useMemo(
    () => templates.filter((template) => schema && template.version === schema.version),
    [templates, schema?.version],
  );
  const groupsList = useMemo(() => {
    if (!schema) return [];
    const map = new Map<string, TransferTable[]>();
    schema.tables.forEach((table) => map.set(table.group, [...(map.get(table.group) || []), table]));
    return [...map.entries()].sort(([groupA], [groupB]) =>
      groupA === "discovered" ? (groupB === "discovered" ? 0 : 1) : groupB === "discovered" ? -1 : 0,
    );
  }, [schema]);

  const loadData = async () => {
    setBusy("load");
    setError(null);
    try {
      const nextSchema=await api("/data-transfer/schema") as TransferSchema;
      setSchema(nextSchema);
      const [nextOperations, nextTemplates] = nextSchema.ready ? await Promise.all([
        api("/data-transfer/operations") as Promise<TransferOperation[]>,
        api("/data-transfer/templates") as Promise<TransferTemplate[]>,
      ]) : [[],[]];
      setOperations(Array.isArray(nextOperations) ? nextOperations : []);
      setTemplates(Array.isArray(nextTemplates) ? nextTemplates : []);
    } catch (e) {
      setError(localError(e, tr));
    } finally {
      setBusy("");
    }
  };

  useEffect(() => {
    if (pendingApply.current) return;
    setPreview(null);
    setApprovals({});
    setConfirmNew(false);
    setConfirmLocalIds(false);
    setConfirmAdminGrants(false);
    setFile(null);
    setFileName("");
    setFileTableName("");
    setMappingConfigs({});
    setImportTargetName("");
    importTargetRef.current = "";
    void loadData();
  }, [refreshToken]);

  useEffect(() => {
    if (file && importTargetName) workflowHeadingRef.current?.focus();
  }, [file, importTargetName]);

  useEffect(() => {
    if (!selectedFileTable || !targetTable) {
      setMappingColumns({});
      setMatchKey([]);
      setNullColumns([]);
      initializedMappingKey.current = "";
      return;
    }
    if (initializedMappingKey.current === mappingSchemaKey) return;
    initializedMappingKey.current = mappingSchemaKey;
    const stored = mappingConfigs[selectedFileTable.name];
    if (stored?.table === targetTable.name) {
      const columns = writableMappingColumns(selectedFileTable.headers, targetTable, stored.columns);
      setMappingColumns(columns);
      setMatchKey(stored.matchKey);
      setNullColumns(mappedNullColumns(targetTable, columns, stored.nullColumns));
    } else {
      setMappingColumns(exactMappingSuggestions(selectedFileTable.headers, targetTable));
      setMatchKey(targetTable.keys[0] || []);
      setNullColumns([]);
    }
  }, [mappingSchemaKey, mappingConfigs]);

  const clearWorkflow = () => {
    if(pendingApply.current)return;
    setEditingRow(null);
    setPreview(null);
    setApprovals({});
    setConfirmNew(false);
    setConfirmLocalIds(false);
    setConfirmAdminGrants(false);
    setNotice("");
    setNoticeIsRejected(false);
  };

  const refreshSchema = async () => {
    if(pendingApply.current)return;
    if (sectionDirty && !window.confirm(tr("سيؤدي تحديث المخطط إلى إغلاق ملف الاستيراد والمعاينة الحالية. متابعة؟", "Refreshing the schema will close the current import file and review. Continue?"))) return;
    clearWorkflow();
    setFile(null);
    setFileName("");
    setFileTableName("");
    setMappingConfigs({});
    setImportTargetName("");
    importTargetRef.current = "";
    await loadData();
  };

  const closeImportWorkflow = () => {
    if (busy !== "" || pendingApply.current) return;
    if (sectionDirty && !window.confirm(tr("سيؤدي إغلاق الاستيراد إلى إزالة الملف والربط والمعاينة الحالية. متابعة؟", "Closing import removes the current file, mappings and review. Continue?"))) return;
    clearWorkflow();
    setFile(null);
    setFileName("");
    setFileTableName("");
    setMappingConfigs({});
    setImportTargetName("");
    importTargetRef.current = "";
    setTemplateName("");
    setSelectedTemplate("");
    const trigger = lastImportButtonRef.current;
    requestAnimationFrame(() => trigger?.focus());
  };

  const openImportChooser = (table: TransferTable, button: HTMLButtonElement) => {
    if (!schema?.ready || !table.approved || !table.importable || busy !== "" || preview || file || backupRestoreActive || pendingApply.current) return;
    lastImportButtonRef.current = button;
    clearWorkflow();
    setError(null);
    setFile(null);
    setFileName("");
    setFileTableName("");
    setMappingConfigs({});
    setTemplateName("");
    setSelectedTemplate("");
    importTargetRef.current = table.name;
    setImportTargetName(table.name);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
      fileInputRef.current.click();
    }
  };

  const handleFile = async (event: ChangeEvent<HTMLInputElement>) => {
    if(pendingApply.current)return;
    const selected = event.target.files?.[0];
    event.target.value = "";
    if (!selected) {
      setFile(null);
      setFileName("");
      setFileTableName("");
      return;
    }
    const requestedTarget = importTargetRef.current;
    if (!requestedTarget || !schema?.tables.some((table) => table.name === requestedTarget && table.approved && table.importable)) return;
    setFileIdentity(identity => identity + 1);
    clearWorkflow();
    setBusy("file");
    setError(null);
    setFileName(selected.name);
    try {
      const form = new FormData();
      form.append("file", selected);
      const response = await fetch("/api/data-transfer/read-file", { method: "POST", body: form, credentials: "include" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message_en || data.message || `HTTP_${response.status}`);
      const parsed = data as TransferFile;
      if (!Array.isArray(parsed.tables) || parsed.tables.length === 0) throw new Error("No importable tables found in file");
      setFile(parsed);
      setFileTableName(parsed.tables.find((item) => item.name === requestedTarget)?.name || parsed.tables[0].name);
      setMappingConfigs({});
    } catch (e) {
      setError(localError(e, tr));
      setFile(null);
      setFileName("");
    } finally { setBusy(""); }
  };

  const currentMapping = (): TransferMapping | null => {
    if (!selectedFileTable || !targetTable) return null;
    const columns = writableMappingColumns(selectedFileTable.headers, targetTable, mappingColumns);
    return { table: targetTable.name, fileTable: selectedFileTable.name, columns, matchKey, nullColumns: mappedNullColumns(targetTable, columns, nullColumns) };
  };

  const rememberCurrentMapping = () => {
    const mapping = currentMapping();
    if (mapping) setMappingConfigs((current) => ({ ...current, [mapping.fileTable]: mapping }));
  };

  const createPreview = async (mapping: TransferMapping) => {
    if(pendingApply.current)return;
    if (!file || !selectedFileTable || !targetTable) return;
    const started = performance.now();
    setBusy("preview");
    setError(null);
    setNotice("");
    setNoticeIsRejected(false);
    setPreview(null);
    setApprovals({});
    setConfirmNew(false);
    setConfirmAdminGrants(false);
    try {
      const result = await api("/data-transfer/preview", {
        method: "POST",
        body: JSON.stringify({ version: schema?.version, file: { receipt: file.receipt }, mappings: [mapping], confirmLocalIds: file.source === "external" && confirmLocalIds }),
      }) as TransferPreview;
      trackEvent("data_import", { stage: "preview", outcome: "ready", record_count: result.rows.filter(row => row.status === "new").length, rejected_count: result.rows.filter(row => row.status === "invalid" || row.status === "conflict").length, skipped_count: result.skippedExisting ?? 0, duration_ms: performance.now() - started });
      setPreview(result);
    } catch (e) {
      trackEvent("data_import", { stage: "preview", ...analyticsFailure(e), duration_ms: performance.now() - started });
      setError(localError(e, tr));
    }
    finally { setBusy(""); }
  };

  const saveTemplate = async () => {
    const mapping = currentMapping();
    if (!mapping || !templateName.trim() || !schema) return;
    setBusy("template");
    setError(null);
    try {
      await api("/data-transfer/templates", { method: "POST", body: JSON.stringify({ name: templateName.trim(), version: schema.version, mappings: [mapping] }) });
      setTemplateName("");
      setTemplates(await api("/data-transfer/templates") as TransferTemplate[]);
      setNotice(tr("تم حفظ قالب الربط", "Mapping template saved"));
      setNoticeIsRejected(false);
    } catch (e) { setError(localError(e, tr)); }
    finally { setBusy(""); }
  };

  const useTemplate = () => {
    const template = compatibleTemplates.find((item) => item.id === selectedTemplate);
    const mapping = template?.mappings.find((item) => item.fileTable === selectedFileTable?.name && item.table === targetTable?.name);
    if (!mapping) {
      setError({ message: tr("القالب لا يطابق الجدول والملف المحددين", "The template does not match the selected file and target tables"), detail: "TEMPLATE_MAPPING_MISMATCH" });
      return;
    }
    if (!targetTable || !selectedFileTable) return;
    clearWorkflow();
    const columns = writableMappingColumns(selectedFileTable.headers, targetTable, mapping.columns);
    setMappingColumns(columns);
    setMatchKey(mapping.matchKey.filter((column) => targetTable?.keys.flat().includes(column)));
    setNullColumns(mappedNullColumns(targetTable, columns, mapping.nullColumns));
    setError(null);
  };

  const applyPreview = async () => {
    if (!preview) return;
    if (preview.kind === "import" && validImportCount === 0) return;
    const blocked = preview.kind === "restore" && preview.rows.some((row) => row.status === "invalid" || row.status === "conflict");
    if (blocked) return;
    const approvalsPayload: TransferApproval[] = preview.rows
      .filter((row) => row.status === "existing" && (approvals[row.index]?.length ?? 0) > 0)
      .map((row) => ({ index: row.index, columns: approvals[row.index] || [] }));
    const hasNew = preview.kind === "import" ? validImportCount > 0 : preview.rows.some((row) => row.status === "new");
    if (hasNew && !confirmNew) return;
    if (preview.requiresAdminConfirmation && !confirmAdminGrants) return;
    const started = performance.now();
    const isImport = preview.kind === "import";
    const context = { record_count: preview.rows.filter(row => row.status === "new").length, skipped_count: preview.skippedExisting ?? 0 };
    if (isImport) trackEvent("data_import", { stage: "started", ...context });
    let appliedSuccessfully = false;
    setBusy("apply");
    setError(null);
    const payload=pendingApply.current??{previewId:preview.id,approvals:approvalsPayload,confirmNew,confirmAdminGrants};
    pendingApply.current=payload;
    try {
      const result = await api("/data-transfer/apply", {
        method: "POST",
        body: JSON.stringify(payload),
      }) as TransferApplyResult;
      appliedSuccessfully = result.status !== "rejected" && result.counts.inserted > 0;
      if (isImport) trackEvent("data_import", { stage: "result", ...context, outcome: result.status === "rejected" || result.counts.inserted === 0 ? "rejected" : "succeeded", inserted_count: result.counts.inserted, rejected_count: result.counts.rejected ?? 0, duration_ms: performance.now() - started });
      if (preview.kind === "import") setLastImport(result);
      setNotice(isImport && (result.status === "rejected" || result.counts.inserted === 0)
        ? tr("لم يُدرج أي سجل. راجع السجلات المستبعدة والتقرير.", "No records were inserted. Review the excluded records and report.")
        : tr("اكتمل النقل بنجاح", "Transfer completed successfully"));
      setNoticeIsRejected(isImport && (result.status === "rejected" || result.counts.inserted === 0));
      pendingApply.current=null;setUncertain(false);
      setPreview(null);
      setApprovals({});
      setConfirmLocalIds(false);
      setConfirmAdminGrants(false);
      setFile(null);
      setFileName("");
      setFileTableName("");
      setMappingConfigs({});
      setImportTargetName("");
      importTargetRef.current = "";
      await loadData();
    } catch (e) {
      if (isImport && !appliedSuccessfully) trackEvent("data_import", { stage: "result", ...context, ...analyticsFailure(e), duration_ms: performance.now() - started });
      setError(localError(e,tr));
      if(e instanceof TransferRequestError && [400,401,403,404,409,410,422].includes(e.status)){
        pendingApply.current=null;setUncertain(false);
      } else setUncertain(true);
    }
    finally { setBusy(""); }
  };

  const correctRow = async (row: TransferPreviewRow, values: TransferRow) => {
    if (!preview || pendingApply.current) return;
    const started = performance.now();
    setBusy("correct"); setError(null);
    try {
      const next = await api(`/data-transfer/previews/${encodeURIComponent(preview.id)}/correct`, {
        method: "POST", body: JSON.stringify({ index: row.index, values }),
      }) as TransferPreview;
      trackEvent("data_import", { stage: "repair", outcome: "ready", record_count: 1, rejected_count: next.rows.filter(row => row.status === "invalid" || row.status === "conflict").length, duration_ms: performance.now() - started });
      setPreview(next); setEditingRow(null); setApprovals({}); setConfirmNew(false); setConfirmAdminGrants(false);
      setNotice(tr("تمت إعادة التحقق من بيانات الاستيراد. راجع الحالة الجديدة قبل التأكيد.", "Import data was revalidated. Review the new status before confirming."));
      setNoticeIsRejected(false);
    } catch (e) {
      trackEvent("data_import", { stage: "repair", ...analyticsFailure(e), record_count: 1, duration_ms: performance.now() - started });
      setError(localError(e, tr));
    }
    finally { setBusy(""); }
  };

  const downloadRejected = async (id: string, completed: boolean) => {
    setBusy("rejected-report"); setError(null);
    try {
      await downloadResponse(`/api/data-transfer/${completed ? "operations" : "previews"}/${encodeURIComponent(id)}/rejected`, `not-imported-${id}.xlsx`);
    } catch (e) { setError(localError(e, tr)); }
    finally { setBusy(""); }
  };

  const previewRestore = async (operation: TransferOperation) => {
    if(pendingApply.current)return;
    setBusy(`restore-${operation.id}`);
    setError(null);
    setNotice("");
    setNoticeIsRejected(false);
    setPreview(null);
    setApprovals({});
    setConfirmNew(false);
    setConfirmLocalIds(false);
    setConfirmAdminGrants(false);
    try {
      const result = await api("/data-transfer/restore-preview", { method: "POST", body: JSON.stringify({ operationId: operation.id }) }) as TransferPreview;
      setPreview(result);
    } catch (e) { setError(localError(e, tr)); }
    finally { setBusy(""); }
  };

  const toggleApproval = (row: TransferPreviewRow, column: string, checked: boolean) => {
    if(pendingApply.current)return;
    setApprovals((current) => {
      const next = new Set(current[row.index] || []);
      if (checked) next.add(column); else next.delete(column);
      return { ...current, [row.index]: [...next] };
    });
  };

  const exportTable = async (table: TransferTable) => {
    if (!schema?.ready || !table.approved || !table.exportable || busy !== "" || pendingApply.current) return;
    setBusy(`export-${table.name}`);
    setError(null);
    try {
      await downloadResponse("/api/data-transfer/export", `mpbf-transfer-${table.name}.xlsx`, "POST", { tables: [table.name], format: "xlsx", version: schema.version });
      const label = language === "ar" ? table.labelAr : table.labelEn;
      setNotice(tr(`بدأ تنزيل ${label}`, `Download started for ${label}`));
      setNoticeIsRejected(false);
    } catch (e) { setError(localError(e, tr)); }
    finally { setBusy(""); }
  };

  const statusLabel = (status: TransferPreviewRow["status"]) => ({
    new: tr("جديد", "New"), existing: tr("موجود", "Existing"), conflict: tr("تعارض", "Conflict"), invalid: tr("غير صالح", "Invalid"),
  })[status];
  const operationKind = (kind: string) => ({
    import: tr("استيراد", "Import"), export: tr("تصدير", "Export"), restore: tr("استعادة", "Restore"), preview:tr("معاينة","Preview"),
  }[kind.toLowerCase()] || kind);
  const operationStatus = (status: string) => ({
    completed: tr("مكتملة", "Completed"), success: tr("ناجحة", "Succeeded"), failed: tr("فشلت", "Failed"),
    preview: tr("معاينة", "Preview"), applied: tr("تم التطبيق", "Applied"),
    rejected: tr("لم يُدرج أي سجل", "No records inserted"),
  }[status.toLowerCase()] || status);
  const counts = (rows: TransferPreviewRow[]) => ({
    new: rows.filter((row) => row.status === "new").length,
    existing: rows.filter((row) => row.status === "existing").length,
    conflict: rows.filter((row) => row.status === "conflict").length,
    invalid: rows.filter((row) => row.status === "invalid").length,
  });
  const previewRows = useMemo(() => !preview ? [] : preview.kind === "restore" ? preview.rows :
    preview.rows.filter(row => row.status === "invalid" || row.status === "conflict" || row.errors.length > 0), [preview]);
  const validImportCount = preview?.rows.filter(row => row.status === "new" && row.errors.length === 0 && !row.old).length ?? 0;
  const rejectedImportCount = preview?.rows.filter(row => row.status === "invalid" || row.status === "conflict" || row.errors.length > 0).length ?? 0;
  const importDirty = Boolean(file || preview?.kind === "import" || editingRow !== null || busy === "file" || busy === "preview" || busy === "correct" || busy === "apply" || uncertain);
  const backupBusy = busy.startsWith("restore-") || busy.startsWith("backup-") || busy === "restore-preview";
  const isBusy = Boolean(busy || pendingApply.current || uncertain || backupChildBusy);
  const sectionDirty = Boolean(importDirty || preview?.kind === "restore" || backupBusy || backupChildDirty || isBusy);
  const reportDirty = useCallback((dirty: boolean) => onDirtyChange?.(dirty), [onDirtyChange]);
  const reportBusy = useCallback((busyState: boolean) => onBusyChange?.(busyState), [onBusyChange]);
  useEffect(() => { reportDirty(sectionDirty); }, [sectionDirty, reportDirty]);
  useEffect(() => { reportBusy(isBusy); }, [isBusy, reportBusy]);
  useEffect(() => () => { onDirtyChange?.(false); onBusyChange?.(false); }, [onDirtyChange, onBusyChange]);
  useTransferNavigationGuard(sectionDirty,isBusy,tr("مغادرة إدارة البيانات والتخلي عن العمل غير المكتمل؟","Leave data administration and discard unfinished work?"));
  const selectSection = (next: "tables" | "backups") => {
    if (next === activeSection) return;
    if (isBusy) return;
    if (sectionDirty && !window.confirm(tr("لديك تغييرات أو معاينة غير مكتملة. هل تريد الانتقال مع الاحتفاظ بها؟", "An unfinished file, review, or operation is open. Switch sections and keep it in progress?"))) return;
    if (next === "backups") setBackupsMounted(true);
    setActiveSection(next);
  };
  const relationNames = (table: TransferTable) => [...new Set(table.relations.map(relation => {
    const target = schema?.tables.find(t => t.name === relation.table);
    return target ? language === "ar" ? target.labelAr : target.labelEn : relation.table;
  }))].join(" · ");
  const fieldLabel = (name: string, table?: TransferTable | null) => {
    return name.split(",").map(key => {
      const column = table?.columns.find(item => item.name === key);
      return column ? language === "ar" ? column.labelAr : column.labelEn : key;
    }).join(language === "ar" ? "، " : ", ");
  };
  const missingRequiredColumns = targetTable?.columns.filter(column =>
    column.writable && !column.generated && !column.nullable && column.default === null &&
    !Object.values(mappingColumns).includes(column.name),
  ) ?? [];
  const mappingCounts = useMemo(() => {
    if (!selectedFileTable || !targetTable) return { mapped: 0, skipped: 0, derived: 0, required: 0 };
    const headers = selectedFileTable.headers;
    const mapped = headers.filter(header => Boolean(mappingColumns[header]));
    const skipped = headers.length - mapped.length;
    const mappedTargets = new Set(Object.values(mappingColumns).filter(Boolean));
    const derived = targetTable.columns.filter(column =>
      !mappedTargets.has(column.name) && (!column.writable || column.generated || column.default !== null),
    ).length;
    const required = targetTable.columns.filter(column =>
      column.writable && !column.generated && !column.nullable && column.default === null &&
      !Object.values(mappingColumns).includes(column.name),
    ).length;
    return { mapped: mapped.length, skipped, derived, required };
  }, [selectedFileTable, targetTable, mappingColumns]);
  const filteredMappingHeaders = useMemo(() => {
    if (!selectedFileTable || !targetTable) return [];
    const query = mappingSearch.trim().toLocaleLowerCase();
    return selectedFileTable.headers.filter(header => {
      if (!query) return true;
      const destination = targetTable.columns.find(column => column.name === mappingColumns[header]);
      return `${header} ${destination?.name || ""} ${destination?.labelAr || ""} ${destination?.labelEn || ""}`.toLocaleLowerCase().includes(query);
    });
  }, [selectedFileTable, targetTable, mappingSearch, mappingColumns]);
  const duplicateDestinations = useMemo(() => {
    const mapped = Object.values(mappingColumns).filter(Boolean);
    return [...new Set(mapped.filter((column, index) => mapped.indexOf(column) !== index))];
  }, [mappingColumns]);

  return (
    <div className="transfer-page">
      {error && <div className="transfer-alert" role="alert"><AlertTriangle size={18} /><div><strong>{error.message}</strong><div className="transfer-alert__details" dir="ltr">{error.detail}</div></div><button type="button" className="btn btn-plain transfer-retry" aria-label={tr("إغلاق التنبيه", "Dismiss alert")} onClick={() => setError(null)}><X size={17} /></button></div>}
      {notice && <div className={noticeIsRejected ? "transfer-result-note transfer-result-note--rejected" : "success"} role="status">{noticeIsRejected ? <AlertTriangle size={16} /> : <Check size={16} />}{notice}<button type="button" className="btn btn-plain transfer-retry" aria-label={tr("إغلاق الرسالة", "Dismiss message")} onClick={() => setNotice("")}><X size={16} /></button></div>}

      <header className="transfer-hero">
        <div>
          <div className="eyebrow">{tr("إدارة البيانات • أدوات النظام", "DATA ADMINISTRATION • SYSTEM TOOLS")}</div>
          <h2>{tr("نقل قاعدة البيانات", "Database transfer")}</h2>
          <p>{tr("تصدير الجداول المعتمدة واستيراد سجلات جديدة بعد مراجعتها.", "Export approved tables and import new records after review.")}</p>
        </div>
        <div className="transfer-hero__icon" aria-hidden="true"><ArrowLeftRight size={25} /></div>
      </header>

      <div className="transfer-admin-tabs" role="tablist" aria-label={tr("أدوات إدارة البيانات", "Data administration tools")}>
        <button id="transfer-tab-tables" type="button" role="tab" aria-controls="transfer-panel-tables" aria-selected={activeSection === "tables"} className={activeSection === "tables" ? "active" : ""} data-transfer-section="tables" onClick={() => selectSection("tables")}><FileSpreadsheet size={16} />{tr("استيراد وتصدير الجداول", "Table import and export")}</button>
        <button id="transfer-tab-backups" type="button" role="tab" aria-controls="transfer-panel-backups" aria-selected={activeSection === "backups"} className={activeSection === "backups" ? "active" : ""} data-transfer-section="backups" onClick={() => selectSection("backups")}><FileArchive size={16} />{tr("نسخ قاعدة البيانات", "Database backups")}</button>
      </div>
      <div id="transfer-panel-tables" role="tabpanel" aria-labelledby="transfer-tab-tables" hidden={activeSection !== "tables"} aria-hidden={activeSection !== "tables"}>
      {busy === "load" && !schema ? <div className="panel transfer-loading" aria-label={tr("جارٍ التحميل", "Loading")}><div className="skeleton" /><div className="skeleton" /><div className="skeleton" /></div> : null}
      {schema && <>
        <div className="transfer-statusline">
          <span className={`transfer-dot${schema.ready ? "" : " offline"}`} />
          <span>{tr("البيئة المتصلة", "Connected environment")}</span>
          <strong className="mono">{schema.environment}</strong>
          <span className={`tag ${schema.ready ? "" : "red"}`}>{schema.ready ? tr("جاهز", "Ready") : tr("غير جاهز", "Not ready")}</span>
          <span>{tr("الإصدار", "Version")} <bdi className="mono">{schema.version}</bdi></span>
          <div className="transfer-toolbar" style={{ marginInlineStart: "auto" }}>
            <button type="button" className="btn btn-muted" onClick={() => void refreshSchema()} disabled={busy !== "" || Boolean(pendingApply.current)}><RefreshCw size={15} />{tr("تحديث المخطط", "Refresh schema")}</button>
          </div>
        </div>
        <div className="transfer-facts" aria-label={tr("حدود النقل", "Transfer limits")}>
          <div className="transfer-fact"><span>{tr("الحد الأقصى للملف", "Maximum file size")}</span><strong><bdi className="mono">{numberLabel(schema.limits.bytes / (1024 * 1024), language)} MB</bdi></strong></div>
          <div className="transfer-fact"><span>{tr("حد صفوف الاستيراد", "Import row limit")}</span><strong><bdi className="mono">{numberLabel(schema.limits.rows, language)}</bdi></strong></div>
          <div className="transfer-fact"><span>{tr("الاحتفاظ بالنسخ", "Backup retention")}</span><strong><bdi className="mono">{numberLabel(schema.limits.retentionDays, language)}</bdi> {tr("يوماً", "days")}</strong></div>
          <div className="transfer-fact"><span>{tr("نمط الاستيراد", "Import mode")}</span><strong>{tr("السجلات الصالحة فقط", "Valid records only")}</strong></div>
        </div>
        <div className="transfer-footer-note"><ShieldCheck size={16} /><span>{tr("تُضاف السجلات الجديدة الصالحة فقط؛ لا تُحدّث السجلات الموجودة ولا تُحذف. السجلات المرفوضة قابلة للتصحيح أو تنزيل التقرير.", "Only valid new records are added. Existing records are never updated or deleted; rejected records can be corrected or reported.")}</span></div>
        {lastImport && <div className="transfer-import-result" role="status">
          <strong>{tr("نتيجة الاستيراد", "Import result")}</strong>
          <span>{tr("الحالة", "Status")}: {operationStatus(lastImport.status)} · {tr("تم استيراد", "Inserted")}: {numberLabel(lastImport.counts.inserted, language)} · {tr("لم يتم استيراد", "Not imported")}: {numberLabel(lastImport.counts.rejected ?? 0, language)}</span>
          {!!lastImport.counts.rejected && <button type="button" className="btn btn-muted" disabled={busy !== ""} onClick={() => void downloadRejected(lastImport.id, true)}><Download size={15} />{tr("تقرير السجلات غير المستوردة", "Not-imported records report")}</button>}
        </div>}

        <section className="panel transfer-section">
          <div className="panel-head">
            <div><h3>{tr("الجداول المعتمدة", "Approved data tables")}</h3></div>
            <span className="tag">{numberLabel(schema.tables.filter((table) => table.approved).length, language)} {tr("معتمد", "approved")}</span>
          </div>
          <div className="transfer-groups">
            {groupsList.length === 0 && <div className="transfer-empty"><strong>{tr("لا توجد جداول مكتشفة", "No discovered tables")}</strong>{tr("سيظهر المخطط هنا عند توفره.", "The schema will appear here when available.")}</div>}
            {groupsList.map(([group, tables]) => <details className="transfer-group" key={group}>
              <summary className="transfer-group-head"><strong>{groups[group]?.[language === "ar" ? 0 : 1] || group}</strong><bdi className="mono">{tables.length}</bdi></summary>
              <div className="transfer-table-grid">
                {tables.map((table) => <article className="transfer-table-card" key={table.name}>
                  <div className="transfer-table-card__head"><div><strong>{language === "ar" ? table.labelAr : table.labelEn}</strong><small className="cell-sub mono">{table.name}</small></div>
                    <span className={`tag ${table.approved ? "" : "neutral"}`}>{table.approved ? tr("معتمد", "Approved") : tr("غير معتمد", "Not approved")}</span>
                  </div>
                  {!table.approved && <p>{(language === "ar" ? table.reasonAr : table.reasonEn) || tr("غير مصرح بالاستيراد لأسباب سلامة البيانات.", "Import is restricted for data-integrity reasons.")}</p>}
                  <div className="transfer-chips">
                    <button
                      type="button"
                      className={`transfer-chip transfer-chip--action ${table.approved && table.exportable ? "" : "transfer-chip--muted"}`}
                      data-transfer-export={table.name}
                      aria-label={tr(`تصدير ${language === "ar" ? table.labelAr : table.labelEn}`, `Export ${language === "ar" ? table.labelAr : table.labelEn}`)}
                      title={tr(`تصدير ${language === "ar" ? table.labelAr : table.labelEn}`, `Export ${language === "ar" ? table.labelAr : table.labelEn}`)}
                      disabled={!schema.ready || !table.approved || !table.exportable || busy !== "" || Boolean(pendingApply.current)}
                      onClick={() => void exportTable(table)}
                    ><Download size={12} />{table.exportable ? tr("تصدير", "Export") : tr("لا تصدير", "No export")}</button>
                    <button
                      type="button"
                      className={`transfer-chip transfer-chip--action ${table.approved && table.importable ? "" : "transfer-chip--muted"}`}
                      data-transfer-import={table.name}
                      aria-label={tr(`استيراد ${language === "ar" ? table.labelAr : table.labelEn}`, `Import ${language === "ar" ? table.labelAr : table.labelEn}`)}
                      title={tr(`استيراد ${language === "ar" ? table.labelAr : table.labelEn}`, `Import ${language === "ar" ? table.labelAr : table.labelEn}`)}
                      disabled={!schema.ready || !table.approved || !table.importable || busy !== "" || Boolean(file && importTargetName) || Boolean(preview) || backupRestoreActive || Boolean(pendingApply.current)}
                      onClick={(event) => openImportChooser(table, event.currentTarget)}
                    ><Upload size={12} />{table.importable ? tr("استيراد", "Import") : tr("تصدير فقط", "Export only")}</button>
                    <span className="transfer-chip transfer-chip--muted">{numberLabel(table.columns.length, language)} {tr("عمود", "columns")}</span>
                  </div>
                  {relationNames(table) && <p><strong>{tr("العلاقات:", "Relations:")}</strong> {relationNames(table)}</p>}
                </article>)}
              </div>
            </details>)}
          </div>
        </section>

        <input
          ref={fileInputRef}
          className="transfer-hidden-file-input"
          data-transfer-file-input="true"
          type="file"
          accept=".csv,.xlsx,.json,application/json,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          aria-label={tr("اختر ملفاً لاستيراده إلى الجدول المحدد", "Choose a file to import into the selected table")}
          onChange={handleFile}
        />

        {importTargetName && file && targetTable && <section className="panel transfer-section transfer-import-workflow" aria-live="polite">
          <div className="panel-head">
            <div><div className="eyebrow">{tr("استيراد جدول محدد", "SINGLE-TABLE IMPORT")}</div><h3 ref={workflowHeadingRef} tabIndex={-1}>{tr("استيراد إلى", "Import into")} {language === "ar" ? targetTable.labelAr : targetTable.labelEn}</h3><p><code className="mono">{targetTable.name}</code></p></div>
            <button type="button" className="btn btn-muted" onClick={closeImportWorkflow} disabled={busy !== "" || Boolean(pendingApply.current)}><X size={15} />{tr("إغلاق الاستيراد", "Close import")}</button>
          </div>
          <div className="transfer-section-body">
            <div className="transfer-import-file"><FileText size={16} /><span>{tr("الملف المحدد:", "Selected file:")} <strong dir="auto">{fileName}</strong></span></div>
            <div className="transfer-callout"><AlertTriangle size={16} /><span>{file.source === "external" ? tr("ملف خارجي: استخدم المعرّفات الرقمية للمفاتيح أو العلاقات فقط بعد تأكيد أنها تشير إلى سجلات قاعدة البيانات الحالية.", "External file: use numeric primary or foreign IDs only after confirming they refer to records in the current database.") : tr("ملف من قاعدة البيانات نفسها: يمكن استخدام المراجع الرقمية، مع بقاء التحقق من المفاتيح والعلاقات إلزامياً.", "Same-database file: numeric references may be used, while key and relation validation still applies.")}</span></div>
            {file.source === "external" && <label className="check-row transfer-safety-check">
              <input type="checkbox" checked={confirmLocalIds} disabled={busy !== "" || Boolean(pendingApply.current)} onChange={(event) => { clearWorkflow(); setConfirmLocalIds(event.target.checked); }} />
              <span><strong>{tr("أؤكد أن المعرّفات الرقمية في الملف تشير إلى سجلات قاعدة البيانات الحالية", "I confirm numeric IDs in this file refer to records in the current database")}</strong><small>{tr("قد تشير المعرّفات الأساسية أو المرتبطة إلى سجلات مختلفة في قاعدة أخرى؛ اترك التأكيد غير محدد ما لم تتحقق من مصدرها.", "Primary or foreign IDs may refer to different records in another database; leave unchecked unless you have verified their source.")}</small></span>
            </label>}
            {targetTable.name === "users" && <div className="transfer-password-note"><ShieldCheck size={15} /><span>{tr("عند استيراد مستخدمين جدد، يحفظ الخادم تجزئة كلمة مرور عشوائية غير قابلة للاستخدام ويلزم تغييرها؛ يعيّن المسؤول كلمة صالحة من إدارة المستخدمين. لا تُستورد كلمات مرور المستخدمين الحاليين ولا تُصدّر أو تُحدّث.", "For new users, the server stores a random, unusable password hash and requires a change; an admin sets a usable password in user management. Existing users’ passwords are never imported, exported or updated.")}</span></div>}
            <div className="transfer-import-target"><span>{tr("جدول الوجهة", "Target table")}</span><strong>{language === "ar" ? targetTable.labelAr : targetTable.labelEn}</strong><code className="mono">{targetTable.name}</code></div>
            <div className="transfer-flow-grid" style={{ marginTop: 14 }}>
              <div className="transfer-field"><label htmlFor="transfer-file-table">{tr("جدول المصدر في الملف", "Source table in file")}</label><select id="transfer-file-table" value={fileTableName} disabled={busy !== "" || Boolean(pendingApply.current)} onChange={(event) => { rememberCurrentMapping(); clearWorkflow(); setFileTableName(event.target.value); }}>
                {file.tables.map((table) => <option key={table.name} value={table.name}>{table.name} · {table.rows.length} {tr("صف", "rows")}</option>)}
              </select></div>
              <div className="transfer-field"><label>{tr("تنسيق الملف", "File format")}</label><div className="transfer-file-type">{(() => { const ext = fileName.includes(".") ? fileName.split(".").pop()?.trim().toUpperCase() : ""; return ext ? <bdi className="mono">{ext}</bdi> : tr("ملف", "File"); })()}</div></div>
            </div>
            {selectedFileTable && <div style={{ marginTop: 14 }}>
              <div className="transfer-mapping-summary" data-transfer-mapping-summary>
                <div><strong>{tr("ربط الأعمدة", "Column mapping")}</strong><span>{tr("مطابقة دقيقة تلقائية", "Exact automatic matches")}</span></div>
                <div className="transfer-mapping-counts" aria-live="polite">
                  <span className="is-mapped">{tr("مربوط", "Mapped")} <b>{numberLabel(mappingCounts.mapped, language)}</b></span>
                  <span>{tr("متجاوز", "Skipped")} <b>{numberLabel(mappingCounts.skipped, language)}</b></span>
                  <span>{tr("مشتق", "Derived")} <b>{numberLabel(mappingCounts.derived, language)}</b></span>
                  <span className={mappingCounts.required ? "is-required" : ""}>{tr("مطلوب غير مربوط", "Required unmapped")} <b>{numberLabel(mappingCounts.required, language)}</b></span>
                </div>
                <button type="button" className="btn btn-muted transfer-mapping-toggle" data-transfer-mapping-toggle aria-expanded={mappingExpanded} aria-controls="transfer-mapping-editor" onClick={() => setMappingExpanded(value => !value)}>
                  {mappingExpanded ? tr("إخفاء الربط", "Hide mappings") : tr("مراجعة الربط", "Review mappings")} <ChevronDown size={15} />
                </button>
              </div>
              {missingRequiredColumns.length > 0 && <p className="transfer-map-duplicate" data-transfer-missing-fields>{tr("حقول مطلوبة غير مربوطة:", "Required fields not mapped:")} {missingRequiredColumns.map(column => fieldLabel(column.name, targetTable)).join(language === "ar" ? "، " : ", ")}</p>}
              <div className="transfer-import-steps" aria-label={tr("مراحل الاستيراد", "Import stages")}>
                <span className="is-complete"><CheckCircle2 size={14} />{tr("اختيار الملف", "Choose")}</span><i />
                <span className={!preview ? "is-current" : "is-complete"}>{preview ? <CheckCircle2 size={14} /> : <FileSpreadsheet size={14} />}{tr("مراجعة الربط", "Review")}</span><i />
                <span className={preview ? "is-current" : ""}><ShieldCheck size={14} />{tr("تأكيد", "Confirm")}</span>
              </div>
              <div id="transfer-mapping-editor" hidden={!mappingExpanded}>
              <div className="transfer-mapping-tools">
                <label htmlFor="transfer-mapping-search">{tr("بحث في الأعمدة", "Search columns")}</label>
                <input id="transfer-mapping-search" data-transfer-mapping-search type="search" value={mappingSearch} placeholder={tr("اسم عمود المصدر أو الوجهة", "Source or destination field")} onChange={event => setMappingSearch(event.target.value)} />
                <span>{numberLabel(selectedFileTable.headers.length, language)} {tr("عمود مصدر", "source columns")}</span>
              </div>
              <div className="transfer-mapping-table-wrap">
              <table className="transfer-mapping-table" data-transfer-mapping-table>
                <thead><tr><th>{tr("عمود الملف", "File column")}</th><th aria-label={tr("الاتجاه", "Direction")}></th><th>{tr("حقل الوجهة", "Destination field")}</th></tr></thead>
                <tbody>
                {filteredMappingHeaders.map((header) => <tr key={header} data-transfer-mapping-row={header} className={!mappingColumns[header] ? "is-skipped" : ""}>
                  <td><code dir="auto">{header}</code>{!mappingColumns[header] && <small>{targetTable.columns.some(column => column.name === header && !column.writable) ? tr("محسوب تلقائيًا", "Calculated automatically") : tr("لن يُستورد", "Not imported")}</small>}</td><td><ArrowLeftRight className="transfer-map-arrow" size={15} /></td>
                  <td><select data-transfer-mapping-select={header} aria-label={`${tr("وجهة العمود", "Column target")} ${header}`} value={mappingColumns[header] || ""} disabled={busy !== "" || Boolean(pendingApply.current)} onChange={(event) => {
                    clearWorkflow();
                    const columns = { ...mappingColumns, [header]: event.target.value };
                    setMappingColumns(columns);
                    setNullColumns(current => mappedNullColumns(targetTable, columns, current));
                  }}>
                    <option value="">{tr("تجاوز هذا العمود", "Skip this column")}</option>
                    {targetTable.columns.filter((column) => column.writable).map((column) => {
                      const foreignNumeric = file.source === "external" && targetTable.relations.some((relation) => relation.columns.includes(column.name)) && /int|numeric|serial|bigint/i.test(column.type);
                      const localIdConfirmationNeeded = foreignNumeric && !confirmLocalIds;
                      return <option key={column.name} value={column.name} disabled={localIdConfirmationNeeded}>{language === "ar" ? column.labelAr : column.labelEn} · {column.name}{localIdConfirmationNeeded ? ` — ${tr("يتطلب تأكيد المعرّفات المحلية", "requires local-ID confirmation")}` : ""}</option>;
                    })}
                  </select></td>
                </tr>)}
                {!filteredMappingHeaders.length && <tr><td colSpan={3}>{tr("لا توجد أعمدة مطابقة للبحث", "No columns match this search")}</td></tr>}
                </tbody>
              </table>
              </div>
              {duplicateDestinations.length > 0 && <div className="transfer-map-duplicate" role="alert">{tr("توجد وجهات مكررة. اختر وجهة مختلفة أو تجاوز أحد الأعمدة:", "Duplicate destinations detected. Choose a different field or skip one source column:")} {duplicateDestinations.map(name => fieldLabel(name, targetTable)).join("، ")}</div>}
              </div>
              <details className="transfer-advanced">
              <summary>{tr("خيارات المطابقة والقيم الفارغة والقوالب", "Matching, blank-value and template options")} <small>{matchKey.join(" + ") || "—"}{nullColumns.length > 0 ? ` · NULL: ${numberLabel(nullColumns.length, language)}` : ""}</small></summary>
              <div className="transfer-flow-grid" style={{ marginTop: 12 }}>
                <div className="transfer-field"><label htmlFor="transfer-key">{tr("مفتاح مطابقة السجلات الموجودة", "Existing-row match key")}</label>
                  <select id="transfer-key" value={JSON.stringify(matchKey)} disabled={!targetTable.keys.length || busy !== "" || Boolean(pendingApply.current)} onChange={(event) => { clearWorkflow(); setMatchKey(JSON.parse(event.target.value) as string[]); }}>
                    {targetTable.keys.map((key) => <option key={key.join("|")} value={JSON.stringify(key)}>{key.join(" + ")}</option>)}
                    {!targetTable.keys.length && <option value="[]">{tr("بدون مفتاح فريد", "No unique key")}</option>}
                  </select>
                  <small>{targetTable.keys.length ? tr("تُطابق السجلات الموجودة بهذا المفتاح؛ يمكن ترك المعرّفات المولّدة تلقائياً فارغة للصفوف الجديدة.", "This key matches existing rows; autogenerated IDs may be omitted for new rows.") : tr("هذا الجدول للإدراج فقط لأن ليس له مفتاح فريد؛ يمكن ترك المعرّفات المولّدة تلقائياً فارغة للصفوف الجديدة.", "This table is insert-only because it has no unique key; autogenerated IDs may be omitted for new rows.")}</small>
                </div>
                <div className="transfer-field"><label>{tr("إدراج قيمة فارغة صراحةً للسجلات الجديدة", "Explicit NULL values for new records")}</label>
                  <div className="transfer-null-box">{clearableMappingColumns(targetTable, mappingColumns).map((column) => <label className="transfer-null-option" key={column.name}>
                    <input type="checkbox" checked={nullColumns.includes(column.name)} disabled={busy !== "" || Boolean(pendingApply.current)} onChange={(event) => { clearWorkflow(); setNullColumns((current) => event.target.checked ? [...current, column.name] : current.filter((name) => name !== column.name)); }} />
                    {language === "ar" ? column.labelAr : column.labelEn} <code>{column.name}</code>
                  </label>)}</div>
                  <small>{tr("الخلايا الفارغة تُتجاوز افتراضيًا لاستخدام القيمة الافتراضية للحقل. اختيار العمود يُدرج NULL في السجلات الجديدة فقط، ولا يمس السجلات الموجودة.", "Blank cells are skipped by default to use the field default. Selecting a column inserts NULL for new records only; existing records are not affected.")}</small>
                </div>
              </div>
              <div className="transfer-template-row">
                <select aria-label={tr("القوالب المتوافقة", "Compatible templates")} value={selectedTemplate} disabled={busy !== "" || Boolean(pendingApply.current)} onChange={(event) => setSelectedTemplate(event.target.value)}>
                  <option value="">{tr("استخدام قالب محفوظ…", "Use a saved template…")}</option>
                  {compatibleTemplates.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
                </select>
                <button type="button" className="btn btn-muted" onClick={useTemplate} disabled={!selectedTemplate || busy !== "" || Boolean(pendingApply.current)}><ChevronDown size={15} />{tr("تطبيق القالب", "Apply template")}</button>
                <input aria-label={tr("اسم القالب", "Template name")} placeholder={tr("اسم القالب", "Template name")} value={templateName} disabled={busy !== "" || Boolean(pendingApply.current)} onChange={(event) => setTemplateName(event.target.value)} />
                <button type="button" className="btn btn-muted" onClick={() => void saveTemplate()} disabled={!templateName.trim() || busy !== "" || Boolean(pendingApply.current)}><Save size={15} />{tr("حفظ الربط", "Save mapping")}</button>
              </div>
              </details>
              <div className="transfer-template-row">
                <button type="button" className="btn btn-primary" onClick={() => {
                  rememberCurrentMapping();
                  const mapping = currentMapping();
                  if (mapping) void createPreview(mapping);
                }} disabled={!targetTable || !selectedFileTable || duplicateDestinations.length > 0 || (file.source === "external" && !confirmLocalIds) || busy !== "" || Boolean(pendingApply.current)}>
                  <FileSpreadsheet size={16} />{busy === "preview" ? tr("جارٍ إعداد المعاينة…", "Preparing preview…") : tr("معاينة الاستيراد", "Preview import")}
                </button>
              </div>
            </div>}
          </div>
        </section>}

        <div ref={tablePreviewTarget} />
        {preview && (preview.kind === "restore" ? restorePreviewTarget.current : tablePreviewTarget.current) && createPortal(<section className="panel transfer-section" aria-live="polite">
          <div className="panel-head"><div><div className="eyebrow">{preview.kind === "restore" ? tr("معاينة الاستعادة", "RESTORE PREVIEW") : tr("قبل التطبيق", "REVIEW BEFORE APPLY")}</div><h3>{tr("مراجعة الصفوف والتغييرات", "Review rows and changes")}</h3><p>{tr("انتهاء المعاينة:", "Preview expires:")} {dateLabel(preview.expiresAt, language)} · <code className="mono">{preview.id}</code></p></div><button type="button" className="btn btn-muted" onClick={() => { if (pendingApply.current) return; setPreview(null); setApprovals({}); setConfirmAdminGrants(false); }} disabled={busy !== "" || Boolean(pendingApply.current)}><X size={15} />{tr("إغلاق", "Close")}</button></div>
          {(() => { const c = counts(preview.rows); return <div className="transfer-preview-summary">
            {preview.kind === "restore" && <strong>{numberLabel(preview.rows.length, language)} {tr("صف", "rows")}</strong>}
            <span className="transfer-status transfer-status--new" data-transfer-valid-count>{preview.kind === "import" ? tr("سجلات صحيحة جاهزة للاستيراد", "Valid records ready to import") : tr("جديد", "New")} · {numberLabel(preview.kind === "import" ? validImportCount : c.new, language)}</span>
            {preview.kind === "restore" && <span className="transfer-status transfer-status--existing">{tr("موجود", "Existing")} · {numberLabel(c.existing, language)}</span>}
            <span className="transfer-status transfer-status--conflict">{tr("تعارض", "Conflict")} · {numberLabel(c.conflict, language)}</span>
            <span className="transfer-status transfer-status--invalid">{tr("غير صالح", "Invalid")} · {numberLabel(c.invalid, language)}</span>
            {preview.kind === "restore" && <span className="transfer-chip transfer-chip--muted">{tr("إدراجات محتفظ بها", "Retained inserts")}: {numberLabel(preview.retainedInserts || 0, language)}</span>}
          </div>; })()}
          {preview.kind === "import" && <div className={`transfer-import-plan${validImportCount === 0 ? " is-blocked" : ""}`} data-transfer-import-plan>
            <div><strong>{tr("قبل التأكيد", "Before confirmation")}</strong><span>{tr("سيُستورد", "Will import")} <b data-transfer-expected-import>{numberLabel(validImportCount, language)}</b> · {tr("سيُستثنى", "Will exclude")} <b data-transfer-expected-excluded>{numberLabel(rejectedImportCount, language)}</b></span></div>
            {validImportCount === 0 && <p role="alert">{tr("لا توجد سجلات صالحة للاستيراد. صحّح السجلات أو اختر ملفاً آخر؛ لم يُرسل أي طلب تطبيق.", "There are no valid records to import. Correct the rejected records or choose another file; no apply request was sent.")}</p>}
            {rejectedImportCount > 0 && validImportCount > 0 && <strong className="transfer-import-plan__action">{tr("استثناء غير الصالح واستيراد الصالح", "Exclude invalid records and import valid records")}</strong>}
          </div>}
          {(preview.kind === "import" ? rejectedImportCount > 0 : preview.rows.some((row) => row.status === "invalid" || row.status === "conflict")) && <div className="transfer-callout" style={{ margin: 12 }}><AlertTriangle size={16} /><span>{preview.kind === "import"
            ? tr("ستُستبعد السجلات غير الصالحة والمتعارضة، ولن تمنع استيراد السجلات الصالحة. يمكنك تصحيحها قبل الاستيراد أو تنزيل تقرير بها.", "Invalid and conflicting records are excluded without blocking valid records. Correct them before importing or download their report.")
            : tr("يوجد تعارض أو صف غير صالح؛ يمنع التطبيق بالكامل حتى إنشاء معاينة سليمة.", "A conflict or invalid row blocks the entire apply until a clean preview is created.")}</span>
            {preview.kind === "import" && <button type="button" className="btn btn-muted" disabled={busy !== "" || editingRow !== null} onClick={() => void downloadRejected(preview.id, false)}><Download size={15} />{tr("تنزيل التقرير", "Download report")}</button>}
          </div>}
          <div className="transfer-preview-list">
            {previewRows.map((row) => {
              const selected = approvals[row.index] || [];
              const isBlocked = row.status === "invalid" || row.status === "conflict" || row.errors.length > 0;
              const rowChanges = row.status === "new" ? Object.entries(row.values).map(([column, value]) => ({ column, old: null, new: value })) : row.changes;
              return <article key={`${row.table}-${row.index}`} className="transfer-preview-row">
                <div className="transfer-preview-row__head">
                  <strong><code className="mono">{row.table}</code> · {tr("صف", "Row")} {numberLabel(row.index + 1, language)}</strong>
                  <span className={`transfer-status transfer-status--${row.status}`}>{statusLabel(row.status)}</span>
                  {!isBlocked && row.status === "new" && <small>{tr("يُضاف عند تأكيد السجلات الجديدة", "Added when new additions are confirmed")}</small>}
                </div>
                {rowChanges.length > 0 && <div className="transfer-diffs">
                  {rowChanges.map((diff) => <div className="transfer-diff" key={diff.column}>
                    {preview.kind === "restore" && row.status === "existing" && !isBlocked ? <label className="transfer-row-approval"><input type="checkbox" checked={selected.includes(diff.column)} disabled={busy !== "" || Boolean(pendingApply.current)} onChange={(event) => toggleApproval(row, diff.column, event.target.checked)} />{tr("تطبيق", "Apply")}</label> : <strong>{language === "ar" ? targetTable?.columns.find((column) => column.name === diff.column)?.labelAr || diff.column : targetTable?.columns.find((column) => column.name === diff.column)?.labelEn || diff.column}</strong>}
                    <code>{diff.column}</code>
                    <div className="transfer-diff__value">{diff.old === null ? tr("— لا قيمة سابقة —", "— no previous value —") : diff.old}</div>
                    <div className="transfer-diff__value transfer-diff__value--new">{diff.new === null ? tr("NULL", "NULL") : diff.new}</div>
                  </div>)}
                </div>}
                {row.errors.length > 0 && <ul className="transfer-row-errors">{row.errors.map((item, index) => {
                  const message = knownErrorMessage(item.message, tr);
                  const errorTable = schema?.tables.find(table => table.name === row.table);
                  return <li key={`${item.column}-${index}`}>{item.column && <><strong>{fieldLabel(item.column, errorTable)}</strong>: </>}{message || tr("تعذر التحقق من هذه القيمة", "This value could not be validated")} <details><summary>{tr("تفاصيل فنية", "Technical details")}</summary><code dir="ltr">{item.message || "ROW_VALIDATION_ERROR"}</code></details></li>;
                })}</ul>}
                {preview.kind === "import" && isBlocked && schema?.tables.some(table => table.name === row.table) && <>
                  {editingRow === row.index
                    ? <ImportRowRepair key={`${preview.id}-${row.index}`} row={row} table={schema.tables.find(table => table.name === row.table)!} language={language} busy={busy !== ""} onSave={values => correctRow(row, values)} onCancel={() => setEditingRow(null)} />
                    : <button type="button" className="btn btn-muted" data-transfer-repair={row.index} disabled={busy !== "" || Boolean(pendingApply.current)} onClick={() => setEditingRow(row.index)}>{tr("تصحيح السجل", "Correct record")}</button>}
                </>}
              </article>;
            })}
            {preview.rows.length === 0 && <div className="transfer-empty"><strong>{preview.kind === "import" ? tr("لا توجد سجلات جديدة للاستيراد", "No new records to import") : tr("لا توجد صفوف للمعاينة", "No rows to preview")}</strong>{preview.kind === "import" ? tr("جميع السجلات موجودة بالفعل؛ تم تجاوزها دون أي تعديل.", "All records already exist and were skipped without changes.") : tr("لم يتضمن الملف صفوفاً قابلة للعرض.", "The file contained no rows to display.")}</div>}
            {preview.kind === "import" && preview.rows.length > 0 && previewRows.length === 0 && <div className="transfer-empty"><strong>{tr("لا توجد سجلات تحتاج إلى تصحيح", "No records need correction")}</strong>{tr("السجلات الصحيحة محسوبة في الإجمالي أعلاه، وستُستورد بعد التأكيد.", "Valid records are counted above and will be imported after confirmation.")}</div>}
          </div>
          {(preview.kind === "import" ? validImportCount > 0 : preview.rows.some((row) => row.status === "new")) && <label className="check-row" style={{ margin: "0 14px 12px" }}>
            <input type="checkbox" disabled={busy==="apply"||uncertain} checked={confirmNew} onChange={(event) => setConfirmNew(event.target.checked)} />
            <strong>{tr("أوافق صراحةً على إدراج جميع الصفوف الجديدة في هذه المعاينة", "I explicitly approve inserting all new rows in this preview")}</strong>
          </label>}
          {preview.requiresAdminConfirmation && <label className="check-row transfer-admin-confirm">
            <input type="checkbox" disabled={busy==="apply"||uncertain} checked={confirmAdminGrants} onChange={(event) => setConfirmAdminGrants(event.target.checked)} />
            <span><strong>{tr("أؤكد صراحةً مراجعة تغييرات صلاحيات المسؤول والموافقة عليها", "I explicitly approve the reviewed administrator access changes")}</strong><small>{tr("قد تمنح هذه المعاينة صلاحيات مسؤول أو تزيل وصول المسؤول الحالي؛ تحقق من كل تغيير قبل المتابعة.", "This preview may grant administrator access or remove the current administrator’s access; review every change before proceeding.")}</small></span>
          </label>}
          <div className="transfer-section-body transfer-inline">
            {uncertain&&<p role="alert">{tr("تعذر تأكيد النتيجة. إعادة المحاولة ترسل نفس العملية دون تكرارها.", "Result not confirmed. Retry sends the exact same operation without duplication.")}</p>}
            <button type="button" className="btn btn-primary" data-transfer-apply="true" onClick={() => void applyPreview()} disabled={busy !== "" || editingRow !== null || (preview.kind === "import" && validImportCount === 0) || (preview.kind === "restore" && preview.rows.some((row) => row.status === "invalid" || row.status === "conflict")) || ((preview.kind === "import" ? validImportCount > 0 : preview.rows.some((row) => row.status === "new")) && !confirmNew) || (preview.requiresAdminConfirmation && !confirmAdminGrants) || (!preview.rows.some((row) => row.status === "new") && !preview.rows.some((row) => (approvals[row.index]?.length || 0) > 0))}>
              <CheckCircle2 size={16} />{busy === "apply" ? tr("جارٍ التطبيق…", "Applying…") : preview.kind === "import" && rejectedImportCount > 0 ? tr("استثناء غير الصالح واستيراد الصالح", "Exclude invalid records and import valid records") : preview.kind === "import" ? tr("استيراد السجلات الصالحة", "Import valid records") : tr("تطبيق الموافقات المحددة", "Apply selected approvals")}
            </button>
            <span className="muted-text">{preview.kind === "import" ? tr("تُضاف السجلات الجديدة فقط. السجلات الموجودة لا تُعرض ولا تُحدّث.", "Only new records are added. Existing records are neither displayed nor updated.") : tr("سيتم تطبيق التغييرات المحددة فقط. لا تتضمن الاستعادة حذف الإدراجات اللاحقة.", "Only selected changes are applied. Restore never deletes later inserts.")}</span>
          </div>
        </section>, (preview.kind === "restore" ? restorePreviewTarget.current : tablePreviewTarget.current)!)}

        <section className="panel transfer-section">
          <div className="panel-head"><div><div className="eyebrow">{tr("سجل العمليات المحمي", "PROTECTED OPERATION LOG")}</div><h3>{tr("العمليات والنسخ الاحتياطية", "Operations and backups")}</h3><p>{tr("التنزيل محمي ويتاح وفق مدة الاحتفاظ المعروضة أعلاه.", "Downloads are protected and available within the retention period shown above.")}</p></div><Clock3 size={20} color="var(--teal)" /></div>
          {busy === "load" && !operations.length ? <div className="transfer-loading"><div className="skeleton" /><div className="skeleton" /></div> : operations.length ? <div className="transfer-operations">
            {operations.map((operation) => <article className="transfer-operation" key={operation.id}>
              <div className="transfer-operation-main"><strong>{operationKind(operation.kind)} · <code className="mono">{operation.id}</code></strong>
                <div className="transfer-operation-meta"><span>{dateLabel(operation.createdAt, language)}</span><span className="tag neutral">{operationStatus(operation.status)}</span>
                  {operation.counts.inserted !== undefined && <span>{tr("مدرج", "Inserted")} {numberLabel(operation.counts.inserted, language)}</span>}
                  {operation.counts.updated !== undefined && <span>{tr("محدّث", "Updated")} {numberLabel(operation.counts.updated, language)}</span>}
                  {operation.counts.rows !== undefined && <span>{tr("صف", "Rows")} {numberLabel(operation.counts.rows, language)}</span>}
                  {!!operation.counts.rejected && <span>{tr("لم يتم استيراد", "Not imported")} {numberLabel(operation.counts.rejected, language)}</span>}
                </div>
              </div>
              <div className="transfer-toolbar">
                <button type="button" className="btn btn-muted" onClick={async () => { setBusy(`report-${operation.id}`); setError(null); try { await downloadResponse(`/api/data-transfer/operations/${encodeURIComponent(operation.id)}`, `operation-${operation.id}.json`); } catch (e) { setError(localError(e, tr)); } finally { setBusy(""); } }} disabled={busy !== ""}><FileText size={15} />{tr("تنزيل التقرير", "Download report")}</button>
                {!!operation.counts.rejected && <button type="button" className="btn btn-muted" disabled={busy !== ""} onClick={() => void downloadRejected(operation.id, true)}><Download size={15} />{tr("تقرير السجلات غير المستوردة", "Not-imported records report")}</button>}
              </div>
            </article>)}
          </div> : <div className="transfer-empty"><strong>{tr("لا توجد عمليات مسجلة", "No recorded operations")}</strong>{tr("ستظهر عمليات النقل والنسخ الاحتياطية هنا بعد استخدامها.", "Transfer operations and backups will appear here when available.")}</div>}
        </section>
      </>}
      </div>
      <div id="transfer-panel-backups" role="tabpanel" aria-labelledby="transfer-tab-backups" hidden={activeSection !== "backups"} aria-hidden={activeSection !== "backups"}>
        {backupsMounted && <>
          <div ref={restorePreviewTarget} />
          <DatabaseBackupsPanel language={language} lockRestore={importDirty || Boolean(preview)} onBusyChange={setBackupChildBusy} onDirtyChange={setBackupChildDirty} onRestoreStateChange={setBackupRestoreActive} />
          <section className="panel transfer-section">
            <div className="panel-head"><div><div className="eyebrow">{tr("نسخ العمليات", "OPERATION BACKUPS")}</div><h3>{tr("نسخ عمليات النقل", "Transfer operation backups")}</h3><p>{tr("تُراجع الاستعادة هنا قبل تطبيق التغييرات المحددة.", "Review a restore here before applying selected changes.")}</p></div><Clock3 size={20} color="var(--teal)" /></div>
            {importDirty && <div className="transfer-callout"><AlertTriangle size={16} /><span>{tr("أكمل مراجعة استيراد الجداول قبل بدء استعادة نسخة.", "Finish the table import review before starting a restore.")}</span></div>}
            {operations.filter(operation => operation.backup).length ? <div className="transfer-operations">
              {operations.filter(operation => operation.backup).map(operation => <article className="transfer-operation" key={operation.id} data-transfer-backup-operation={operation.id}>
                <div className="transfer-operation-main"><strong>{operationKind(operation.kind)} · <code className="mono">{operation.id}</code></strong><div className="transfer-operation-meta"><span>{dateLabel(operation.createdAt, language)}</span><span className="tag neutral">{operationStatus(operation.status)}</span>{operation.counts.rows !== undefined && <span>{tr("صف", "Rows")} {numberLabel(operation.counts.rows, language)}</span>}</div></div>
                <div className="transfer-toolbar">
                  <button type="button" className="btn btn-muted" onClick={async () => { setBusy(`backup-${operation.id}`); setError(null); try { await downloadResponse(`/api/data-transfer/backups/${encodeURIComponent(operation.id)}`, `backup-${operation.id}.json`); } catch (e) { setError(localError(e, tr)); } finally { setBusy(""); } }} disabled={busy !== ""}><Download size={15} />{tr("تنزيل النسخة", "Download backup")}</button>
                  <button type="button" className="btn btn-danger" onClick={() => { setActiveSection("backups"); void previewRestore(operation); }} disabled={busy !== "" || importDirty || Boolean(preview) || backupRestoreActive || Boolean(pendingApply.current)}><RotateCcw size={15} />{busy === `restore-${operation.id}` ? tr("جارٍ تجهيز الاستعادة…", "Preparing restore…") : tr("معاينة الاستعادة", "Preview restore")}</button>
                </div>
              </article>)}
            </div> : <div className="transfer-empty"><strong>{tr("لا توجد نسخ لعمليات النقل", "No transfer backups")}</strong>{tr("ستظهر النسخ بعد تنفيذ عمليات النقل.", "Operation backups will appear after a transfer is completed.")}</div>}
          </section>
        </>}
      </div>
    </div>
  );
}
