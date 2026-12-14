import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeftRight, ChevronLeft, ChevronRight, Database, Download, Eye, Printer, RefreshCw, Search, X } from "lucide-react";
import { PRINTING_CYLINDERS } from "../../../shared/customer-product-fields";
import i18n, { translate } from "../i18n";
import { api, type Row } from "../lib/app-api";
import { fetchBrandingSnapshot } from "../lib/branding";
import { formatWholeNumber } from "../lib/format-number";
import { createLatestRequestGate } from "../lib/listing";
import { useDialogReturnFocus } from "../lib/use-dialog-return-focus";
import "./LegacyCustomerProductsTab.css";

export interface LegacyProductRow {
  id: number;
  customer_name: string | null;
  customer_name_ar: string | null;
  drawer_code: string | null;
  category_name: string | null;
  category_name_ar: string | null;
  item_name: string | null;
  item_full_name: string | null;
  size_caption: string | null;
  width: string | number | null;
  left_f: string | number | null;
  right_f: string | number | null;
  thickness: string | number | null;
  thickness_one: string | number | null;
  printing_cylinder: string | null;
  length_cm: string | number | null;
  cutting_length_cm: string | number | null;
  raw_material: string | null;
  master_batch_name: string | null;
  printed: string | null;
  cutting_unit: string | null;
  unit_weight_kg: string | number | null;
  packing: string | null;
  punching: string | null;
  cover: string | null;
  volum: string | number | null;
  knife: string | null;
  notes: string | null;
  unit_qty: string | number | null;
  package_kg: string | number | null;
}

interface LegacyResponse {
  rows: LegacyProductRow[];
  total: number;
  limit: number;
  offset: number;
}

const PAGE_SIZE = 50;

function cleanStr(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = String(v).trim();
  if (s === "" || s.toLowerCase() === "null") return "";
  return s;
}

function cleanPositiveWholeStr(v: unknown): string {
  const s = cleanStr(v);
  if (!s) return "";
  const n = Number(s);
  if (Number.isFinite(n) && Math.round(n) > 0) return String(Math.round(n));
  return "";
}

function cleanNonNegativeWholeStr(v: unknown): string {
  const s = cleanStr(v);
  if (!s) return "";
  const n = Number(s);
  if (Number.isFinite(n) && n >= 0) return String(Math.round(n));
  return "";
}

function cleanPositiveDecimalStr(v: unknown, maxIntegerDigits = 5, maxDecimalDigits = 3): string {
  const s = cleanStr(v);
  if (!s) return "";
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) return "";
  const formatted = Number(n.toFixed(maxDecimalDigits)).toString();
  const pattern = new RegExp(`^\\d{1,${maxIntegerDigits}}(?:\\.\\d{1,${maxDecimalDigits}})?$`);
  return pattern.test(formatted) && Number(formatted) > 0 ? formatted : "";
}

function mapLegacyCuttingUnit(raw: unknown): string {
  const s = cleanStr(raw);
  if (!s) return "كيلو";
  const lower = s.toLowerCase();
  if (lower === "kg" || lower === "kg." || lower === "kilo" || s === "كيلو") return "كيلو";
  if (lower === "roll" || lower === "roll w/core" || lower === "core" || s === "رول") return "رول";
  if (lower === "pkt" || lower === "packet" || s === "باكت") return "باكت";
  if (lower === "box" || s === "كرتون") return "كرتون";
  if (lower === "pcs" || lower === "pcs." || lower === "peace" || lower === "piece" || s === "كيس") return "كيس";
  return s.slice(0, 20);
}

