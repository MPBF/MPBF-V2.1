import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { auditEnglish } from "../scripts/lib/i18n-audit.mjs";
import { auditLocalCopy, collectLocalCopy, localCopyKey, localCopyFiles } from "../scripts/lib/i18n-local-copy.mjs";

const file = "Screen.tsx";
function fixture(t, source, dictionary) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "local-copy-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, file), source);
  return auditLocalCopy(root, dictionary, [file]);
}

test("extracts tuples, both conditional orientations and print labels, not comments", () => {
  const { pairs, errors } = collectLocalCopy(file, `
    // ["تعليق", "Comment"]
    const messages = { title: ["عنوان", "Title"] };
    const copy = { save: en ? "Save" : "حفظ" };
    const direct = ar ? "طباعة" : "Print";
    const label = (ar, en) => language === "en" ? en : ar;
    const html = label("سند", "Voucher");
  `);
  assert.deepEqual(errors, []);
  assert.deepEqual(pairs.map(p => [p.arabic, p.english]), [
    ["عنوان", "Title"], ["حفظ", "Save"], ["طباعة", "Print"], ["سند", "Voucher"],
  ]);
  assert.equal(pairs[0].id, "title");
  assert.equal(pairs[1].id, "save");
});

test("detects local drift even when Arabic coverage still passes", t => {
  const result = fixture(t, `const copy = { retry: ["إعادة المحاولة", "Retry"] };`, { "إعادة المحاولة": "Try again" });
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /Screen.tsx:1.*screen "Retry", dictionary "Try again"/);
});

test("requires exact punctuation, spaces and capitalization", t => {
  for (const value of ["Loading...", "loading…", "Loading… "]) {
    assert.equal(fixture(t, `const copy = { loading: ["تحميل", "Loading…"] };`, { تحميل: value }).errors.length, 1);
  }
});

test("keeps distinct translations of one Arabic label without changing the generic one", t => {
  const dictionary = {
    "غير مغطى": "Uncovered portion",
    [localCopyKey(file, "غير مغطى", "uncovered")]: "Uncovered",
  };
  const source = `const copy = { uncovered: ["غير مغطى", "Uncovered"], portion: ["غير مغطى", "Uncovered portion"] };`;
  assert.deepEqual(fixture(t, source, dictionary).errors, []);
  assert.match(fixture(t, source.replace('"Uncovered"', '"Not covered"'), dictionary).errors[0], /mismatch/);
  assert.match(fixture(t, source, { ...dictionary, [localCopyKey(file, "غير مغطى", "uncovered")]: "Changed" }).errors[0], /mismatch/);
});

test("rejects stale contextual keys rather than masking removed or renamed copy", t => {
  const dictionary = { عنوان: "Title", [localCopyKey(file, "عنوان", "oldTitle")]: "Title" };
  assert.match(fixture(t, `const copy = { title: ["عنوان", "Title"] };`, dictionary).errors[0], /Stale local-copy context/);
});

test("valid local copy need not enter the initial dictionary; malformed local copy still fails", t => {
  assert.deepEqual(fixture(t, `const copy = { title: ["عنوان", "Title"] };`, {}).errors, []);
  assert.match(collectLocalCopy(file, `const copy = { title: ["عنوان", "English عربي"] };`).errors[0], /unsupported bilingual|invalid local English/);
  for (const source of [
    `const copy = { title: ["عنوان", english] };`,
    `const copy = { title: ["عنوان", "Title", "Extra"] };`,
    `const title = en ? english : "عنوان";`,
    `const label = (ar, en) => language === "en" ? en : ar; const title = label("عنوان", english);`,
  ]) assert.match(collectLocalCopy(file, source).errors[0], /unsupported bilingual/);
});

test("fails closed on absent files or a source format with no recognized copy", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "local-copy-missing-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.match(auditLocalCopy(root, {}, [file]).errors[0], /missing local-copy source/);
  assert.match(fixture(t, `const copy = getCopy();`, {}).errors[0], /no bilingual copy found/);
});

test("production sources retain exact contextual wording without bloating the runtime dictionary", () => {
  const root = path.resolve("client/src");
  const overrides = JSON.parse(fs.readFileSync("scripts/i18n-reviewed-overrides.json", "utf8"));
  const dictionary = auditEnglish(root, overrides);
  assert.deepEqual(dictionary.errors, []);
  assert.deepEqual(dictionary.mergeOrder, [
    "i18n-en-production.ts", "i18n-en-reviewed.ts", "i18n-en-order-workspace.ts", "i18n-en.ts",
  ]);
  const reviews = JSON.parse(fs.readFileSync("scripts/i18n-local-reviews.json", "utf8"))
    .map(review => ({ ...review, files: review.files.filter(file => localCopyFiles.includes(file)) }))
    .filter(review => review.files.length);
  const result = auditLocalCopy(root, dictionary.effective, localCopyFiles, reviews);
  assert.deepEqual(result.errors, []);
  assert.ok(result.pairs.length >= 250);
  assert.equal(dictionary.effective["إعادة المحاولة"], "Try again");
  assert.equal(dictionary.effective["غير مغطى"], "Uncovered portion");
});

test("verifies language object parity and the actual helper implementation", () => {
  assert.deepEqual(collectLocalCopy(file, `const copy = { ar: { title: "عنوان" }, en: { title: "Title" } };`).errors, []);
  assert.match(collectLocalCopy(file, `const copy = { ar: { title: "عنوان" }, en: {} };`).errors[0], /missing literal English property/);
  assert.match(collectLocalCopy(file, `const title = en ? "عنوان" : "Title";`).errors[0], /Arabic copy in the English/);
  assert.match(collectLocalCopy(file, `const title = ar ? "عدد {{count}}" : "Count";`).errors[0], /placeholders differ/);
  assert.equal(collectLocalCopy(file, `const tx = (ar, en) => ar; tx("عنوان", "Title");`).pairs.length, 0);
  assert.equal(collectLocalCopy(file, `const tx = (ar, en) => language === "en" ? ar : en; tx("عنوان", "Title");`).pairs.length, 0);
});

test("reviewed wording is exact, file-scoped, and expires when either side changes", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "local-review-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, file), `const copy = { title: ["عنوان", "Caption"] };`);
  const review = { files: [file], arabic: "عنوان", english: "Caption", dictionary: "Title", reason: "Figure caption, not the page title." };
  assert.deepEqual(auditLocalCopy(root, { عنوان: "Title" }, [file], [review]).errors, []);
  assert.match(auditLocalCopy(root, { عنوان: "Heading" }, [file], [review]).errors.join("\n"), /mismatch/);
  fs.writeFileSync(path.join(root, file), `const copy = { title: ["عنوان", "Title"] };`);
  assert.match(auditLocalCopy(root, { عنوان: "Title" }, [file], [review]).errors.join("\n"), /Stale local-copy review/);
});
