import { readFileSync } from "node:fs";
import { pool, sessionPool } from "../server/db";
if (process.env.NODE_ENV === "production") throw new Error("Development-only migration runner");
try {
  await pool.query(readFileSync("migrations/0025_attendance_notifications.sql", "utf8"));
  console.log("Attendance notification schema prepared; automation remains disabled by default.");
} finally {
  await pool.end();
  await sessionPool.end();
}