export function mapLegacyRowToCustomerProduct(legacy: LegacyProductRow): Row {
  const rawCyl = cleanStr(legacy.printing_cylinder);
  let printing_cylinder = "بدون طباعة";
  if (rawCyl) {
    if (PRINTING_CYLINDERS.includes(rawCyl)) {
      printing_cylinder = rawCyl;
    } else {
      const parsed = Number.parseFloat(rawCyl.replace(/[^\d.]/g, ""));
      const candidate = Number.isFinite(parsed) && parsed > 0 ? `${Math.round(parsed)}"` : "";
      if (candidate && PRINTING_CYLINDERS.includes(candidate)) {
        printing_cylinder = candidate;
      }
    }
  }

  const rawMatUpper = cleanStr(legacy.raw_material).toUpperCase();
  const rawMaterialMap: Record<string, string> = {
    HDPE: "HDPE",
    LDPE: "LDPE",
    LLDPE: "LLDPE",
    REGRIND: "Regrind",
  };
  const raw_material = rawMaterialMap[rawMatUpper] || "";

  const cutting_length_cm =
    cleanPositiveWholeStr(legacy.length_cm) || cleanPositiveWholeStr(legacy.cutting_length_cm);

  return {
    __legacy_map: true,
    customer_id: "",
    category_id: "",
    item_id: "",
    width: cleanPositiveWholeStr(legacy.width),
    left_facing: cleanNonNegativeWholeStr(legacy.left_f),
    right_facing: cleanNonNegativeWholeStr(legacy.right_f),
    thickness: cleanPositiveWholeStr(legacy.thickness),
    density: "0.95",
    printing_cylinder,
    cutting_length_cm,
    raw_material,
    master_batch_id: "",
    cutting_unit: mapLegacyCuttingUnit(legacy.cutting_unit),
    punching: "بدون",
    unit_weight_kg: cleanPositiveDecimalStr(legacy.unit_weight_kg, 5, 3) || "1",
    unit_quantity: cleanPositiveWholeStr(legacy.unit_qty) || "20",
    notes: cleanStr(legacy.notes),
    status: "active",
  };
}

function formatCell(v: unknown): string {
  const s = cleanStr(v);
  return s || "—";
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function useDebounced<T>(value: T, delay = 350): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(id);
  }, [value, delay]);
  return debounced;
}

type ColumnDef = {
  key: string;
  label: string;
  print?: boolean;
  render: (row: LegacyProductRow, isAr: boolean) => React.ReactNode;
  text: (row: LegacyProductRow, isAr: boolean) => string;
};

function bilingualText(ar: string | null, en: string | null, isAr: boolean): string {
  const a = cleanStr(ar);
  const e = cleanStr(en);
  if (!a && !e) return "—";
  if (isAr) return a || e;
  return e || a;
}

function bilingualNode(ar: string | null, en: string | null, isAr: boolean): React.ReactNode {
  const a = cleanStr(ar);
  const e = cleanStr(en);
  if (!a && !e) return "—";
  if (a && e && a !== e) {
    return (
      <div className="lcp-bilingual">
        <span>{isAr ? a : e}</span>
        <small>{isAr ? e : a}</small>
      </div>
    );
  }
  return a || e;
}

