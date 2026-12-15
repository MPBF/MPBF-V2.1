import ExcelJS from "exceljs";
import { Worker } from "node:worker_threads";
import type { PayrollEmployee, PayrollEntry, PayrollSavedReport, SalaryProfile } from "@shared/payroll";
import { calculatePayroll, payrollError, validateEntries } from "./payroll-engine";

type PayrollBranding = { nameAr: string; nameEn: string; logo: string };
const containsArabic = (value: string) => /[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff\ufb50-\ufdff\ufe70-\ufeff]/u.test(value);
// ExcelJS serializes strings as text, not formula objects. Prefix dangerous
// leading characters as well, so spreadsheet conversions remain safe.
const reportText = (value: string) => /^[\s\uFEFF]*[=+@-]/u.test(value) ? `'${value}` : value;
const englishText = (value: string | null | undefined) => value?.trim() && !containsArabic(value) ? value.trim() : "";

/** A calculated report, intentionally separate from the three-column input template. */
export async function createSavedPayrollWorkbook(snapshot: PayrollSavedReport, language: "ar" | "en", branding: PayrollBranding) {
  if (snapshot.revision < 1 || !snapshot.entries.length) payrollError("Save payroll before exporting Excel.", 409);
  const ar = language === "ar";
  const tx = (arabic: string, english: string) => ar ? arabic : english;
  const logo = /^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/=\s]+)$/.exec(branding.logo);
  if (!logo) payrollError("Factory logo must be PNG or JPEG.");
  const factory = ar ? branding.nameAr : englishText(branding.nameEn) || "Modern Plastic Bag Factory";
  const book = new ExcelJS.Workbook();
  book.creator = factory;
  const sheet = book.addWorksheet(tx("المسير المحفوظ", "Saved payroll"), {
    views: [{ state: "frozen", ySplit: 6, rightToLeft: ar }],
    pageSetup: { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: "1:6" },
  });
  sheet.columns = [8, 38, 22, 22, 22, 24, 26].map(width => ({ width }));
  for (const row of [1, 2, 3, 4, 5]) sheet.mergeCells(row, 1, row, 7);
  sheet.getCell("A1").value = reportText(factory);
  sheet.getCell("A2").value = tx("مسير الرواتب المحفوظ", "Saved monthly payroll");
  sheet.getCell("A3").value = `${tx("الشهر", "Month")}: ${snapshot.month} · ${tx("المراجعة", "Revision")}: ${snapshot.revision}`;
  sheet.getCell("A4").value = snapshot.status === "approved"
    ? tx("معتمد ومقفل", "Approved and locked") : tx("محفوظ — غير معتمد", "Saved — not approved");
  const incomplete = snapshot.entries.some(entry => !snapshot.totals[String(entry.userId)]?.ready);
  sheet.getCell("A5").value = incomplete
    ? tx("تنبيه: توجد بيانات غير مكتملة؛ القيم المحفوظة أدناه تحتاج مراجعة.", "Warning: incomplete payroll data; saved values below require review.")
    : tx("القيم من المراجعة المحفوظة؛ ليس نموذج إدخال. المبالغ بالريال السعودي.", "Values from the saved revision; not an input template. Amounts in SAR.");
  sheet.getRow(1).height = 48;
  sheet.getRow(2).height = 28;
  sheet.getRow(5).height = 30;
  const imageId = book.addImage({ base64: branding.logo, extension: logo[1] === "png" ? "png" : "jpeg" });
  sheet.addImage(imageId, { tl: { col: ar ? 6 : 0, row: 0 }, ext: { width: 60, height: 60 } });
  sheet.getRow(6).values = ar
    ? ["م", "المستخدم", "أيام الحضور", "ساعات الإضافي", "أيام الغياب", "مبلغ الإضافي", "صافي الراتب"]
    : ["No.", "User", "Attendance days", "Overtime hours", "Absence days", "Overtime pay", "Net salary"];
  const sums = [0, 0, 0];
  let overtimeCents = 0n, netCents = 0n;
  const exactCents = (value: string) => {
    if (!/^-?\d+(?:\.\d{1,2})?$/.test(value)) payrollError("Invalid saved payroll amount.");
    const negative = value.startsWith("-");
    const [whole, fraction = ""] = value.replace(/^-/, "").split(".");
    return (BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"))) * (negative ? -1n : 1n);
  };
  const numericMoney = (value: bigint) => {
    if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) payrollError("Saved payroll amount exceeds Excel precision.");
    return Number(value) / 100;
  };
  const roundCentsWhole = (value: bigint) =>
    value >= 0n ? ((value + 50n) / 100n) * 100n : -(((-value + 50n) / 100n) * 100n);
  const people = new Map(snapshot.employees.map(person => [person.id, person]));
  snapshot.entries.forEach((entry, index) => {
    const totals = snapshot.totals[String(entry.userId)];
    if (!totals) payrollError("Missing saved payroll totals.");
    const rawAbsence = entry.calculationVersion === 3 ? totals.deductionMinutes / ((entry.ruleSnapshot?.dailyBasicHours ?? 8) * 60)
      : entry.monthlySummary?.absenceDays ?? totals.deductionMinutes / 480;
    const rawOvertime = entry.calculationVersion === 3 ? totals.overtimeMinutes / 60 : entry.monthlySummary?.overtimeHours ?? totals.overtimeMinutes / 60;
    const absence = Math.round(rawAbsence);
    const overtime = Math.round(rawOvertime);
    const attendance = 30 - absence;
    if (![absence, overtime, attendance].every(Number.isFinite)) payrollError("Invalid saved payroll quantities.");
    const person = people.get(entry.userId);
    const name = ar
      ? person?.nameAr?.trim() || person?.nameEn?.trim() || person?.username?.trim() || `الموظف ${entry.userId}`
      : englishText(person?.nameEn) || englishText(person?.username) || `Employee ${entry.userId}`;
    const pay = roundCentsWhole(exactCents(totals.overtime)), net = roundCentsWhole(exactCents(totals.net));
    sheet.addRow([index + 1, reportText(name), attendance, overtime, absence, numericMoney(pay), numericMoney(net)]);
    sums[0] += attendance; sums[1] += overtime; sums[2] += absence;
    overtimeCents += pay; netCents += net;
  });
  const total = sheet.addRow(["", tx("الإجمالي", "Total"), ...sums, numericMoney(overtimeCents), numericMoney(netCents)]);
  for (let column = 3; column <= 7; column++) sheet.getColumn(column).numFmt = "#,##0";
  sheet.getColumn(2).numFmt = "@";
  sheet.eachRow(row => {
    row.font = { name: "Arial", size: 11, bold: row.number <= 6 || row.number === total.number };
    row.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    if (row.number > 6) row.height = 30;
  });
  for (const row of [sheet.getRow(6), total]) {
    row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF12645E" } };
    row.font = { ...row.font, color: { argb: "FFFFFFFF" }, bold: true };
  }
  sheet.autoFilter = { from: "A6", to: `G${total.number - 1}` };
  sheet.pageSetup.printArea = `A1:G${total.number}`;
  return Buffer.from(await book.xlsx.writeBuffer());
}

