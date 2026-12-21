import i18n from "../../i18n";

export const tx = (ar: string, en: string) => (i18n.language === "en" ? en : ar);

export type BagType = "hanger" | "banana" | "trash" | "table-cover" | "roll-tube" | "roll-sheet";

export const MATERIAL_DENSITIES = [
  { id: "hdpe", labelAr: "HDPE — عالي الكثافة (0.955)", labelEn: "HDPE (0.955)", density: 0.955 },
  { id: "ldpe", labelAr: "LDPE — منخفض الكثافة (0.920)", labelEn: "LDPE (0.920)", density: 0.92 },
  { id: "lldpe", labelAr: "LLDPE — خطي منخفض (0.925)", labelEn: "LLDPE (0.925)", density: 0.925 },
  { id: "pp", labelAr: "PP — بولي بروبيلين (0.905)", labelEn: "PP (0.905)", density: 0.905 },
  { id: "trash_caco3", labelAr: "نفايات / كربونات كالسيوم (1.150)", labelEn: "Trash / CaCO3 (1.150)", density: 1.15 },
  { id: "bio", labelAr: "قابل للتحلل (1.250)", labelEn: "Biodegradable (1.250)", density: 1.25 },
] as const;

export const BAG_TYPE_OPTIONS: { value: BagType; labelAr: string; labelEn: string }[] = [
  { value: "hanger", labelAr: "كيس علاقي (T-Shirt)", labelEn: "Hanger / T-Shirt Bag" },
  { value: "banana", labelAr: "كيس بنانة (مقبض مقصوص)", labelEn: "Banana / Die-Cut Bag" },
  { value: "trash", labelAr: "كيس نفايات / مسطح", labelEn: "Trash / Flat Bag" },
  { value: "table-cover", labelAr: "مفرش سفرة (طبقة واحدة)", labelEn: "Table Cover (1 layer)" },
  { value: "roll-tube", labelAr: "رول أنبوب (طبقتان)", labelEn: "Roll Tube (2 layers)" },
  { value: "roll-sheet", labelAr: "رول شريحة (طبقة واحدة)", labelEn: "Roll Sheet (1 layer)" },
];

export function bagTypeLabel(t: string): string {
  const norm = migrateLegacyBagType(t);
  const found = BAG_TYPE_OPTIONS.find((o) => o.value === norm);
  return found ? tx(found.labelAr, found.labelEn) : t;
}

export function migrateLegacyBagType(t: unknown): BagType {
  const s = String(t || "").toLowerCase();
  if (s === "hanger" || s === "banana" || s === "trash" || s === "table-cover" || s === "roll-tube" || s === "roll-sheet") {
    return s;
  }
  if (s === "no-handle" || s === "flat" || s === "side-gusset") return "trash";
  return "hanger";
}

export function isRollType(t: BagType): boolean {
  return t === "roll-tube" || t === "roll-sheet";
}

export function bagTypeUsesGusset(t: BagType): boolean {
  return t === "hanger" || t === "banana" || t === "trash";
}

export function getHangerHeightCm(widthCm: number, lengthCm: number): number {
  const widthRatio = widthCm > 0 ? Math.min(1, widthCm / 70) : 0.5;
  const lengthRatio = lengthCm > 0 ? Math.min(1, lengthCm / 100) : 0.5;
  const sizeRatio = widthRatio * 0.6 + lengthRatio * 0.4;
  return Math.round(12 + sizeRatio * (25 - 12));
}

export type BagWeightCalculation = {
  layers: number;
  hangerHeightCm: number;
  effectiveLengthCm: number;
  effectiveWidthCm: number;
  exclusionAreaCm2: number;
  netAreaCm2: number;
  areaM2: number;
  gramsPerUnit: number; // g/bag OR g/m for rolls
  unitsPerKg: number;   // bags/kg OR m/kg for rolls
  isRoll: boolean;
  sharedGramsForCost: number; // 0 for rolls per V1 rule
};

