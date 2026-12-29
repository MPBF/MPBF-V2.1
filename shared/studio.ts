import { z } from "zod";

/** Modern Studio domain rules, shared by browser and server so both reach the same verdict. */
export const BAG_TYPES = ["trash", "flat", "tshirt", "diecut"] as const;
export type BagType = typeof BAG_TYPES[number];
export const RESINS = ["HDPE", "LDPE", "R_HDPE", "R_LDPE"] as const;
export type Resin = typeof RESINS[number];
export const FEATURES = ["print", "contents", "export", "quote"] as const;
export type Feature = typeof FEATURES[number];

export const BAG_LABELS: Record<BagType, [string, string]> = {
  trash: ["كيس نفايات", "Trash bag"], flat: ["كيس مسطح شفاف", "Flat clear bag"],
  tshirt: ["كيس علاقي", "T-shirt bag"], diecut: ["كيس بنانة", "Die-cut bag"],
};
export const RESIN_LABELS: Record<Resin, [string, string]> = {
  HDPE: ["HDPE", "HDPE"], LDPE: ["LDPE", "LDPE"],
  R_HDPE: ["HDPE معاد تدويره", "Recycled HDPE"], R_LDPE: ["LDPE معاد تدويره", "Recycled LDPE"],
};
export const isHd = (resin: Resin) => resin === "HDPE" || resin === "R_HDPE";

const cm = z.number().finite().min(0).max(500);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const raster = z.string().max(4_500_000).regex(/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/);

const printBase = {
  id: z.string().max(40), x: z.number().finite().min(-10000).max(10000), y: z.number().finite().min(-10000).max(10000),
  width: z.number().finite().positive().max(10000), height: z.number().finite().positive().max(10000),
  angle: z.number().finite().min(-360).max(360),
};
/** Print items are stored in millimetres from the face's top-left corner; x/y is the item centre. */
export const printItemSchema = z.discriminatedUnion("kind", [
  z.object({ ...printBase, kind: z.literal("image"), src: raster, original: raster.optional() }).strict(),
  z.object({ ...printBase, kind: z.literal("text"), text: z.string().min(1).max(500), color, font: z.string().max(60), bold: z.boolean() }).strict(),
]);
export type PrintItem = z.infer<typeof printItemSchema>;

export const contentSchema = z.object({
  kind: z.enum(["none", "box", "sandwich", "cylinder", "drink", "trash"]),
  width: cm, depth: cm, height: cm, count: z.number().int().min(1).max(40), color, lying: z.boolean(),
}).strict();
export type Contents = z.infer<typeof contentSchema>;

export const designSchema = z.object({
  type: z.enum(BAG_TYPES), resin: z.enum(RESINS),
  width: cm, length: cm, gussetLeft: cm, gussetRight: cm,
  /** Microns of one film layer. */
  thickness: z.number().finite().min(0).max(1000),
  color, opacity: z.number().min(0.2).max(3), gloss: z.number().min(0).max(1), speckles: z.boolean(),
  /** Handle opening (T-shirt) or grip hole (die-cut). */
  cutWidth: cm, cutDepth: cm, cutTop: cm,
  whiteBase: z.boolean(),
  front: z.array(printItemSchema).max(30), back: z.array(printItemSchema).max(30),
  contents: contentSchema,
  quantity: z.number().int().min(0).max(1_000_000_000),
}).strict();
export type Design = z.infer<typeof designSchema>;

/** The die-cut grip hole has one size. */
export const DIECUT_HOLE = { cutWidth: 9, cutDepth: 2 };
/** The T-shirt mouth grows with the bag and stays a U: deeper than half its width, at most 45% of the length. */
export function tshirtCut(width: number, length: number) {
  const half = (v: number) => Math.max(3, Math.floor(v * 2) / 2);
  const cutWidth = half(Math.min(width * 0.45, (length * 0.45) / 1.3));
  return { cutWidth, cutDepth: half(Math.min(length * 0.45, Math.max(length * 0.3, cutWidth * 1.3))) };
}
/** The opening is never chosen by hand; it follows the bag type and size. */
export const withCut = (d: Design): Design => d.type === "tshirt" ? { ...d, ...tshirtCut(d.width, d.length) }
  : d.type === "diecut" ? { ...d, ...DIECUT_HOLE } : d;