const COLUMNS: ColumnDef[] = [
  {
    key: "customer",
    label: "العميل",
    print: true,
    render: (r, isAr) => bilingualNode(r.customer_name_ar, r.customer_name, isAr),
    text: (r, isAr) => bilingualText(r.customer_name_ar, r.customer_name, isAr),
  },
  {
    key: "drawer_code",
    label: "رقم الدرج",
    print: true,
    render: (r) => formatCell(r.drawer_code),
    text: (r) => formatCell(r.drawer_code),
  },
  {
    key: "category",
    label: "الفئة",
    print: true,
    render: (r, isAr) => bilingualNode(r.category_name_ar, r.category_name, isAr),
    text: (r, isAr) => bilingualText(r.category_name_ar, r.category_name, isAr),
  },
  {
    key: "item",
    label: "الصنف",
    print: true,
    render: (r) => formatCell(r.item_full_name || r.item_name),
    text: (r) => formatCell(r.item_full_name || r.item_name),
  },
  {
    key: "size_caption",
    label: "المقاس",
    print: true,
    render: (r) => formatCell(r.size_caption),
    text: (r) => formatCell(r.size_caption),
  },
  {
    key: "width",
    label: "العرض",
    print: true,
    render: (r) => formatCell(r.width),
    text: (r) => formatCell(r.width),
  },
  {
    key: "thickness",
    label: "السماكة",
    print: true,
    render: (r) => formatCell(r.thickness),
    text: (r) => formatCell(r.thickness),
  },
  {
    key: "printing_cylinder",
    label: "السلندر",
    print: true,
    render: (r) => formatCell(r.printing_cylinder),
    text: (r) => formatCell(r.printing_cylinder),
  },
  {
    key: "length_cm",
    label: "الطول (سم)",
    print: false,
    render: (r) => formatCell(r.length_cm),
    text: (r) => formatCell(r.length_cm),
  },
  {
    key: "cutting_length_cm",
    label: "طول القطع (سم)",
    print: true,
    render: (r) => formatCell(r.cutting_length_cm),
    text: (r) => formatCell(r.cutting_length_cm),
  },
  {
    key: "raw_material",
    label: "المادة الخام",
    print: true,
    render: (r) => formatCell(r.raw_material),
    text: (r) => formatCell(r.raw_material),
  },
  {
    key: "master_batch",
    label: "ماستر باتش",
    print: true,
    render: (r) => formatCell(r.master_batch_name),
    text: (r) => formatCell(r.master_batch_name),
  },
  {
    key: "printed",
    label: "مطبوع",
    print: false,
    render: (r) => formatCell(r.printed),
    text: (r) => formatCell(r.printed),
  },
  {
    key: "cutting_unit",
    label: "وحدة القطع",
    print: false,
    render: (r) => formatCell(r.cutting_unit),
    text: (r) => formatCell(r.cutting_unit),
  },
  {
    key: "unit_weight_kg",
    label: "وزن الوحدة (كغ)",
    print: false,
    render: (r) => formatCell(r.unit_weight_kg),
    text: (r) => formatCell(r.unit_weight_kg),
  },
  {
    key: "packing",
    label: "التعبئة",
    print: false,
    render: (r) => formatCell(r.packing),
    text: (r) => formatCell(r.packing),
  },
  {
    key: "punching",
    label: "التخريم",
    print: false,
    render: (r) => formatCell(r.punching),
    text: (r) => formatCell(r.punching),
  },
  {
    key: "unit_qty",
    label: "كمية الوحدة",
    print: false,
    render: (r) => formatCell(r.unit_qty),
    text: (r) => formatCell(r.unit_qty),
  },
  {
    key: "package_kg",
    label: "وزن العبوة (كغ)",
    print: false,
    render: (r) => formatCell(r.package_kg),
    text: (r) => formatCell(r.package_kg),
  },
  {
    key: "notes",
    label: "ملاحظات",
    print: true,
    render: (r) => formatCell(r.notes),
    text: (r) => formatCell(r.notes),
  },
];

