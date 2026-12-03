import ExcelJS from "exceljs";
import JSZip from "jszip";
import { describe, test, expect } from "@jest/globals";
import type { PayrollEntry, PayrollSavedReport } from "../../shared/payroll";
import { payrollTotals } from "../payroll-engine";
import { createSavedPayrollWorkbook } from "../payroll-excel";

const logo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGpsAAAAASUVORK5CYII=";
const branding = { nameAr: "مصنع الاختبار", nameEn: "Test Factory", logo };
const month = "2026-11";
const entry = (userId: number, overtimeHours: number, absenceDays: number): PayrollEntry => ({
  userId, salary: "3000.01", food: "400.02", other: "200.03",
  calculationVersion: 2, days: [], monthlySummary: { overtimeHours, absenceDays },
});
const snapshot = (entries = [entry(1, 10.25, 1.5), entry(2, 0.01, 0.01)]): PayrollSavedReport => ({
  month, revision: 4, status: "draft", entries, totals: payrollTotals(entries, month),
  employees: entries.map(({ userId }) => ({ id: userId, nameAr: `الموظف ${userId}`, nameEn: `Employee ${userId}`, username: null })),
});
const load = async (saved: PayrollSavedReport, lang: "ar" | "en" = "en", brand = branding) => {
  const buffer = await createSavedPayrollWorkbook(saved, lang, brand);
  const book = new ExcelJS.Workbook(); await book.xlsx.load(buffer);
  return { book, sheet: book.worksheets[0], buffer };
};