export function computeBagWeight(params: {
  bagType: BagType;
  widthCm: number;
  lengthCm: number;
  sideGussetCm: number;
  thicknessMicron: number;
  density: number;
}): BagWeightCalculation {
  const { bagType, widthCm, thicknessMicron, density } = params;
  const roll = isRollType(bagType);
  const layers = bagType === "table-cover" || bagType === "roll-sheet" ? 1 : 2;
  const gusset = bagTypeUsesGusset(bagType) ? Math.max(0, params.sideGussetCm) : 0;
  const effectiveWidthCm = Math.max(0, widthCm) + gusset;
  const baseLength = roll ? 100 : Math.max(0, params.lengthCm);
  const hangerHeightCm = bagType === "hanger" ? getHangerHeightCm(widthCm, baseLength) : 0;
  const effectiveLengthCm = bagType === "hanger" ? baseLength + hangerHeightCm : baseLength;

  let exclusionAreaCm2 = 0;
  if (bagType === "hanger") {
    exclusionAreaCm2 = 0.3 * Math.max(0, widthCm) * (0.7 * hangerHeightCm);
  } else if (bagType === "banana") {
    exclusionAreaCm2 = 18; // 9cm x 2cm handle cutout
  }

  const singleFaceCm2 = Math.max(0, effectiveWidthCm * effectiveLengthCm - exclusionAreaCm2);
  const netAreaCm2 = singleFaceCm2 * layers;
  const areaM2 = netAreaCm2 / 10000;
  const thicknessCm = Math.max(0, thicknessMicron) / 10000;
  const gramsPerUnit = netAreaCm2 * thicknessCm * Math.max(0, density);
  const unitsPerKg = gramsPerUnit > 0 ? 1000 / gramsPerUnit : 0;

  return {
    layers,
    hangerHeightCm,
    effectiveLengthCm,
    effectiveWidthCm,
    exclusionAreaCm2,
    netAreaCm2,
    areaM2,
    gramsPerUnit,
    unitsPerKg,
    isRoll: roll,
    sharedGramsForCost: roll ? 0 : gramsPerUnit,
  };
}

export type SharedBagContext = {
  gramsPerBag: number; // 0 when roll (signals manual entry)
  areaM2: number;
  widthCm: number;
  lengthCm: number;
  thicknessMicron: number;
  bagType: BagType;
};

// Color conversions
export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace(/^#/, "").trim();
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean.padEnd(6, "0").slice(0, 6);
  const n = parseInt(full, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

export function rgbToHex(r: number, g: number, b: number): string {
  const cl = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return `#${cl(r)}${cl(g)}${cl(b)}`.toUpperCase();
}

export function rgbToCmyk(r: number, g: number, b: number): { c: number; m: number; y: number; k: number } {
  const rf = r / 255, gf = g / 255, bf = b / 255;
  const k = 1 - Math.max(rf, gf, bf);
  if (k >= 1) return { c: 0, m: 0, y: 0, k: 100 };
  return {
    c: Math.round(((1 - rf - k) / (1 - k)) * 100),
    m: Math.round(((1 - gf - k) / (1 - k)) * 100),
    y: Math.round(((1 - bf - k) / (1 - k)) * 100),
    k: Math.round(k * 100),
  };
}

export function cmykToRgb(c: number, m: number, y: number, k: number): { r: number; g: number; b: number } {
  const cf = c / 100, mf = m / 100, yf = y / 100, kf = k / 100;
  return {
    r: Math.round(255 * (1 - cf) * (1 - kf)),
    g: Math.round(255 * (1 - mf) * (1 - kf)),
    b: Math.round(255 * (1 - yf) * (1 - kf)),
  };
}

export function computeEan13CheckDigit(digits12: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += Number(digits12[i]) * (i % 2 === 0 ? 1 : 3);
  }
  return String((10 - (sum % 10)) % 10);
}

export function fmtNum(n: number, decimals = 2): string {
  if (!Number.isFinite(n)) return "—";
  return new Intl.NumberFormat(i18n.language === "en" ? "en-GB" : "ar-SA-u-nu-latn", {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  }).format(n);
}