function LegacyClicheModal({
  row,
  isAr,
  onClose,
}: {
  row: LegacyProductRow;
  isAr: boolean;
  onClose: () => void;
}) {
  useDialogReturnFocus();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [cliches, setCliches] = useState<{ front: string | null; back: string | null }>({
    front: null,
    back: null,
  });

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    api(`/legacy/customer-products/${encodeURIComponent(String(row.id))}/cliches`)
      .then((res) => {
        if (!active) return;
        setCliches({ front: res?.front ?? null, back: res?.back ?? null });
      })
      .catch((err) => {
        if (!active) return;
        setError((err as Error).message || translate("تعذر تحميل صور الكليشة."));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [row.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const toDataSrc = (raw: string | null) => {
    if (!raw) return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    return trimmed.startsWith("data:") ? trimmed : `data:image/png;base64,${trimmed}`;
  };

  const downloadCliche = (src: string, side: "front" | "back") => {
    const match = src.match(/^data:(image\/[a-zA-Z0-9.+-]+);/);
    const mime = match?.[1] ?? "image/png";
    const ext = mime.split("/")[1]?.split("+")[0] ?? "png";
    const link = document.createElement("a");
    link.href = src;
    link.download = `legacy-${row.id}-${side}.${ext}`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const frontSrc = toDataSrc(cliches.front);
  const backSrc = toDataSrc(cliches.back);
  const itemLabel = cleanStr(row.item_full_name || row.item_name);

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      data-testid="legacy-cliche-dialog"
    >
      <div
        className="modal lcp-cliche-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="lcp-cliche-title"
        dir={isAr ? "rtl" : "ltr"}
      >
        <header>
          <div>
            <div className="eyebrow">{translate("القاعدة القديمة")}</div>
            <h3 id="lcp-cliche-title">
              {translate("صور الكليشة")}{" "}
              <small className="lcp-cliche-sub">
                #{row.id}
                {itemLabel ? ` · ${itemLabel}` : ""}
              </small>
            </h3>
          </div>
          <button
            type="button"
            className="btn btn-plain"
            aria-label={translate("إغلاق")}
            title={translate("إغلاق")}
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </header>

        <div className="lcp-cliche-body">
          {loading ? (
            <div className="lcp-cliche-loading">{translate("جارٍ تحميل صور الكليشة...")}</div>
          ) : error ? (
            <div className="error" role="alert">{error}</div>
          ) : (
            <div className="lcp-cliche-grid">
              {(
                [
                  { side: "front" as const, label: translate("الوجه الأمامي"), src: frontSrc },
                  { side: "back" as const, label: translate("الوجه الخلفي"), src: backSrc },
                ]
              ).map(({ side, label, src }) => (
                <div className="lcp-cliche-card" key={side}>
                  <div className="lcp-cliche-label">{label}</div>
                  {src ? (
                    <>
                      <div className="lcp-cliche-preview">
                        <img src={src} alt={label} />
                      </div>
                      <button
                        type="button"
                        className="btn btn-muted"
                        onClick={() => downloadCliche(src, side)}
                        data-testid={`legacy-cliche-download-${side}`}
                      >
                        <Download size={15} /> {translate("تنزيل")}
                      </button>
                    </>
                  ) : (
                    <div className="lcp-cliche-empty">{translate("لا توجد صورة")}</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export interface LegacyCustomerProductsTabProps {
  refreshToken?: number;
  onMapProduct?: (row: LegacyProductRow) => void;
}

export default function LegacyCustomerProductsTab({
  refreshToken = 0,
  onMapProduct,
}: LegacyCustomerProductsTabProps) {
  const isAr = !i18n.language || i18n.language.startsWith("ar");
  const [search, setSearch] = useState("");
  const [rawMaterial, setRawMaterial] = useState("all");
  const [printed, setPrinted] = useState("all");
  const [page, setPage] = useState(0);
  const [localRefresh, setLocalRefresh] = useState(0);
  const [rows, setRows] = useState<LegacyProductRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [fetching, setFetching] = useState(false);
  const [notConfigured, setNotConfigured] = useState(false);
  const [error, setError] = useState("");
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [clicheRow, setClicheRow] = useState<LegacyProductRow | null>(null);

  const debouncedSearch = useDebounced(search, 350);
  const requestGate = useRef(createLatestRequestGate());

  useEffect(() => {
    setPage(0);
    setSelectedIds([]);
  }, [debouncedSearch, rawMaterial, printed]);

  const offset = page * PAGE_SIZE;

  const load = useCallback(() => {
    const request = requestGate.current.begin();
    setFetching(true);
    setError("");
    setNotConfigured(false);

    const params = new URLSearchParams({
      limit: String(PAGE_SIZE),
      offset: String(offset),
    });
    if (debouncedSearch.trim()) params.set("q", debouncedSearch.trim());
    if (rawMaterial !== "all") params.set("raw_material", rawMaterial);
    if (printed !== "all") params.set("printed", printed);

    api(`/legacy/customer-products?${params.toString()}`)
      .then((res: LegacyResponse) => {
        if (!requestGate.current.isCurrent(request)) return;
        setRows(Array.isArray(res?.rows) ? res.rows : []);
        setTotal(typeof res?.total === "number" ? res.total : 0);
        setSelectedIds([]);
      })
      .catch((err: Error & { status?: number; code?: string }) => {
        if (!requestGate.current.isCurrent(request)) return;
        if (err.status === 503 && err.code === "legacy_not_configured") {
          setNotConfigured(true);
        } else {
          setError(err.message || translate("تعذر تحميل بيانات القاعدة القديمة."));
        }
      })
      .finally(() => {
        if (!requestGate.current.isCurrent(request)) return;
        setLoading(false);
        setFetching(false);
      });
  }, [debouncedSearch, rawMaterial, printed, offset]);

  useEffect(() => {
    const gate = requestGate.current;
    load();
    return () => gate.invalidate();
  }, [load, refreshToken, localRefresh]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const visibleSelectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const allSelected = rows.length > 0 && rows.every((r) => visibleSelectedSet.has(r.id));

  const toggleAll = () => {
    if (allSelected) setSelectedIds([]);
    else setSelectedIds(rows.map((r) => r.id));
  };

  const toggleRow = (id: number) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const printTable = async () => {
    const targetRows = selectedIds.length > 0 ? rows.filter((r) => visibleSelectedSet.has(r.id)) : rows;
    if (!targetRows.length) return;
    const branding = await fetchBrandingSnapshot().catch(() => null);
    const companyTitle = branding
      ? isAr
        ? branding.companyNameAr || branding.companyNameEn
        : branding.companyNameEn || branding.companyNameAr
      : "MPBF";
    const logoHtml = branding?.logoSrc
      ? `<img src="${escapeHtml(branding.logoSrc)}" alt="${escapeHtml(companyTitle)}" style="height:44px;width:auto;object-fit:contain;" />`
      : "";
    const printCols = COLUMNS.filter((c) => c.print);
    const headHtml = printCols.map((c) => `<th>${escapeHtml(translate(c.label))}</th>`).join("");
    const bodyHtml = targetRows
      .map(
        (r, idx) =>
          `<tr><td>${idx + 1}</td>${printCols
            .map((c) => `<td>${escapeHtml(c.text(r, isAr))}</td>`)
            .join("")}</tr>`,
      )
      .join("");

    const win = window.open("", "_blank", "noopener,noreferrer,width=1100,height=780");
    if (!win) return;
    win.document.open();
    win.document.write(`<!DOCTYPE html>
<html lang="${isAr ? "ar" : "en"}" dir="${isAr ? "rtl" : "ltr"}">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(translate("القاعدة القديمة"))}</title>
<style>
  @page { size: A4 landscape; margin: 10mm; }
  body { font-family: "IBM Plex Sans Arabic", Tahoma, Arial, sans-serif; color: #162426; margin: 0; font-size: 11px; }
  .print-head { display: flex; align-items: center; justify-content: space-between; border-bottom: 2px solid #0e5a5c; padding-bottom: 8px; margin-bottom: 10px; }
  .print-brand { display: flex; align-items: center; gap: 10px; }
  .print-brand h1 { margin: 0; font-size: 15px; color: #0e5a5c; }
  .print-meta { font-size: 10px; color: #4f6467; text-align: end; }
  table { width: 100%; border-collapse: collapse; table-layout: auto; }
  th, td { border: 1px solid #cbd7d8; padding: 4px 6px; text-align: center; vertical-align: middle; }
  th { background: #eef5f4; font-weight: 700; font-size: 10px; }
  tr:nth-child(even) td { background: #f9fbfb; }
</style>
</head>
<body>
  <div class="print-head">
    <div class="print-brand">${logoHtml}<div><h1>${escapeHtml(companyTitle)}</h1><div>${escapeHtml(translate("القاعدة القديمة"))}</div></div></div>
    <div class="print-meta">${escapeHtml(translate("عدد السجلات"))}: ${targetRows.length}</div>
  </div>
  <table>
    <thead><tr><th>#</th>${headHtml}</tr></thead>
    <tbody>${bodyHtml}</tbody>
  </table>
</body>
</html>`);
    win.document.close();
    win.focus();
    win.print();
  };

  return (
    <section className="panel lcp-panel" dir={isAr ? "rtl" : "ltr"} data-testid="legacy-database-panel">
      <div className="lcp-toolbar">
        <div className="lcp-title-wrap">
          <div className="lcp-title-row">
            <Database size={18} aria-hidden="true" />
            <h3>{translate("القاعدة القديمة")}</h3>
            <span className="lcp-badge" data-testid="legacy-total-badge">
              {translate("الإجمالي")}: {formatWholeNumber(total)}
            </span>
            {selectedIds.length > 0 && (
              <span className="lcp-badge lcp-badge-accent">
                {translate("المحدد")}: {formatWholeNumber(selectedIds.length)}
              </span>
            )}
          </div>
          <p className="lcp-helper">{translate("عرض مرجعي للقراءة فقط مع إمكانية معاينة الكليشة وربط السجل بمنتج عميل جديد.")}</p>
        </div>

        <div className="lcp-controls">
          <div className="lcp-search">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={translate("ابحث بالعميل، الدرج، الصنف، المقاس، الملاحظات...")}
              aria-label={translate("بحث في القاعدة القديمة")}
              data-testid="legacy-search-input"
            />
          </div>

          <select
            className="lcp-select"
            value={rawMaterial}
            onChange={(e) => setRawMaterial(e.target.value)}
            aria-label={translate("تصفية حسب المادة الخام")}
            data-testid="legacy-material-filter"
          >
            <option value="all">{translate("كل المواد الخام")}</option>
            <option value="HDPE">HDPE</option>
            <option value="LDPE">LDPE</option>
            <option value="REGRIND">Regrind</option>
          </select>

          <select
            className="lcp-select"
            value={printed}
            onChange={(e) => setPrinted(e.target.value)}
            aria-label={translate("تصفية حسب الطباعة")}
            data-testid="legacy-printed-filter"
          >
            <option value="all">{translate("الكل (الطباعة)")}</option>
            <option value="yes">{translate("مطبوع")}</option>
            <option value="no">{translate("بدون طباعة")}</option>
          </select>

          <div className="lcp-icon-group">
            <button
              type="button"
              className="btn btn-plain lcp-icon-btn"
              onClick={() => setLocalRefresh((v) => v + 1)}
              disabled={fetching}
              title={translate("تحديث البيانات")}
              aria-label={translate("تحديث البيانات")}
            >
              <RefreshCw size={16} className={fetching ? "lcp-spin" : ""} />
            </button>
            <button
              type="button"
              className="btn btn-plain lcp-icon-btn"
              onClick={() => void printTable()}
              disabled={rows.length === 0}
              title={
                selectedIds.length > 0
                  ? translate("طباعة الصفوف المحددة (A4)")
                  : translate("طباعة الجدول الحالي (A4)")
              }
              aria-label={translate("طباعة الجدول (A4)")}
              data-testid="legacy-print-btn"
            >
              <Printer size={16} />
            </button>
          </div>
        </div>
      </div>

      {notConfigured ? (
        <div className="lcp-state" data-testid="legacy-not-configured">
          <strong>{translate("قاعدة البيانات القديمة غير مهيأة")}</strong>
          <p>{translate("يرجى إضافة السر LEGACY_DATABASE_URL لتفعيل هذا التبويب.")}</p>
        </div>
      ) : error ? (
        <div className="error" role="alert" data-testid="legacy-error">
          {error}
        </div>
      ) : (
        <>
          <div className="lcp-table-wrap">
            <table className="lcp-table">
              <thead>
                <tr>
                  <th className="lcp-check-col">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={toggleAll}
                      aria-label={translate("تحديد كل الصفوف")}
                    />
                  </th>
                  <th className="lcp-actions-col">{translate("إجراءات")}</th>
                  {COLUMNS.map((c) => (
                    <th key={c.key}>{translate(c.label)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={COLUMNS.length + 2} className="lcp-empty">
                      {translate("جارٍ تحميل السجلات...")}
                    </td>
                  </tr>
                ) : rows.length === 0 ? (
                  <tr>
                    <td colSpan={COLUMNS.length + 2} className="lcp-empty" data-testid="legacy-empty">
                      {translate("لا توجد نتائج")}
                    </td>
                  </tr>
                ) : (
                  rows.map((row) => {
                    const checked = visibleSelectedSet.has(row.id);
                    return (
                      <tr
                        key={row.id}
                        className={checked ? "lcp-row-selected" : ""}
                        data-testid={`legacy-row-${row.id}`}
                      >
                        <td className="lcp-check-col">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleRow(row.id)}
                            aria-label={`${translate("تحديد السجل")} #${row.id}`}
                          />
                        </td>
                        <td className="lcp-actions-col">
                          <div className="lcp-row-actions">
                            <button
                              type="button"
                              className="btn btn-plain lcp-row-btn"
                              onClick={() => setClicheRow(row)}
                              title={translate("عرض الكليشة")}
                              aria-label={translate("عرض الكليشة")}
                              data-testid={`legacy-view-cliche-${row.id}`}
                            >
                              <Eye size={15} />
                            </button>
                            {onMapProduct && (
                              <button
                                type="button"
                                className="btn btn-plain lcp-row-btn lcp-map-btn"
                                onClick={() => onMapProduct(row)}
                                title={translate("ربط بمنتج عميل جديد")}
                                aria-label={translate("ربط بمنتج عميل جديد")}
                                data-testid={`legacy-map-product-${row.id}`}
                              >
                                <ArrowLeftRight size={15} />
                              </button>
                            )}
                          </div>
                        </td>
                        {COLUMNS.map((c) => (
                          <td key={c.key}>{c.render(row, isAr)}</td>
                        ))}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <div className="lcp-footer">
            <span className="lcp-range">
              {translate("عرض")}{" "}
              {rows.length === 0 ? 0 : formatWholeNumber(offset + 1)}–
              {formatWholeNumber(offset + rows.length)} {translate("من")}{" "}
              {formatWholeNumber(total)}
              {fetching && !loading ? ` · ${translate("تحديث...")}` : ""}
            </span>

            <nav className="lcp-pagination" aria-label={translate("صفحات القاعدة القديمة")}>
              <button
                type="button"
                className="btn btn-muted"
                disabled={page === 0 || fetching}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                data-testid="legacy-prev-page"
              >
                {isAr ? <ChevronRight size={15} /> : <ChevronLeft size={15} />}
                {translate("السابق")}
              </button>
              <span className="lcp-page-indicator">
                {translate("صفحة")} {formatWholeNumber(page + 1)} / {formatWholeNumber(totalPages)}
              </span>
              <button
                type="button"
                className="btn btn-muted"
                disabled={page + 1 >= totalPages || fetching}
                onClick={() => setPage((p) => p + 1)}
                data-testid="legacy-next-page"
              >
                {translate("التالي")}
                {isAr ? <ChevronLeft size={15} /> : <ChevronRight size={15} />}
              </button>
            </nav>
          </div>
        </>
      )}

      {clicheRow && (
        <LegacyClicheModal row={clicheRow} isAr={isAr} onClose={() => setClicheRow(null)} />
      )}
    </section>
  );
}
