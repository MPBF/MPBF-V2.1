import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { auditEnglish, hasArabic, isValidEnglish } from "./lib/i18n-audit.mjs";
import { auditLocalCopy, localCopyFiles } from "./lib/i18n-local-copy.mjs";

const sourceRoot = path.resolve("client/src");
const reviewedOverrides = JSON.parse(fs.readFileSync(process.argv[2] ?? new URL("./i18n-reviewed-overrides.json", import.meta.url), "utf8"));
const audit = auditEnglish(sourceRoot, reviewedOverrides);
// Small fixture roots used by the dictionary tests do not include app screens.
// A real production dictionary always requires all five local-copy sources.
const englishKeys = new Set(Object.entries(audit.effective).filter(([, value]) => isValidEnglish(value)).map(([key]) => key));
const missing = new Map();
const files = [];

function nonDisplayLiteral(node) {
  // Numeric normalization data, not UI copy. Do not exempt these characters in
  // labels, translation calls, or arbitrary literals elsewhere.
  const parent = node.parent;
  if (["٠١٢٣٤٥٦٧٨٩", "۰۱۲۳۴۵۶۷۸۹"].includes(node.text)) {
    return ts.isPropertyAccessExpression(parent) && parent.name.text === "indexOf";
  }
  return node.text === "٫" && ts.isCallExpression(parent)
    && ts.isPropertyAccessExpression(parent.expression) && parent.expression.name.text === "replace"
    && parent.arguments[0] === node;
}

function collectFiles(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const filePath = path.join(directory, entry.name);
    if (entry.isDirectory()) collectFiles(filePath);
    else if (/\.(ts|tsx)$/.test(filePath) && !entry.name.startsWith("i18n-en")) files.push(filePath);
  }
}

function visitSource(node, sourceFile) {
  // Configuration labels, tuple options, and error strings also reach translate
  // indirectly. Literal translate(...) calls alone missed those regressions.
  const relative = path.relative(sourceRoot, sourceFile.fileName).split(path.sep).join("/");
  if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && hasArabic(node.text)
    && !englishKeys.has(node.text) && !localAudit.covered.get(relative)?.has(node.getStart(sourceFile))) {
    const explicitMetadata = path.basename(sourceFile.fileName) === "i18n.ts"
      && ["MPBF | نظام تشغيل المصنع", "نظام MPBF لإدارة العملاء والطلبات والإنتاج والماكينات"].includes(node.text);
    if (!explicitMetadata && !nonDisplayLiteral(node, sourceFile)) {
      const location = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
      const file = path.relative(sourceRoot, sourceFile.fileName).split(path.sep).join("/");
      missing.set(node.text, `${file}:${location} :: ${node.text}`);
    }
  }
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "translate") {
    const argument = node.arguments[0];
    if (argument && ts.isStringLiteral(argument) && hasArabic(argument.text) && !englishKeys.has(argument.text)) {
      const key = argument.text;
      const location = sourceFile.getLineAndCharacterOfPosition(argument.getStart(sourceFile)).line + 1;
      const file = path.relative(sourceRoot, sourceFile.fileName).split(path.sep).join("/");
      missing.set(key, `${file}:${location} :: ${key}`);
    }
  }
  ts.forEachChild(node, (child) => visitSource(child, sourceFile));
}

collectFiles(sourceRoot);
const localReviews = JSON.parse(fs.readFileSync(new URL("./i18n-local-reviews.json", import.meta.url), "utf8"));
const localAudit = auditLocalCopy(sourceRoot, audit.effective,
  [...new Set([
    ...files.map(file => path.relative(sourceRoot, file).split(path.sep).join("/")),
    ...(audit.mergeOrder.includes("i18n-en-production.ts") ? localCopyFiles : []),
  ])],
  audit.mergeOrder.includes("i18n-en-production.ts") ? localReviews : [], false);
for (const filePath of files) {
  const source = fs.readFileSync(filePath, "utf8");
  const sourceFile = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  visitSource(sourceFile, sourceFile);
}

console.log(`English dictionary merge order: ${audit.mergeOrder.join(" -> ")}`);
console.log(`English dictionary errors: ${audit.errors.length}`);
for (const error of audit.errors) console.error(error);
for (const conflict of audit.conflicts.filter((entry) => entry.reviewed)) {
  console.log(`Reviewed override: ${JSON.stringify(conflict.key)} :: ${conflict.from.file} ${JSON.stringify(conflict.from.value)} -> ${conflict.to.file} ${JSON.stringify(conflict.to.value)}`);
}
console.log(`Missing English entries: ${missing.size}`);
console.log([...missing.values()].sort().join("\n"));
console.log(`Local bilingual pairs checked: ${localAudit.pairs.length}`);
console.log(`Reviewed local wording variants: ${audit.mergeOrder.includes("i18n-en-production.ts") ? localReviews.length : 0}`);
console.log(`Local English copy errors: ${localAudit.errors.length}`);
for (const error of localAudit.errors) console.error(error);
if (missing.size || audit.errors.length || localAudit.errors.length) process.exitCode = 1;