/** Bound expanded ZIP size before handing an XLSX archive to the parser. */
export function validateWorkbookArchive(buffer: Buffer) {
  if (buffer.length < 22 || buffer.length > 3 * 1024 * 1024 || buffer.readUInt32LE(0) !== 0x04034b50) payrollError("Upload an XLSX file smaller than 3 MiB.");
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) payrollError("Invalid XLSX archive.");
  const count = buffer.readUInt16LE(end + 10);
  let cursor = buffer.readUInt32LE(end + 16), expanded = 0;
  if (count > 300 || count === 0) payrollError("XLSX archive contains too many files.");
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) payrollError("Invalid XLSX directory.");
    expanded += buffer.readUInt32LE(cursor + 24);
    if (expanded > 16 * 1024 * 1024) payrollError("Expanded XLSX file is too large.");
    cursor += 46 + buffer.readUInt16LE(cursor + 28) + buffer.readUInt16LE(cursor + 30) + buffer.readUInt16LE(cursor + 32);
  }
}

async function workbookRows(buffer: Buffer): Promise<Record<string, unknown[][]>> {
  if (buffer.length < 22) payrollError("Invalid XLSX file.");
  validateWorkbookArchive(buffer);
  // Excel parsing must not stall attendance requests. Terminate the worker on timeout.
  return new Promise((resolve, reject) => {
    const worker = new Worker(`
      const {parentPort,workerData}=require("node:worker_threads");
      const ExcelJS=require("exceljs");
      (async()=>{
        const book=new ExcelJS.Workbook(); await book.xlsx.load(Buffer.from(workerData));
        const result={}; let total=0;
        const names=book.getWorksheet("Payroll")?["Instructions","Payroll"]:["Employees","Days"];
        for(const name of names) {
          const sheet=book.getWorksheet(name); if(!sheet) throw Error("Missing worksheet: "+name);
          if(sheet.rowCount>32000 || sheet.columnCount>12) throw Error("Worksheet exceeds limits.");
          const rows=[];
          sheet.eachRow(row=>{
            if(++total>33000) throw Error("Too many rows.");
            const values=[];
            for(let i=1;i<=sheet.columnCount;i++){
              let value=row.getCell(i).value;
              if(value && typeof value==="object") {
                if(value instanceof Date) value=value.toISOString().slice(0,10);
                else throw Error("Formulas, hyperlinks and rich cells are not allowed.");
              }
              if(typeof value==="string" && value.length>1000) throw Error("Cell text exceeds limits.");
              values.push(value==null?"":value);
            }
            if(values.some(v=>v!=="")) rows.push(values);
          }); result[name]=rows;
        }
        parentPort.postMessage({result});
      })().catch(error=>parentPort.postMessage({error:error.message}));
    `, { eval: true, workerData: buffer, resourceLimits: { maxOldGenerationSizeMb: 128 } });
    let settled = false;
    const finish = (error?: Error, result?: Record<string, unknown[][]>) => {
      if (settled) return; settled = true; clearTimeout(timer); void worker.terminate();
      if (error) reject(error); else resolve(result!);
    };
    const timer = setTimeout(() => finish(Object.assign(new Error("Excel parsing timed out."), { status: 400 })), 12000);
    worker.once("message", value => finish(value.error ? Object.assign(new Error(value.error), { status: 400 }) : undefined, value.result));
    worker.once("error", error => finish(error));
    worker.once("exit", code => { if (!settled) finish(Object.assign(new Error(`Excel parser stopped (${code}).`), { status: 400 })); });
  });
}