export const defaultDesign = (): Design => ({
  type: "tshirt", resin: "HDPE", width: 30, length: 55, gussetLeft: 9, gussetRight: 9, thickness: 20,
  color: "#f4f4f0", opacity: 1, gloss: 0.5, speckles: false, ...tshirtCut(30, 55), cutTop: 4, whiteBase: false,
  front: [], back: [], quantity: 1000,
  contents: { kind: "none", width: 16, depth: 10, height: 8, count: 1, color: "#c99b62", lying: false },
});

/** Sensible starting shape when the product type changes; dimensions stay editable. */
export function presetFor(type: BagType): Partial<Design> {
  if (type === "tshirt") return { type, width: 30, length: 55, gussetLeft: 9, gussetRight: 9, ...tshirtCut(30, 55), color: "#f4f4f0" };
  if (type === "diecut") return { type, width: 35, length: 45, gussetLeft: 4, gussetRight: 4, ...DIECUT_HOLE, cutTop: 4, color: "#f4f4f0" };
  if (type === "trash") return { type, width: 60, length: 90, gussetLeft: 10, gussetRight: 10, color: "#23262b" };
  return { type, width: 30, length: 45, gussetLeft: 0, gussetRight: 0, color: "#f4f4f0" };
}

const limit = z.number().finite().min(0).max(5000).nullable();
export const LIMIT_KEYS = ["width", "length", "thickness", "gusset", "handle"] as const;
export type LimitKey = typeof LIMIT_KEYS[number];
const range = z.object({ min: limit, max: limit }).strict()
  .refine(r => r.min === null || r.max === null || r.min <= r.max, "min-over-max");
export const ruleSchema = z.object({
  type: z.enum(BAG_TYPES), resin: z.enum(RESINS), enabled: z.boolean(),
  width: range, length: range, thickness: range, gusset: range, handle: range,
}).strict();
export type Rule = z.infer<typeof ruleSchema>;

const factor = z.object({
  density: z.number().min(0.8).max(1.5), roughness: z.number().min(0).max(1),
  /** Light absorption per micron: transmission = exp(-k * thickness). */
  k: z.number().min(0).max(0.5), pigmentK: z.number().min(0).max(1),
}).strict();
export const configSchema = z.object({
  rules: z.array(ruleSchema).max(BAG_TYPES.length * RESINS.length)
    .refine(list => new Set(list.map(r => `${r.type}|${r.resin}`)).size === list.length, "duplicate-rule"),
  materials: z.object({ HDPE: factor, LDPE: factor, R_HDPE: factor, R_LDPE: factor }).strict(),
  wastePercent: z.number().min(0).max(50),
  customColors: z.boolean(),
  /** Features switched off per role id. */
  disabled: z.record(z.string().regex(/^\d+$/), z.array(z.enum(FEATURES)).max(FEATURES.length)),
}).strict();
export type StudioConfig = z.infer<typeof configSchema>;

/** Display starting values only, not laboratory measurements. Limits are deliberately unset. */
export function defaultConfig(): StudioConfig {
  const hd = { density: 0.95, roughness: 0.45, k: 0.022, pigmentK: 0.16 };
  const ld = { density: 0.92, roughness: 0.25, k: 0.01, pigmentK: 0.14 };
  return { rules: [], materials: { HDPE: hd, LDPE: ld, R_HDPE: hd, R_LDPE: ld }, wastePercent: 0, customColors: true, disabled: {} };
}

export type Problem = [ar: string, en: string];
export const hasHandleCut = (type: BagType) => type === "tshirt" || type === "diecut";

