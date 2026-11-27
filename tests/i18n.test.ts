import { afterEach, describe, expect, it } from "@jest/globals";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

import i18n, { localizedName, normalizeLanguage, translate, translateError } from "../client/src/i18n";
import { rollLabelPreviewCopy } from "../client/src/pages/production/roll-label-document";

const dictionaryAudit = JSON.parse(execFileSync(process.execPath, [
  "scripts/lib/i18n-audit.mjs", "client/src", "scripts/i18n-reviewed-overrides.json",
], { encoding: "utf8" })) as {
  mergeOrder: string[];
  errors: string[];
  effective: Record<string, string>;
};
const dictionaries = fs.readdirSync(path.resolve("client/src"))
  .filter((file) => /^i18n-en(?:-[a-z0-9-]+)?\.ts$/i.test(file))
  .map((file) => ({
    file,
    // Jest must transform each discovered TypeScript dictionary at runtime.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    values: require(path.resolve("client/src", file)).default as Record<string, string>,
  }));

describe("interface localization", () => {
  afterEach(async () => {
    await i18n.changeLanguage("ar");
  });

  it("translates known interface keys without leaking unknown Arabic into English", async () => {
    await i18n.changeLanguage("en");
    expect(translate("لوحة الإدارة")).toBe("Admin dashboard");
    expect(translate("عبارة غير مترجمة")).toBe("Translation unavailable");
    expect(translate("التاريخ:")).toBe("Date:");
    expect(translate("الكمية المطلوبة")).toBe("Required quantity");
    expect(translate("رقم أمر الإنتاج")).toBe("Production order number");
    await i18n.changeLanguage("ar");
    expect(translate("عبارة غير مترجمة")).toBe("عبارة غير مترجمة");
  });

  it("uses English-only display names and a neutral fallback when unavailable", async () => {
    await i18n.changeLanguage("en");
    expect(localizedName("اسم عربي", "English name")).toBe("English name");
    expect(localizedName("اسم عربي", null)).toBe("—");
    expect(localizedName("اسم عربي", "اسم عربي", "CAT01")).toBe("CAT01");
    expect(localizedName("اسم عربي", "Mixed عربي", "CAT01")).toBe("CAT01");
    expect(localizedName("اسم عربي", "  English name  ")).toBe("English name");
    await i18n.changeLanguage("ar");
    expect(localizedName("اسم عربي", "English name")).toBe("اسم عربي");
  });

  it("preserves Arabic business data in valid English templates, including destructive confirmations", async () => {
    await i18n.changeLanguage("en");
    expect(translate("حذف وردية {{name}}؟", { name: "الوردية الليلية" }))
      .toBe("Delete shift الوردية الليلية?");
    expect(translate("مساحة الموظف · {{name}}", { name: "اسم الموظف" }))
      .toBe("Employee workspace · اسم الموظف");
    expect(translate("تحديد {{employee}} بتاريخ {{date}}", {
      employee: "اسم الموظف", date: "2026-11-27", defaultValue: "Select {{employee}} on {{date}}",
    })).toBe("Select اسم الموظف on 2026-11-27");
    expect(translate("عبارة غير مترجمة", { name: "اسم الموظف" })).toBe("Translation unavailable");
  });

  it("uses a readable English fallback for unrecognized Arabic API errors", async () => {
    await i18n.changeLanguage("en");
    expect(translateError("تعذر تنفيذ طلب مخصص"))
      .toBe("Request failed. Please check the details and try again.");
    expect(translateError("The service is unavailable"))
      .toBe("The service is unavailable");
  });

  it("normalizes unsupported locales to the configured fallback", () => {
    expect(normalizeLanguage("en")).toBe("en");
    expect(normalizeLanguage("fr")).toBe("ar");
    expect(normalizeLanguage(undefined, "en")).toBe("en");
  });

  it("audits every discovered dictionary and preserves the existing merge priorities", () => {
    expect(dictionaryAudit.errors).toEqual([]);
    expect(dictionaryAudit.mergeOrder).toEqual([
      "i18n-en-production.ts", "i18n-en-reviewed.ts", "i18n-en-order-workspace.ts", "i18n-en.ts",
    ]);
    expect([...new Set(dictionaryAudit.mergeOrder)].sort()).toEqual(dictionaries.map((d) => d.file).sort());
    const merged = Object.assign({}, ...dictionaryAudit.mergeOrder.map((file) =>
      dictionaries.find((dictionary) => dictionary.file === file)!.values));
    expect(dictionaryAudit.effective).toEqual(merged);
    expect(i18n.getResourceBundle("en", "translation")).toEqual(merged);
  });

  for (const { file, values } of dictionaries) {
    it(`retains valid runtime translations for every entry in ${file}`, async () => {
      await i18n.changeLanguage("en");
      for (const [source, english] of Object.entries(values)) {
        expect(english.trim()).not.toBe("");
        expect(english).not.toMatch(/\p{Script=Arabic}/u);
        // Check the resource itself as well as its literal lookup. Natural-language
        // colons are not namespace separators; default separator behavior is a
        // separate UI concern, not evidence of a lost dictionary entry.
        expect(i18n.getResource("en", "translation", source)).toBe(dictionaryAudit.effective[source]);
        // Reviewed overrides must resolve to the final value, not the losing definition.
        expect(translate(source, { nsSeparator: false })).toBe(dictionaryAudit.effective[source]);
      }
      await i18n.changeLanguage("ar");
      for (const source of Object.keys(values)) expect(translate(source, { nsSeparator: false })).toBe(source);
    });
  }

  it("keeps print preview labels and failure messages consistent with the dictionaries", async () => {
    const arabic = rollLabelPreviewCopy("ar");
    const english = rollLabelPreviewCopy("en");
    await i18n.changeLanguage("en");
    for (const key of Object.keys(arabic) as (keyof typeof arabic)[]) {
      if (key === "direction") continue;
      expect(english[key]).not.toMatch(/\p{Script=Arabic}/u);
      if (Object.hasOwn(dictionaryAudit.effective, arabic[key])) {
        expect(translate(arabic[key])).toBe(english[key]);
      } else {
        // Colocated copy is read directly by the print renderer, not translate().
        // It must not be duplicated into the login dictionary to pass this test.
        expect(translate(arabic[key])).toBe("Translation unavailable");
      }
    }
  });

  it("the attendance screen uses its actual local copy, not a shadowed defaultValue", async () => {
    const source = ts.createSourceFile("HumanResourcesOperations.tsx",
      fs.readFileSync("client/src/pages/HumanResourcesOperations.tsx", "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    let declaration = "";
    const visit = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && node.name.getText(source) === "auditTranslate") declaration = node.getText(source);
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(declaration).not.toBe("");
    const js = ts.transpileModule(`const ${declaration};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    const screenTranslate = new Function("i18n", "translate", `${js}; return auditTranslate;`)(i18n, translate);
    await i18n.changeLanguage("en");
    expect(translate("الحضور")).toBe("Attendance");
    expect(screenTranslate("الحضور", "Check-in")).toBe("Check-in");
    expect(screenTranslate("استراحة", "Break start")).toBe("Break start");
    expect(screenTranslate("تم تصحيح {{count}} سجلًا.", "Corrected {{count}} records.", { count: 3 })).toBe("Corrected 3 records.");
    await i18n.changeLanguage("ar");
    expect(screenTranslate("الحضور", "Check-in")).toBe("الحضور");
  });

  it("translates indirect configuration, validation, and unit labels", async () => {
    await i18n.changeLanguage("en");
    expect(translate("الاسم بالعربية")).toBe("Name in Arabic");
    expect(translate("التصنيفات")).toBe("Categories");
    expect(translate("غير مصنف")).toBe("Unclassified");
    expect(translateError("اختر دوراً صالحاً من القائمة")).toBe("Select a valid role from the list");
    expect(translate("كيلو")).toBe("Kilogram");
  });
});