export async function createPayrollTemplate(month: string, employees: PayrollEmployee[], entries: PayrollEntry[], _defaults: Record<string, SalaryProfile> = {}, logo?: string) {
  const book = new ExcelJS.Workbook();
  book.creator = "Modern Plastic Bag Factory";
  const help = book.addWorksheet("Instructions");
  [
    ["مصنع أكياس البلاستيك الحديث | Modern Plastic Bag Factory"],
    ["مسير الرواتب الشهري | Monthly payroll", month],
    ["Payroll: المستخدم | مجموع ساعات الإضافي | مجموع أيام الغياب. صف واحد لكل موظف؛ لا تعدل معرفه."],
    ["User contains ID | name. Identity is matched by ID, never guessed from names."],
    ["أدخل أرقامًا عشرية حتى منزلتين، وليس ساعة:دقيقة. الغياب 0–30 يومًا؛ الإضافي 0–744 ساعة."],
    ["Use decimal numbers, up to two decimal places. Absence 0–30 days; overtime 0–744 hours."],
    ["المادة 107: الإضافي = (الأجر الإجمالي للساعة + علاوة الأساسي للساعة) × ساعات الإضافي؛ علاوة الأساسي لا تقل عن 50%، والثوابت من إعدادات المصنع."],
    ["خصم الغياب = (الأساسي + بدل الطعام + البدلات الأخرى) ÷ 30 × أيام الغياب."],
    ["Article 107 overtime = (total hourly wage + basic hourly premium of at least 50%) × overtime hours, using Factory Settings. Absence = (basic + allowances) / 30 × absence days."],
    ["المبالغ من المسير المحفوظ، أو رواتب المستخدمين للبند الجديد. لا تتغير سجلات الحضور."],
    ["كلا الحقلين فارغان: لا يُدرج الموظف. أدخل صفرًا صراحةً لعدم وجود إضافي أو غياب."],
    ["After preview and confirmation, this file REPLACES the selected month's payroll roster. Only populated rows remain."],
    ["بعد المعاينة والتأكيد، يستبدل الملف قائمة الشهر فقط؛ تُزال بنود الموظفين المحذوفين أو ذوي الحقلين الفارغين من هذا الشهر، لا حساباتهم."],
    ["Both totals blank: exclude employee. Explicit zero includes the employee. Accounts, salary profiles, attendance and other months are unchanged."],
    ["المجاميع تستبدل الحساب اليومي للموظف بعد المعاينة والتأكيد فقط. هذا النموذج للشهر المحدد أعلاه."],
  ].forEach(row => help.addRow(row));
  help.getColumn(1).width = 110;
  if (logo) {
    const match = /^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/=\s]+)$/.exec(logo);
    if (!match) payrollError("Factory logo must be PNG or JPEG.");
    const id = book.addImage({ buffer: Buffer.from(match[2], "base64") as never, extension: match[1] === "png" ? "png" : "jpeg" });
    help.addImage(id, { tl: { col: 2, row: 0 }, ext: { width: 100, height: 100 } });
  }
  const employeeSheet = book.addWorksheet("Payroll");
  employeeSheet.addRow(["المستخدم", "مجموع ساعات الإضافي", "مجموع أيام الغياب"]);
  for (const employee of employees) {
    const entry = entries.find(row => row.userId === employee.id);
    // Only explicit monthly totals round-trip. Never round daily minutes into a
    // different amount or invent zero absence for unresolved daily records.
    employeeSheet.addRow([`${employee.id} | ${employee.nameAr || employee.nameEn || employee.username || employee.id}`,
      entry?.monthlySummary?.overtimeHours ?? "", entry?.monthlySummary?.absenceDays ?? ""]);
  }
  for (const sheet of [employeeSheet]) {
    sheet.views = [{ state: "frozen", ySplit: 1 }];
    sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF12645E" } };
    sheet.columns.forEach((column, index) => { column.width = index === 0 ? 48 : 28; column.numFmt = index === 0 ? "@" : "0.00"; });
    sheet.views = [{ state: "frozen", ySplit: 1, rightToLeft: true }];
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}

