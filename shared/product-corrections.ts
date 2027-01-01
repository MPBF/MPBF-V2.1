// The factory's smallest and largest real package (owner rule).
export const MIN_PACKAGE_KG = 2;
export const MAX_PACKAGE_KG = 25;

export type WeightProblem = "empty" | "low" | "high" | "mismatch";

export function packageWeight(unitWeight: unknown, quantity: unknown): number | null {
  const weight = Number(unitWeight), count = Number(quantity);
  return weight > 0 && count > 0 ? Math.round((weight * count + Number.EPSILON) * 100) / 100 : null;
}

export function packageWeightProblem(row: { unit_weight_kg?: unknown; unit_quantity?: unknown; package_weight_kg?: unknown }): WeightProblem | null {
  if (row.package_weight_kg === null || row.package_weight_kg === undefined) return "empty";
  const saved = Number(row.package_weight_kg);
  if (saved < MIN_PACKAGE_KG) return "low";
  if (saved > MAX_PACKAGE_KG) return "high";
  const calculated = packageWeight(row.unit_weight_kg, row.unit_quantity);
  return calculated !== null && Math.abs(calculated - saved) >= 0.005 ? "mismatch" : null;
}

/** Drops all-zero decimals from a size text (60.00X110 -> 60X110); real fractions such as 45.72 stay. */
export const trimZeroDecimals = (size: string) => size.replace(/(\d)\.0+(?!\d)/g, "$1");
