import { readFileSync } from "node:fs";
import { pool, sessionPool } from "../server/db";

if (process.env.NODE_ENV === "production")
  throw new Error("This migration runner is development-only.");
try {
  for (const migration of ["0032_daily_attendance_sessions.sql", "0033_attendance_policy_effective_date.sql", "0034_factory_attendance_shifts.sql"]) {
    await pool.query(readFileSync("migrations/" + migration, "utf8"));
  }
  console.log("Daily attendance schema and policy effective date verified; no records deleted.");
} finally {
  await pool.end();
  await sessionPool.end();
}