export async function parsePayrollWorkbook(buffer: Buffer, month: string, allowed: Set<number>, before: PayrollEntry[], defaults: Record<string, SalaryProfile> = {}) {
  const rows = await workbookRows(buffer);
  if (rows.Payroll) return parseMonthlySummary(rows, month, allowed, before, defaults);
  const expectHeader = (name: string, headers: string[]) => {
    if (headers.some((header, i) => rows[name]?.[0]?.[i] !== header)) payrollError(`Invalid ${name} worksheet headers. Download the template.`);
  };
  expectHeader("Employees", ["UserId", "Name", "BasicSalary", "FoodAllowance"]);
  const allowanceHeader = rows.Employees[0][4];
  if (allowanceHeader !== undefined && allowanceHeader !== "" && allowanceHeader !== "OtherAllowance") {
    payrollError("Invalid Employees worksheet headers. Download the template.");
  }
  const hasOtherAllowance = allowanceHeader === "OtherAllowance";
  expectHeader("Days", ["UserId", "Date", "NetHours", "Status", "Note"]);
  const imported = new Map<number, PayrollEntry>();
  for (const [i, row] of rows.Employees.slice(1).entries()) {
    const id = Number(row[0]);
    if (!Number.isSafeInteger(id) || id < 1 || !allowed.has(id)) payrollError(`Employees row ${i + 2}: unknown employee ID.`);
    if (imported.has(id)) payrollError(`Employees row ${i + 2}: duplicate employee.`);
    const existing = before.find(entry => entry.userId === id);
    imported.set(id, { userId: id, salary: String(row[2]), food: String(row[3]),
      other: hasOtherAllowance ? String(row[4] ?? "") : existing ? existing.other ?? "0.00" : defaults[id]?.other ?? "0.00",
      calculationVersion: 2, days: [] });
  }
  if (!imported.size) payrollError("The Employees worksheet is empty.");
  for (const [i, row] of rows.Days.slice(1).entries()) {
    const employee = imported.get(Number(row[0]));
    if (!employee) payrollError(`Days row ${i + 2}: employee is missing from Employees.`);
    const raw = String(row[2]);
    let minutes: number | null = null;
    if (raw !== "") {
      if (/^\d{1,2}:[0-5]\d$/.test(raw)) {
        const [hours, mins] = raw.split(":").map(Number); minutes = hours * 60 + mins;
      } else if (typeof row[2] === "number" && Number.isFinite(row[2]) && Number.isInteger(row[2] * 60)) minutes = row[2] * 60;
      else payrollError(`Days row ${i + 2}: use HH:mm for net hours.`);
    }
    employee.days.push({
      date: String(row[1]), status: String(row[3]) as PayrollEntry["days"][number]["status"],
      minutes, note: String(row[4] ?? ""), source: "import",
    });
  }
  const validated = validateEntries(month, [...imported.values()], allowed);
  // Require a note when a file resolves an incomplete attendance day, too.
  for (const entry of validated) for (const day of entry.days) {
    const old = before.find(e => e.userId === entry.userId)?.days.find(d => d.date === day.date);
    if (old?.status === "pending" && day.status !== "pending" && !day.note) payrollError(`A review note is required: ${entry.userId} / ${day.date}`);
    // Scheduling is trusted server metadata, not an editable spreadsheet field.
    // Changing an allowance or net hours must not turn unscheduled work into
    // a scheduled day and create an unrelated shortfall deduction.
    if (day.status === "worked" && old?.status === "worked" && typeof old.scheduled === "boolean") {
      day.scheduled = old.scheduled;
    }
  }
  return validated.map(entry => {
    const old = before.find(prev => prev.userId === entry.userId);
    return { ...entry, days: (old?.days ?? []).filter(day => !entry.days.some(next => next.date === day.date)).concat(entry.days) };
  });
}