/** Geometry that cannot exist, whatever the machines allow. */
export function geometryProblems(d: Design): Problem[] {
  const out: Problem[] = [];
  const add = (bad: boolean, ar: string, en: string) => { if (bad) out.push([ar, en]); };
  add(d.width < 5 || d.length < 5, "العرض والطول يجب ألا يقلا عن 5 سم", "Width and length must be at least 5 cm");
  add(d.thickness <= 0, "أدخل السماكة", "Enter the thickness");
  add(d.gussetLeft > d.width / 2 || d.gussetRight > d.width / 2, "ثنية الجانب تتجاوز نصف العرض فتتقاطع الثنيتان", "A side gusset exceeds half the width");
  if (d.type === "tshirt") {
    const handle = (d.width - d.cutWidth) / 2;
    add(d.cutWidth < 3 || d.cutDepth < 3, "فتحة العلاقي صغيرة جداً", "The handle opening is too small");
    add(handle < 2.5, "عرض المقبض أقل من 2.5 سم", "Each handle must be at least 2.5 cm wide");
    add(d.cutDepth > d.length * 0.45, "عمق القص يتجاوز 45% من الطول", "Cut depth exceeds 45% of the length");
  }
  if (d.type === "diecut") {
    add(d.cutWidth < 5 || d.cutDepth < 2, "فتحة اليد صغيرة جداً", "The grip hole is too small");
    add(d.cutWidth > d.width - 6, "فتحة اليد أقرب من 3 سم للحواف", "The grip hole is within 3 cm of the sides");
    add(d.cutTop < 2, "المسافة فوق الفتحة أقل من 2 سم", "Less than 2 cm above the hole");
    add(d.cutTop + d.cutDepth > d.length / 2, "الفتحة تتجاوز منتصف الكيس", "The hole reaches past the middle of the bag");
  }
  return out;
}

export type Range = { min: number; max: number };
const halfStep = (v: number) => Math.floor(v * 2) / 2;
/** Factory limits narrow a range but never widen it past what the geometry allows. */
const narrow = (geometry: Range, factory: Range): Range => {
  const min = Math.max(geometry.min, factory.min), max = Math.min(geometry.max, factory.max);
  return min <= max ? { min, max } : geometry;
};

/**
 * Slider ends for the measures that depend on each other, kept inside geometryProblems() so a slider can never
 * reach a shape that cannot exist. With a config, an enabled rule for this type and material narrows them further.
 */
export function shapeRanges(d: Design, config?: StudioConfig) {
  const rule = config?.rules.find(r => r.type === d.type && r.resin === d.resin && r.enabled);
  const factory = (key: LimitKey): Range => ({ min: rule?.[key].min ?? -Infinity, max: rule?.[key].max ?? Infinity });
  const gusset = narrow({ min: 0, max: Math.min(40, halfStep(d.width / 2)) }, factory("gusset"));
  const cutTop = { min: 2, max: Math.max(2, halfStep(d.length / 2 - d.cutDepth)) };
  return { gusset, cutTop };
}

/** A measure's factory range when its rule is enabled, otherwise the given defaults. */
export function ruleRange(d: Design, config: StudioConfig, key: "width" | "length" | "thickness", min: number, max: number): Range {
  const rule = config.rules.find(r => r.type === d.type && r.resin === d.resin && r.enabled);
  // A narrower die-cut bag cannot keep 3 cm beside its grip hole.
  const floor = key === "width" && d.type === "diecut" ? DIECUT_HOLE.cutWidth + 6 : 0;
  return { min: Math.max(floor, rule?.[key].min ?? min), max: rule?.[key].max ?? max };
}

export const limitValues = (d: Design): Record<LimitKey, number[]> => ({
  width: [d.width], length: [d.length], thickness: [d.thickness],
  gusset: [d.gussetLeft, d.gussetRight],
  handle: hasHandleCut(d.type) ? [d.type === "tshirt" ? (d.width - d.cutWidth) / 2 : d.cutWidth] : [],
});
const LIMIT_LABELS: Record<LimitKey, [string, string]> = {
  width: ["العرض", "Width"], length: ["الطول", "Length"], thickness: ["السماكة", "Thickness"],
  gusset: ["الثنية", "Gusset"], handle: ["المقبض", "Handle"],
};

