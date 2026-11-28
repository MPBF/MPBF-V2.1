import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { hasArabic, isValidEnglish } from "./i18n-audit.mjs";

export const localCopyFiles = [
  "pages/production/RawMixingPage.tsx",
  "pages/production/ProductionMonitoringPage.tsx",
  "pages/warehouse/RawInventoryPage.tsx",
  "pages/warehouse/receipt-voucher-copy.ts",
  "lib/receipt-print.ts",
];

// Context keys are needed only where a shared Arabic label has different,
// intentional English wording. They must remain literal dictionary entries.
export const localCopyKey = (file, arabic, id = arabic) =>
  `[${path.basename(file).replace(/\.tsx?$/, "")}.${id}] ${arabic}`;

/** Extract the bilingual forms actually used by these screens, not comments. */
export function collectLocalCopy(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const pairs = [];
  const covered = new Set();
  const errors = source.parseDiagnostics.map(d =>
    `${file}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
  const literal = node => node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined;
  const languageCondition = node => /^(en|ar|rtl|english|isEnglish|isArabic)$/.test(node.getText(source))
    || /(?:language|lang)\s*===?\s*["'](?:ar|en)["']/.test(node.getText(source));
  const arabicWhenTrue = node => /^(ar|rtl|isArabic)$/.test(node.getText(source))
    || /===?\s*["']ar["']/.test(node.getText(source));
  function add(arabic, english, node, arabicNode = node, idOverride) {
    if (!hasArabic(arabic)) return;
    const location = `${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
    if (!isValidEnglish(english)) errors.push(`${location}: invalid local English copy for ${JSON.stringify(arabic)}`);
    const placeholders = value => [...value.matchAll(/{{\s*([^{}]+?)\s*}}/g)].map(m => m[1]).sort();
    if (JSON.stringify(placeholders(arabic)) !== JSON.stringify(placeholders(english))) {
      errors.push(`${location}: local interpolation placeholders differ for ${JSON.stringify(arabic)}`);
    }
    const parent = node.parent;
    const id = ts.isPropertyAssignment(parent) && (ts.isIdentifier(parent.name) || ts.isStringLiteral(parent.name))
      ? parent.name.text : arabic;
    covered.add(arabicNode.getStart(source));
    pairs.push({ file, arabic, english, id: idOverride ?? id, location });
  }
  // Only helpers whose implementation actually selects the English argument
  // qualify. A function merely named tx/label must not exempt an Arabic literal.
  const helpers = new Map();
  function findHelpers(node) {
    if ((ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer
      && ts.isArrowFunction(node.initializer)) || (ts.isFunctionDeclaration(node) && node.name && node.body)) {
      const fn = ts.isFunctionDeclaration(node) ? node : node.initializer;
      const names = fn.parameters.map(p => ts.isIdentifier(p.name) ? p.name.text : "");
      const result = ts.isBlock(fn.body) ? fn.body.statements.find(ts.isReturnStatement)?.expression : fn.body;
      const arIndex = names.findIndex(n => /^(ar|arabic|source)$/.test(n));
      const enIndex = names.findIndex(n => /^(en|english)$/.test(n));
      const selection = result && ts.isCallExpression(result) && result.expression.getText(source) === "translate"
        ? result.arguments[0] : result;
      if (arIndex >= 0 && enIndex >= 0 && selection && ts.isConditionalExpression(selection)
        && languageCondition(selection.condition)
        && (arabicWhenTrue(selection.condition) ? selection.whenTrue : selection.whenFalse).getText(source) === names[arIndex]
        && (arabicWhenTrue(selection.condition) ? selection.whenFalse : selection.whenTrue).getText(source) === names[enIndex]) {
        helpers.set(node.name.text, [arIndex, enIndex]);
      }
    }
    ts.forEachChild(node, findHelpers);
  }
  findHelpers(source);
  function collectObjects(ar, en) {
    if (!ar.properties.some(p => ts.isPropertyAssignment(p) && hasArabic(literal(p.initializer) ?? ""))) return;
    for (const property of ar.properties) {
      if (!ts.isPropertyAssignment(property)) continue;
      const counterpart = en.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText(source) === property.name.getText(source));
      const arabic = literal(property.initializer), english = literal(counterpart?.initializer);
      if (arabic !== undefined && hasArabic(arabic)) {
        if (english === undefined) errors.push(`${file}: missing literal English property ${property.name.getText(source)}`);
        else add(arabic, english, property.initializer, property.initializer, property.name.getText(source));
      }
    }
    for (const property of en.properties) {
      if (ts.isPropertyAssignment(property) && !ar.properties.some(p => ts.isPropertyAssignment(p) && p.name.getText(source) === property.name.getText(source))) {
        errors.push(`${file}: English property has no Arabic counterpart: ${property.name.getText(source)}`);
      }
    }
  }
  function visit(node) {
    // Dictionaries colocated with a lazy screen stay there; do not copy them
    // into the login resource just to satisfy a global presence-only check.
    if (ts.isObjectLiteralExpression(node)) {
      const getObject = name => node.properties.find(p => ts.isPropertyAssignment(p)
        && p.name.getText(source) === name)?.initializer;
      const ar = getObject("ar"), en = getObject("en");
      if (ar && en && ts.isObjectLiteralExpression(ar) && ts.isObjectLiteralExpression(en)
        && ar.properties.some(p => ts.isPropertyAssignment(p) && hasArabic(literal(p.initializer) ?? ""))) {
        collectObjects(ar, en);
      }
    }
    if (ts.isArrayLiteralExpression(node)) {
      const ar = literal(node.elements[0]), en = literal(node.elements[1]);
      const bilingual = ar !== undefined && hasArabic(ar) && en !== undefined && !hasArabic(en);
      const copyTable = /^(messages|copy)$/.test(node.parent?.parent?.parent?.name?.getText(source) ?? "");
      if (copyTable && ar !== undefined && hasArabic(ar) && node.elements.length !== 2) {
        errors.push(`${file}: unsupported bilingual tuple; use two literal strings`);
      } else if (bilingual && node.elements.length === 2) add(ar, en, node, node.elements[0]);
      else if (copyTable && ar !== undefined && hasArabic(ar)) errors.push(`${file}: unsupported bilingual tuple; use two literal strings`);
    }
    if (ts.isConditionalExpression(node)) {
      const first = literal(node.whenTrue), second = literal(node.whenFalse);
      const languageChoice = languageCondition(node.condition);
      if (languageChoice && ts.isObjectLiteralExpression(node.whenTrue) && ts.isObjectLiteralExpression(node.whenFalse)) {
        const arabicFirst = arabicWhenTrue(node.condition);
        collectObjects(arabicFirst ? node.whenTrue : node.whenFalse, arabicFirst ? node.whenFalse : node.whenTrue);
      }
      if (languageChoice && first !== undefined && second !== undefined) {
        const arNode = arabicWhenTrue(node.condition) ? node.whenTrue : node.whenFalse;
        const enNode = arabicWhenTrue(node.condition) ? node.whenFalse : node.whenTrue;
        if (hasArabic(literal(arNode))) add(literal(arNode), literal(enNode), node, arNode);
        else if (hasArabic(literal(enNode))) errors.push(`${file}: Arabic copy in the English conditional branch`);
      } else if (languageChoice && ((first !== undefined && hasArabic(first)) || (second !== undefined && hasArabic(second)))) {
        errors.push(`${file}: unsupported bilingual conditional; use two literal strings`);
      }
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && helpers.has(node.expression.text)) {
      const [arIndex, enIndex] = helpers.get(node.expression.text);
      const ar = literal(node.arguments[arIndex]), en = literal(node.arguments[enIndex]);
      if (ar !== undefined && en !== undefined) add(ar, en, node, node.arguments[arIndex]);
      else if (ar !== undefined && hasArabic(ar)) errors.push(`${file}: unsupported bilingual label call; use two literal strings`);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return { pairs, errors, covered };
}

/** Compare with the final resource, so later dictionary spreads cannot hide drift. */
export function auditLocalCopy(sourceRoot, effective, files = localCopyFiles, reviews = [], requireCopy = true) {
  const pairs = [], errors = [];
  const covered = new Map(), usedReviews = new Set();
  for (const file of files) {
    const absolute = path.join(sourceRoot, file);
    if (!fs.existsSync(absolute)) {
      errors.push(`${file}: missing local-copy source`);
      continue;
    }
    const collected = collectLocalCopy(file, fs.readFileSync(absolute, "utf8"));
    covered.set(file, collected.covered);
    errors.push(...collected.errors);
    pairs.push(...collected.pairs);
    if ((requireCopy || localCopyFiles.includes(file)) && !collected.pairs.length) errors.push(`${file}: no bilingual copy found; update the local-copy audit for the new source format`);
  }
  for (const pair of pairs) {
    const context = localCopyKey(pair.file, pair.arabic, pair.id);
    const key = Object.hasOwn(effective, context) ? context : pair.arabic;
    // Local English is already shipped with the lazy screen. Missing global
    // entries are not errors here; a conflicting global term still needs review.
    if (Object.hasOwn(effective, key) && effective[key] !== pair.english) {
      const index = reviews.findIndex(review => review.files?.includes(pair.file) && review.arabic === pair.arabic
        && review.english === pair.english && review.dictionary === effective[key] && review.reason?.trim());
      if (index >= 0) { usedReviews.add(index); continue; }
      errors.push(`${pair.location}: English copy mismatch for ${JSON.stringify(pair.arabic)}: screen ${JSON.stringify(pair.english)}, dictionary ${JSON.stringify(effective[key] ?? null)}`);
    }
  }
  const contexts = new Set(pairs.map(pair => localCopyKey(pair.file, pair.arabic, pair.id)));
  const scopes = files.map(file => `[${path.basename(file).replace(/\.tsx?$/, "")}.`);
  for (const key of Object.keys(effective)) {
    if (scopes.some(scope => key.startsWith(scope)) && !contexts.has(key)) {
      errors.push(`Stale local-copy context: ${JSON.stringify(key)}; update or remove it`);
    }
  }
  reviews.forEach((review, index) => {
    if (!Array.isArray(review.files) || !review.files.length || !review.reason?.trim()) {
      errors.push("Invalid local-copy review: expected files and a reason");
    }
    for (const file of review.files ?? []) {
      if (!usedReviews.has(index) || !pairs.some(pair => pair.file === file && pair.arabic === review.arabic && pair.english === review.english)) {
        errors.push(`Stale local-copy review: ${file} ${JSON.stringify(review.arabic)}`);
      }
    }
  });
  return { pairs, errors, covered };
}
