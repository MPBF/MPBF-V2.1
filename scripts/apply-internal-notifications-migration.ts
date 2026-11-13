import { readFileSync } from "node:fs";
import { pool, sessionPool } from "../server/db";

if (process.env.NODE_ENV === "production") throw new Error("This migration runner is development-only.");
try {
  await pool.query(readFileSync("migrations/0025_internal_notifications.sql", "utf8"));
  console.log("Applied additive internal notification tables; existing employee messages preserved.");
} finally {
  await pool.end();
  await sessionPool.end();
}
