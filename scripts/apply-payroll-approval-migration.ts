import { readFileSync } from "node:fs";
import { pool, sessionPool } from "../server/db";

// Only the reviewed additive payroll change, not the project's unrelated schema drift.
if (process.env.NODE_ENV === "production") throw new Error("This migration runner is development-only.");
try {
  await pool.query(readFileSync("migrations/0030_payroll_approval.sql", "utf8"));
  console.log("Payroll approval schema applied to development; existing financial entries preserved.");
} finally {
  await pool.end();
  await sessionPool.end();
}
