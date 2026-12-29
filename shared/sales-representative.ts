/** Ticked in the roles page: users of such a role are offered as customers' sales representatives. */
export const SALES_REPRESENTATIVE = "sales_representative";

type RoleLike = { name?: string | null; name_ar?: string | null; permissions?: unknown };

const ticked = (role: RoleLike) => {
  const list = typeof role.permissions === "string" ? JSON.parse(role.permissions || "[]") : role.permissions;
  return Array.isArray(list) && list.includes(SALES_REPRESENTATIVE);
};
/** Role names used before the permission existed. They apply only while no role has it ticked. */
export const LEGACY_SALES_NAMES = ["sales representative", "sales rep"];
export const LEGACY_SALES_NAMES_AR = ["مندوب مبيعات", "مندوب"];

export function isSalesRole(role: RoleLike | undefined, allRoles: readonly RoleLike[]) {
  if (!role) return false;
  if (allRoles.some(ticked)) return ticked(role);
  return LEGACY_SALES_NAMES.includes(role.name?.replace(/[_-]+/g, " ").trim().toLowerCase() ?? "") ||
    LEGACY_SALES_NAMES_AR.includes(role.name_ar ?? "");
}

const list = (values: string[]) => values.map(value => `'${value}'`).join(",");
/** The same rule as SQL over a roles table or alias. Only the constants above are interpolated. */
export const salesRoleSql = (alias: string) => `(COALESCE(${alias}.permissions::jsonb ? '${SALES_REPRESENTATIVE}', false) OR (
  NOT EXISTS(SELECT 1 FROM roles sr WHERE sr.permissions::jsonb ? '${SALES_REPRESENTATIVE}')
  AND (lower(trim(regexp_replace(${alias}.name, '[_-]+', ' ', 'g'))) IN (${list(LEGACY_SALES_NAMES)}) OR ${alias}.name_ar IN (${list(LEGACY_SALES_NAMES_AR)}))))`;
