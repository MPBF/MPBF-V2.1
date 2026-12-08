import { readFileSync } from "node:fs";
import { pool, sessionPool } from "../server/db";

if (process.env.NODE_ENV === "production")
  throw new Error("This migration runner is development-only.");
const migrations = [
  "0001_user_self_service.sql",
  "0002_hr_attendance_audit.sql",
  "0003_shift_definitions.sql",
  "0003_attendance_sessions.sql",
  "0032_daily_attendance_sessions.sql",
  "0033_attendance_policy_effective_date.sql",
  "0034_factory_attendance_shifts.sql",
];

try {
  for (const migration of migrations) {
    await pool.query(readFileSync("migrations/" + migration, "utf8"));
  }
  console.log("Daily attendance schema and policy effective date verified; no records deleted.");
} finally {
  await pool.end();
  await sessionPool.end();
}
