import { configSchema, defaultConfig } from "../../shared/studio";
import { pool } from "../db";
import { endpoint, type Queryable } from "../integrations/common";

/** Anonymous read for the customer design page: preview rules, film colours and the factory contact only. */
export const publicStudio = (db: Queryable = pool as unknown as Queryable) => endpoint(async (_req, res) => {
  const [settings, colors, profile] = await Promise.all([
    db.query("SELECT config FROM studio_settings_versions ORDER BY version DESC LIMIT 1").catch((error: { code?: string }) => {
      // The studio tables may not be published yet; the preview still works with defaults.
      if (error.code === "42P01") return { rows: [] as any[] };
      throw error;
    }),
    db.query("SELECT name, name_ar, color_hex FROM master_batch_colors WHERE is_active IS NOT FALSE ORDER BY sort_order, id"),
    db.query("SELECT phone FROM company_profile ORDER BY id LIMIT 1"),
  ]);
  const saved = settings.rows[0] ? configSchema.parse(settings.rows[0].config) : defaultConfig();
  res.set("Cache-Control", "public, max-age=60");
  res.json({
    config: { ...defaultConfig(), rules: saved.rules, materials: saved.materials, customColors: saved.customColors },
    colors: colors.rows, phone: profile.rows[0]?.phone ?? "",
  });
});
