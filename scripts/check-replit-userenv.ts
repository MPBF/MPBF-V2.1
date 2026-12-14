import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  auditReplitUserenv,
  formatUserenvAuditReport,
} from "./lib/replit-userenv-guard";

const replitPath = resolve(process.cwd(), ".replit");
const content = readFileSync(replitPath, "utf8");
const result = auditReplitUserenv(content);
const report = formatUserenvAuditReport(result);

if (result.ok) {
  console.log(report);
  process.exit(0);
} else {
  console.error(report);
  process.exit(1);
}