/** Factory limits from the admin settings. Anything unset blocks approval and quoting. */
export function limitProblems(d: Design, config: StudioConfig): Problem[] {
  const rule = config.rules.find(r => r.type === d.type && r.resin === d.resin);
  if (!rule) return [["حدود التصنيع لهذا النوع والخامة غير مهيأة", "Manufacturing limits are not configured for this type and material"]];
  if (!rule.enabled) return [["هذا النوع مع هذه الخامة غير مفعّل للتصنيع", "This type and material is not enabled"]];
  const out: Problem[] = [];
  for (const key of LIMIT_KEYS) {
    const values = limitValues(d)[key];
    if (!values.length) continue;
    const { min, max } = rule[key];
    const [ar, en] = LIMIT_LABELS[key];
    if (min === null || max === null) out.push([`حدود ${ar} غير مهيأة`, `${en} limits are not configured`]);
    else if (values.some(v => v < min || v > max)) out.push([`${ar} خارج الحدود (${min} – ${max})`, `${en} is outside ${min} – ${max}`]);
  }
  return out;
}

export function cutAreaCm2(d: Design) {
  if (d.type === "tshirt") {
    // A U-shaped mouth: straight sides ending in a half ellipse, removed from both faces.
    const half = d.cutWidth / 2, round = Math.min(half, d.cutDepth);
    return 2 * (d.cutWidth * (d.cutDepth - round) + (Math.PI * half * round) / 2);
  }
  if (d.type === "diecut") {
    const radius = Math.min(d.cutDepth, d.cutWidth) / 2;
    return 2 * ((d.cutWidth - 2 * radius) * 2 * radius + Math.PI * radius * radius);
  }
  return 0;
}

/**
 * Net film only (no ink or waste). Face width is what you see flat; each gusset is the fold depth added per side,
 * matching the width + facings convention used for customer products.
 */
export function weigh(d: Design, config: StudioConfig) {
  const gross = 2 * (d.width + d.gussetLeft + d.gussetRight) * d.length;
  const area = Math.max(0, gross - cutAreaCm2(d));
  const density = config.materials[d.resin].density;
  const grams = (area * d.thickness * density) / 10000;
  const orderKg = (d.quantity * grams) / 1000;
  return { areaCm2: area, density, grams, perKg: grams > 0 ? 1000 / grams : 0, orderKg,
    orderKgWithWaste: orderKg * (1 + config.wastePercent / 100), wastePercent: config.wastePercent };
}

/** Alpha of one film layer. */
export function filmOpacity(d: Design, config: StudioConfig) {
  const material = config.materials[d.resin];
  const r = parseInt(d.color.slice(1, 3), 16), g = parseInt(d.color.slice(3, 5), 16), b = parseInt(d.color.slice(5, 7), 16);
  const clear = Math.min(r, g, b) > 232;
  const k = (clear ? material.k : material.pigmentK) * d.opacity;
  return Math.min(0.98, Math.max(0.12, 1 - Math.exp(-k * d.thickness)));
}

export function itemSize(c: Contents) {
  // Drinks stand side by side; `width` is one cup's diameter.
  if (c.kind === "drink") return { w: c.width * c.count, d: c.width, h: c.height };
  if (c.kind === "cylinder") return c.lying ? { w: c.height, d: c.width, h: c.width } : { w: c.width, d: c.width, h: c.height };
  // Lying items swap height with depth.
  return c.lying && c.kind !== "trash" ? { w: c.width, d: c.height, h: c.depth } : { w: c.width, d: c.depth, h: c.height };
}

/** Waste is a single heap; its count only changes how many lumps are drawn. */
export const stackHeight = (c: Contents) => itemSize(c).h * (c.kind === "trash" || c.kind === "drink" ? 1 : c.count);