function parseMonthlySummary(rows: Record<string, unknown[][]>, month: string, allowed: Set<number>, before: PayrollEntry[], defaults: Record<string, SalaryProfile>) {
  const headers = ["المستخدم", "مجموع ساعات الإضافي", "مجموع أيام الغياب"];
  if (rows.Payroll[0]?.length !== 3 || headers.some((header, i) => rows.Payroll[0][i] !== header)) {
    payrollError("Invalid Payroll worksheet headers. Download the template.");
  }
  if (rows.Instructions?.[1]?.[1] !== month) payrollError("Invalid payroll month: template is for another month.");
  const imported = new Map<number, PayrollEntry>(), seen = new Set<number>();
  for (const [i, row] of rows.Payroll.slice(1).entries()) {
    const rowNumber = i + 2, identity = String(row[0] ?? "").trim();
    if (!/^[1-9]\d*(?:\s*\|.*)?$/.test(identity)) payrollError(`Payroll row ${rowNumber}: unknown employee ID.`);
    const id = Number(identity.split("|")[0].trim());
    if (!Number.isSafeInteger(id) || !allowed.has(id)) payrollError(`Payroll row ${rowNumber}: unknown employee ID.`);
    if (seen.has(id)) payrollError(`Payroll row ${rowNumber}: duplicate employee.`);
    seen.add(id);
    if (row.slice(3).some(value => value !== "" && value != null)) payrollError(`Payroll row ${rowNumber}: invalid headers or extra columns.`);
    const overtime = String(row[1] ?? "").trim(), absence = String(row[2] ?? "").trim();
    if (!overtime && !absence) continue;
    const number = (text: string, max: number) => {
      if (!/^(0|[1-9]\d*)(\.\d{1,2})?$/.test(text) || Number(text) > max) {
        payrollError(`Payroll row ${rowNumber}: invalid monthly totals. Enter decimal overtime hours (0–744) and absence days (0–30), up to two decimal places. Both values are required.`);
      }
      return Number(text);
    };
    const existing = before.find(entry => entry.userId === id), profile = defaults[id];
    if (!existing && !profile) payrollError(`Payroll row ${rowNumber}: missing salary profile.`);
    const entry: PayrollEntry = {
      userId: id, salary: existing?.salary ?? profile!.salary, food: existing?.food ?? profile!.food,
      other: existing ? existing.other ?? "0.00" : profile!.other,
      days: existing?.days ?? [], calculationVersion: 2,
      monthlySummary: { overtimeHours: Math.round(number(overtime, 744)), absenceDays: Math.round(number(absence, 30)) },
    };
    if (!calculatePayroll(entry, month).ready) payrollError(`Payroll row ${rowNumber}: missing positive basic salary.`);
    imported.set(id, entry);
  }
  if (!imported.size) payrollError("Payroll worksheet is empty. Enter monthly totals.");
  const validated = validateEntries(month, [...imported.values()], allowed);
  // A preview owns a complete replacement snapshot, not a merge or a database delete.
  return validated;
}
