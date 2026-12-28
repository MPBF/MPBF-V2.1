import { BAG_LABELS, RESIN_LABELS, configSchema, defaultConfig, type BagSpec } from "../../shared/studio";
import { pool } from "../db";
import { endpoint, type Queryable } from "../integrations/common";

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

const escape = (value: string) => value.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Copies a stored request to the factory's email. The request is already saved, so a failure is only logged. */
export async function emailDesignRequest(request: { id: number; phone: string; name: string; bags: (BagSpec & { image: string | null })[] }) {
  const key = process.env.Twilio_ClientID, secret = process.env.Twilio_Clientsecret;
  if (!key || !secret) return;
  const text = [`طلب عرض سعر رقم ${request.id} من صفحة «استوديو MODERN»`, `الاسم: ${request.name || "—"}`, `واتساب: +${request.phone}`,
    ...request.bags.map((d, i) => ["", `الكيس ${i + 1}: ${BAG_LABELS[d.type][0]}`, `الخامة: ${RESIN_LABELS[d.resin][0]}`, `العرض × الطول: ${d.width} × ${d.length} سم`,
      `الثنية لكل جانب: ${d.gusset} سم`, `السماكة: ${d.thickness} µm`, `اللون: ${d.color}`,
      `الطباعة: ${[d.front ? "أمامي" : "", d.back ? "خلفي" : ""].filter(Boolean).join(" + ") || "بدون"}`, `الكمية: ${d.quantity.toLocaleString("en-US")}`].join("\n"))].join("\n");
  const attachments = request.bags.flatMap((bag, i) => bag.image
    ? [{ filename: `design-${i + 1}.jpg`, contentType: "image/jpeg", content: bag.image.slice(bag.image.indexOf(",") + 1) }] : []);
  const response = await fetch("https://comms.twilio.com/v1/Emails", {
    method: "POST", signal: AbortSignal.timeout(15_000),
    headers: { Authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString("base64")}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: { address: SENDER_EMAIL, name: "MPBF" }, to: [{ address: DESIGN_EMAIL }],
      content: { subject: `طلب عرض سعر رقم ${request.id} من صفحة التصميم`, html: `<div dir="rtl" style="white-space:pre-line">${escape(text)}</div>`, text },
      ...(attachments.length ? { attachments } : {}),
    }),
  }).catch(() => null);
  if (!response?.ok) console.error(`PUBLIC_DESIGN_EMAIL_FAILED status=${response?.status ?? "network"}`);
}