/** Contents rest just above the bottom seal, where the film curves under them. */
export const contentBase = (d: Design) => Math.min(d.length * 0.1, Math.max(1.5, d.length * 0.025 + itemSize(d.contents).d * 0.1));

/** Geometric room inside the bag; not a load test. */
function room(d: Design) {
  const top = d.type === "tshirt" ? d.cutDepth : d.type === "diecut" ? d.cutTop + d.cutDepth : 3;
  return {
    face: d.width - 0.6, half: d.width + d.gussetLeft + d.gussetRight - 0.5,
    depth: Math.max(d.gussetLeft + d.gussetRight, d.width / 2),
    height: Math.max(0, d.length - top - contentBase(d) - itemSize(d.contents).d / 2),
  };
}

function overflow(d: Design): Problem | null {
  const c = d.contents, size = itemSize(c), space = room(d);
  if (size.w > space.face) return ["المحتوى أعرض من وجه الكيس", "The item is wider than the bag face"];
  if (size.d > space.depth) return ["عمق المحتوى أكبر مما تفتحه الثنية", "The item is deeper than the bag can open"];
  const needed = (c.kind === "cylinder" && !c.lying) || (c.kind === "drink" && c.count === 1) ? (Math.PI * size.w) / 2 : size.w + size.d;
  if (needed > space.half) return ["محيط المحتوى أكبر من محيط الكيس والفتحة", "The item is larger than the bag opening"];
  if (stackHeight(c) > space.height) return ["ارتفاع المحتويات أكبر من المساحة المتاحة", "The contents are taller than the space available"];
  return null;
}

export const contentsFit = (d: Design) => d.contents.kind === "none" || !overflow(d);

export function fitContents(d: Design): { status: "none" | "fits" | "no" | "unknown"; reason: Problem } {
  if (d.contents.kind === "none") return { status: "none", reason: ["", ""] };
  const problem = overflow(d);
  if (problem) return { status: "no", reason: problem };
  if (d.contents.kind === "trash") return { status: "unknown", reason: ["محتويات النفايات تقريبية", "Waste contents are approximate"] };
  return { status: "fits", reason: ["المحتويات ضمن سعة الكيس هندسياً", "Contents fit the bag's space"] };
}

/** Picking a drink starts from a cup-sized shape instead of the previous box. */
export const kindChange = (kind: Contents["kind"]): Partial<Contents> =>
  kind === "drink" ? { kind, width: 8, height: 14, count: 1 } : { kind };

export type ContentField = "width" | "depth" | "height" | "count";
/** Largest value of one field that still fits with the others unchanged; drives the slider ends. */
export function maxContent(d: Design, field: ContentField) {
  const step = field === "count" ? 1 : 0.5;
  let low = 1 / step, high = (field === "count" ? 40 : 300) / step;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (contentsFit({ ...d, contents: { ...d.contents, [field]: middle * step } })) low = middle; else high = middle - 1;
  }
  return low * step;
}

/** Brings contents within the bag: fewer items first, then the same shape scaled down. */
export function containContents(d: Design): Contents {
  let c = d.contents;
  const fits = () => contentsFit({ ...d, contents: c });
  while (!fits() && c.kind !== "trash" && c.count > 1) c = { ...c, count: c.count - 1 };
  const shrink = (v: number) => Math.max(1, Math.floor(v * 0.95 * 2) / 2);
  for (let i = 0; i < 120 && !fits(); i++) c = { ...c, width: shrink(c.width), depth: shrink(c.depth), height: shrink(c.height) };
  return c;
}

