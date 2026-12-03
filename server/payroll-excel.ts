import ExcelJS from "exceljs";
import { Worker } from "node:worker_threads";
import type { PayrollEmployee, PayrollEntry, SalaryProfile } from "@shared/payroll";
import { calculatePayroll, payrollError, validateEntries } from "./payroll-engine";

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
    ["الإضافي = الأساسي ÷ 30 ÷ 8 × ساعات الإضافي × 1.5."],
    ["خصم الغياب = (الأساسي + بدل الطعام + البدلات الأخرى) ÷ 30 × أيام الغياب."],
    ["Overtime = basic / 30 / 8 × overtime hours × 1.5. Absence = (basic + all allowances) / 30 × absence days."],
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
      monthlySummary: { overtimeHours: number(overtime, 744), absenceDays: number(absence, 30) },
    };
    if (!calculatePayroll(entry, month).ready) payrollError(`Payroll row ${rowNumber}: missing positive basic salary.`);
    imported.set(id, entry);
  }
  if (!imported.size) payrollError("Payroll worksheet is empty. Enter monthly totals.");
  const validated = validateEntries(month, [...imported.values()], allowed);
  // A preview owns a complete replacement snapshot, not a merge or a database delete.
  return validated;
}
