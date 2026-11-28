import { readFileSync } from "node:fs";
import { pool, sessionPool } from "../server/db";

if (process.env.NODE_ENV === "production") throw new Error("This migration runner is development-only.");
try {
  await pool.query(readFileSync("migrations/0028_notification_template_variables.sql", "utf8"));
  console.log("Applied additive template-variable table; existing templates and messages preserved.");
} finally {
  await pool.end();
  await sessionPool.end();
}