describe("saved payroll Excel report", () => {
  test.each(["ar", "en"] as const)("exports seven calculated columns with branding, revision, language and totals in %s", async lang => {
    const saved = snapshot(), before = structuredClone(saved);
    const { book, sheet, buffer } = await load(saved, lang);
    expect(book.worksheets).toHaveLength(1);
    expect(sheet.columnCount).toBe(7);
    expect(sheet.getRow(6).values).toEqual([undefined, ...(lang === "ar"
      ? ["م", "المستخدم", "أيام الحضور", "ساعات الإضافي", "أيام الغياب", "مبلغ الإضافي", "صافي الراتب"]
      : ["No.", "User", "Attendance days", "Overtime hours", "Absence days", "Overtime pay", "Net salary"])]);
    expect(sheet.getCell("A1").value).toBe(lang === "ar" ? branding.nameAr : branding.nameEn);
    expect(sheet.getCell("A3").value).toContain("2026-11");
    expect(sheet.getCell("A3").value).toContain("4");
    expect(sheet.getCell("A4").value).toBe(lang === "ar" ? "محفوظ — غير معتمد" : "Saved — not approved");
    expect(sheet.getImages()).toHaveLength(1);
    expect(sheet.views[0]).toMatchObject({ state: "frozen", ySplit: 6, rightToLeft: lang === "ar" });
    expect(sheet.pageSetup).toMatchObject({ orientation: "landscape", fitToWidth: 1 });
    expect(sheet.getCell("C7").value).toBe(28.5);
    expect(sheet.getCell("D7").value).toBe(10.25);
    expect(sheet.getCell("E7").value).toBe(1.5);
    expect(sheet.getCell("F7").value).toBe(192.19);
    expect(sheet.getCell("G7").value).toBe(3612.25);
    expect(sheet.getCell("F8").value).toBe(0.19);
    expect(sheet.getCell("G8").value).toBe(3599.05);
    expect(sheet.getCell("C9").value).toBeCloseTo(58.49, 10);
    expect(sheet.getCell("D9").value).toBeCloseTo(10.26, 10);
    expect(sheet.getCell("E9").value).toBeCloseTo(1.51, 10);
    expect(sheet.getCell("F9").value).toBe(192.38);
    expect(sheet.getCell("G9").value).toBe(7211.30);
    for (const address of ["C7", "D7", "E7", "F7", "G7", "F9", "G9"]) {
      expect(sheet.getCell(address).type).toBe(ExcelJS.ValueType.Number);
      expect(sheet.getCell(address).numFmt).toBe("#,##0.00");
    }
    const archive = await JSZip.loadAsync(buffer);
    expect(Object.keys(archive.files).some(name => /^xl\/media\/.*\.png$/.test(name))).toBe(true);
    expect(saved).toEqual(before);
  });

  test("uses snapshot totals without recalculation, including negative, zero and exact cent sums", async () => {
    const saved = snapshot();
    saved.totals["1"] = { ...saved.totals["1"], overtime: "0.10", net: "-0.10" };
    saved.totals["2"] = { ...saved.totals["2"], overtime: "0.20", net: "0.10" };
    saved.status = "approved";
    const { sheet } = await load(saved);
    expect(sheet.getCell("A4").value).toBe("Approved and locked");
    expect(sheet.getCell("F9").value).toBe(0.30);
    expect(sheet.getCell("G7").value).toBe(-0.10);
    expect(sheet.getCell("G9").value).toBe(0);
  });

  test("preserves fractional daily shortfalls and labels incomplete saved data", async () => {
    const saved = snapshot([{
      userId: 1, salary: "2400.00", food: "200.00",
      days: [{ date: "2026-11-01", minutes: 479, status: "worked", source: "manual", note: "" }],
    }]);
    const { sheet } = await load(saved);
    expect(sheet.getCell("A5").value).toMatch(/incomplete/i);
    expect(sheet.getCell("E7").value).toBe(1 / 480);
    expect(sheet.getCell("C7").value).toBe(30 - 1 / 480);
    expect(sheet.getCell("G7").value).toBe(2599.83);
  });

  test.each(["=HYPERLINK(\"https://invalid.test\")", "+1+1", "-1+1", "@SUM(1)", "\t=1+1", "\r\n+1"])(
    "neutralizes formula-like names and factory names: %j", async name => {
      const saved = snapshot([entry(1, 0, 0)]);
      saved.employees[0].nameEn = name;
      const { sheet, buffer } = await load(saved, "en", { ...branding, nameEn: name });
      expect(sheet.getCell("B7").value).toBe(`'${name.trim()}`);
      expect(sheet.getCell("A1").value).toBe(`'${name.trim()}`);
      const zip = await JSZip.loadAsync(buffer);
      const xml = await zip.file("xl/worksheets/sheet1.xml")!.async("string");
      expect(xml).not.toMatch(/<f[ >]|<hyperlink[ >]/);
      expect(Object.keys(zip.files).some(path => /externalLinks/.test(path))).toBe(false);
    },
  );

  test("English never falls back to Arabic names, even in mislabeled fields", async () => {
    const saved = snapshot();
    saved.employees[0] = { id: 1, nameAr: "عربي", nameEn: "عربي", username: "عربي" };
    saved.employees[1].nameEn = null; saved.employees[1].username = "fallback";
    const { sheet } = await load(saved, "en", { ...branding, nameEn: "مصنع" });
    expect(sheet.getCell("B7").value).toBe("Employee 1");
    expect(sheet.getCell("B8").value).toBe("fallback");
    sheet.eachRow(row => row.eachCell(cell => {
      if (typeof cell.value === "string") expect(cell.value).not.toMatch(/[\u0600-\u06ff]/);
    }));
  });

  test("rejects unsaved, empty, unbranded or invalid financial snapshots explicitly", async () => {
    await expect(load({ ...snapshot(), revision: 0 })).rejects.toMatchObject({ status: 409 });
    await expect(load(snapshot([]))).rejects.toMatchObject({ status: 409 });
    await expect(load(snapshot(), "en", { ...branding, logo: "" })).rejects.toThrow("Factory logo");
    const saved = snapshot();
    delete saved.totals["1"];
    await expect(load(saved)).rejects.toThrow("Missing saved payroll totals");
    saved.totals = snapshot().totals;
    saved.totals["1"].net = "NaN";
    await expect(load(saved)).rejects.toThrow("Invalid saved payroll amount");
  });
});