/** What a customer or a quotation states about one bag (no artwork). */
export const bagSpecSchema = z.object({
  type: z.enum(BAG_TYPES), resin: z.enum(RESINS), width: cm, length: cm, gusset: cm,
  thickness: z.number().finite().min(0).max(1000), color, front: z.boolean(), back: z.boolean(),
  quantity: z.number().int().min(0).max(1_000_000_000),
}).strict();
export type BagSpec = z.infer<typeof bagSpecSchema>;
export const specOf = (d: Design): BagSpec => ({ type: d.type, resin: d.resin, width: d.width, length: d.length, gusset: d.gussetRight,
  thickness: d.thickness, color: d.color, front: d.front.length > 0, back: d.back.length > 0, quantity: d.quantity });

export const MAX_BAGS = 10;
export const PRICE_UNITS = ["kg", "thousand", "bag"] as const;
export type PriceUnit = typeof PRICE_UNITS[number];
export const PRICE_UNIT_LABELS: Record<PriceUnit, [string, string]> = {
  kg: ["لكل كجم", "per kg"], thousand: ["لكل 1000 كيس", "per 1000 bags"], bag: ["لكل كيس", "per bag"],
};
export const quoteLineSchema = bagSpecSchema.extend({
  unit: z.enum(PRICE_UNITS), price: z.number().finite().min(0).max(1_000_000), note: z.string().trim().max(300),
}).strict();
export type QuoteLine = z.infer<typeof quoteLineSchema>;
export const quotationSchema = z.object({
  customer_name: z.string().trim().min(1).max(120),
  phone: z.string().trim().max(20),
  lines: z.array(quoteLineSchema).min(1).max(MAX_BAGS),
  vat_percent: z.number().min(0).max(100),
  valid_days: z.number().int().min(1).max(365),
  notes: z.string().trim().max(1000),
}).strict();
export type Quotation = z.infer<typeof quotationSchema>;

export const specWeightGrams = (s: BagSpec, config: StudioConfig) => weigh({ ...defaultDesign(), ...withCut({ ...defaultDesign(),
  type: s.type, resin: s.resin, width: s.width, length: s.length, gussetLeft: s.gusset, gussetRight: s.gusset,
  thickness: s.thickness, quantity: s.quantity }) }, config).grams;
const money = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
/** Price per kg charges the net film weight; the other units charge the bag count. */
export const lineAmount = (l: QuoteLine, weightGrams: number) =>
  money(l.price * (l.unit === "kg" ? (l.quantity * weightGrams) / 1000 : l.unit === "thousand" ? l.quantity / 1000 : l.quantity));
export function quotationTotals(amounts: number[], vatPercent: number) {
  const subtotal = money(amounts.reduce((sum, v) => sum + v, 0)), vat = money((subtotal * vatPercent) / 100);
  return { subtotal, vat, total: money(subtotal + vat) };
}

/** Local Saudi numbers become international digits; anything else must already carry a country code. */
export function phoneDigits(value: string) {
  const digits = value.replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 0x660)).replace(/\D/g, "").replace(/^00/, "").replace(/^0?(5\d{8})$/, "966$1");
  return /^[1-9]\d{9,14}$/.test(digits) ? digits : "";
}

export const DESIGN_EVENTS = ["visit", "type", "bag_added", "bag_removed", "print_added", "download", "request_sent", "whatsapp_opened"] as const;
export type DesignEvent = typeof DESIGN_EVENTS[number];
export const DESIGN_EVENT_LABELS: Record<DesignEvent, [string, string]> = {
  visit: ["زيارة الصفحة", "Page visit"], type: ["اختيار نوع الكيس", "Bag type chosen"], bag_added: ["إضافة كيس", "Bag added"],
  bag_removed: ["حذف كيس", "Bag removed"], print_added: ["إضافة طباعة", "Print added"], download: ["تنزيل الصورة", "Image downloaded"],
  request_sent: ["إرسال طلب عرض سعر", "Quote request sent"], whatsapp_opened: ["فتح محادثة واتساب", "WhatsApp chat opened"],
};

export const STUDIO_VIEW = ["view_studio", "manage_studio", "handle_studio_quotes", "admin"];
export const STUDIO_MANAGE = ["manage_studio", "admin"];
export const STUDIO_QUOTES = ["handle_studio_quotes", "admin"];
