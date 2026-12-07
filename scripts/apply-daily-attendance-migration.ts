import { readFileSync } from "node:fs";
import { pool, sessionPool } from "../server/db";

if (process.env.NODE_ENV === "production")
  throw new Error("This migration runner is development-only.");
try {
  await pool.query(readFileSync("migrations/0032_daily_attendance_sessions.sql", "utf8"));
  console.log("Added daily attendance session fields and administrative exceptions; no records deleted.");
} finally {
  await pool.end();
  await sessionPool.end();
}
