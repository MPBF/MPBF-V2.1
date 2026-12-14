import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  auditReplitUserenv,
  formatUserenvAuditReport,
} from "./lib/replit-userenv-guard";

const targetArg = process.argv[2];
const replitPath = targetArg
  ? resolve(process.cwd(), targetArg)
  : resolve(process.cwd(), ".replit");

let content: string;
try {
  content = readFileSync(replitPath, "utf8");
} catch {
  console.error(`FAIL: unable to read target file: ${replitPath}`);
  process.exit(1);
}

const result = auditReplitUserenv(content);
const report = formatUserenvAuditReport(result);

if (result.ok) {
  console.log(report);
  process.exit(0);
} else {
  console.error(report);
  process.exit(1);
}
