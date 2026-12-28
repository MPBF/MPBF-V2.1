import { z } from "zod";
import { BAG_LABELS, BAG_TYPES, RESINS, RESIN_LABELS, configSchema, defaultConfig } from "../../shared/studio";
import { pool } from "../db";
import { endpoint, httpError, type Queryable } from "../integrations/common";

/** Where the customer page sends designs, as chosen by the owner (separate from the letterhead contacts). */
const WHATSAPP_PHONE = "+966138500251";
const DESIGN_EMAIL = "AbuKhalid@mpbf.net";
/** Twilio Email only accepts senders on a domain verified in the account. */
const SENDER_EMAIL = "noreply@mpbf.net";

/** Anonymous read for the customer design page: preview rules, film colours and the factory contact only. */
export const publicStudio = (db: Queryable = pool as unknown as Queryable) => endpoint(async (_req, res) => {
  const [settings, colors] = await Promise.all([
    db.query("SELECT config FROM studio_settings_versions ORDER BY version DESC LIMIT 1").catch((error: { code?: string }) => {
      // The studio tables may not be published yet; the preview still works with defaults.
      if (error.code === "42P01") return { rows: [] as any[] };
      throw error;
    }),
    db.query("SELECT name, name_ar, color_hex FROM master_batch_colors WHERE is_active IS NOT FALSE ORDER BY sort_order, id"),
  ]);
  const saved = settings.rows[0] ? configSchema.parse(settings.rows[0].config) : defaultConfig();
  res.set("Cache-Control", "public, max-age=60");
  res.json({
    config: { ...defaultConfig(), rules: saved.rules, materials: saved.materials, customColors: saved.customColors },
    colors: colors.rows, phone: WHATSAPP_PHONE,
  });
});

const size = z.number().finite().min(0).max(1000);
/** Only measures and choices: no customer text reaches the email, and the recipient is never taken from the request. */
const notifyInput = z.object({
  type: z.enum(BAG_TYPES), resin: z.enum(RESINS), width: size, length: size, gusset: size, thickness: size,
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/), front: z.boolean(), back: z.boolean(),
  quantity: z.number().int().min(0).max(1_000_000_000),
  image: z.string().max(1_500_000).regex(/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/=]+$/).nullable(),
}).strict();

// The page is anonymous, so mail volume is capped per visitor and for everyone per day.
const recent = new Map<string, number[]>();
let day = "", sentToday = 0;
function takeSlot(ip: string) {
  const now = Date.now(), today = new Date(now).toISOString().slice(0, 10);
  if (day !== today) { day = today; sentToday = 0; recent.clear(); }
  const hits = (recent.get(ip) ?? []).filter(at => now - at < 600_000);
  if (hits.length >= 3 || sentToday >= 50) return false;
  recent.set(ip, [...hits, now]);
  sentToday++;
  return true;
}

export const publicStudioNotify = () => endpoint(async (req, res) => {
  if (!req.is("application/json")) throw httpError(415, "صيغة غير مدعومة", "Unsupported format");
  const d = notifyInput.parse(req.body);
  const key = process.env.Twilio_ClientID, secret = process.env.Twilio_Clientsecret;
  if (!key || !secret) throw httpError(503, "البريد غير مهيأ", "Email is not configured");
  if (!takeSlot(req.ip ?? "")) throw httpError(429, "طلبات كثيرة، حاول لاحقاً", "Too many requests; try later");
  const faces = [d.front ? "أمامي" : "", d.back ? "خلفي" : ""].filter(Boolean).join(" + ");
  const text = ["تصميم جديد من صفحة «صمّم كيسك»، ضغط العميل على الإرسال عبر واتساب.", "",
    `النوع: ${BAG_LABELS[d.type][0]}`, `الخامة: ${RESIN_LABELS[d.resin][0]}`, `العرض × الطول: ${d.width} × ${d.length} سم`,
    `الثنية لكل جانب: ${d.gusset} سم`, `السماكة: ${d.thickness} µm`, `اللون: ${d.color}`, `الطباعة: ${faces || "بدون"}`,
    `الكمية: ${d.quantity.toLocaleString("en-US")}`].join("\n");
  const response = await fetch("https://comms.twilio.com/v1/Emails", {
    method: "POST", signal: AbortSignal.timeout(15_000),
    headers: { Authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString("base64")}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: { address: SENDER_EMAIL, name: "MPBF" }, to: [{ address: DESIGN_EMAIL }],
      content: {
        subject: `تصميم كيس جديد: ${BAG_LABELS[d.type][0]} ${d.width}×${d.length}`,
        // Every value above is a number, a fixed label or a validated colour, so none needs escaping.
        html: `<div dir="rtl" style="white-space:pre-line">${text}</div>`, text,
      },
      ...(d.image ? { attachments: [{ filename: "design.jpg", contentType: "image/jpeg", content: d.image.slice(d.image.indexOf(",") + 1) }] } : {}),
    }),
  }).catch(() => null);
  if (!response?.ok) {
    console.error(`PUBLIC_DESIGN_EMAIL_FAILED status=${response?.status ?? "network"}`);
    throw httpError(503, "تعذر إرسال البريد", "The email could not be sent");
  }
  res.status(202).json({ sent: true });
});
