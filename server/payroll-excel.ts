import ExcelJS from "exceljs";
import { Worker } from "node:worker_threads";
import type { PayrollEmployee, PayrollEntry, SalaryProfile } from "@shared/payroll";
import { monthDays, payrollError, validateEntries } from "./payroll-engine";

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
        for(const name of ["Employees","Days"]) {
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

export async function createPayrollTemplate(month: string, employees: PayrollEmployee[], entries: PayrollEntry[], defaults: Record<string, SalaryProfile> = {}) {
  const book = new ExcelJS.Workbook();
  book.creator = "Modern Plastic Bag Factory";
  const help = book.addWorksheet("Instructions");
  [
    ["مصنع أكياس البلاستيك الحديث | Modern Plastic Bag Factory"],
    ["مسير الرواتب الشهري | Monthly payroll", month],
    ["Employees: UserId, Name, BasicSalary, FoodAllowance, OtherAllowance. One row per employee; decimal money, no formulas."],
    ["Days: UserId, Date (YYYY-MM-DD), NetHours (HH:mm), Status, Note. One row per employee/date."],
    ["Status: worked / absent / paid_leave / unpaid_leave / rest / pending"],
    ["Pending: blank hours; all non-work statuses: 00:00. Worked: verified net hours excluding breaks."],
    ["Salary / 30 / 8; overtime above 8 hours per day at 1.5. Food and other allowances are fixed."],
    ["الأساسي ÷ 30 ÷ 8؛ الإضافي اليومي × 1.5، وتخصم ساعات النقص من الأساسي فقط. بدلا الطعام والبدلات الأخرى ثابتة."],
    ["الموظفون: صف واحد لكل موظف. الأيام: صف لكل تاريخ. الساعات الصافية HH:mm بعد الاستراحة."],
    ["الإجازة المعتمدة تحتاج تحديد paid_leave أو unpaid_leave. pending تعني بحاجة للمراجعة."],
    ["New import overwrites only listed employee/date values after preview and confirmation."],
    ["Complete all dates before treating an employee total as ready; do not infer missing hours."],
  ].forEach(row => help.addRow(row));
  help.getColumn(1).width = 110;
  const employeeSheet = book.addWorksheet("Employees");
  employeeSheet.addRow(["UserId", "Name", "BasicSalary", "FoodAllowance", "OtherAllowance"]);
  const daySheet = book.addWorksheet("Days");
  daySheet.addRow(["UserId", "Date", "NetHours", "Status", "Note"]);
  for (const employee of employees) {
    const entry = entries.find(row => row.userId === employee.id) ?? defaults[employee.id];
    employeeSheet.addRow([employee.id, employee.nameAr || employee.nameEn || employee.username || employee.id,
      entry?.salary ?? "0.00", entry?.food ?? "0.00", entry?.other ?? "0.00"]);
    for (const date of monthDays(month)) {
      const day = entries.find(row => row.userId === employee.id)?.days.find(day => day.date === date);
      const minutes = day?.minutes;
      const hours = minutes == null ? "" : `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
      daySheet.addRow([employee.id, date, hours, day?.status ?? "pending", day?.note ?? ""]);
    }
  }
  for (const sheet of [employeeSheet, daySheet]) {
    sheet.views = [{ state: "frozen", ySplit: 1 }];
    sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF12645E" } };
    sheet.columns.forEach(column => { column.width = 24; column.numFmt = "@"; });
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}

export async function parsePayrollWorkbook(buffer: Buffer, month: string, allowed: Set<number>, before: PayrollEntry[], defaults: Record<string, SalaryProfile> = {}) {
  const rows = await workbookRows(buffer);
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
      days: [] });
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
  return before.filter(entry => !imported.has(entry.userId)).concat(validated.map(entry => {
    const old = before.find(prev => prev.userId === entry.userId);
    return { ...entry, days: (old?.days ?? []).filter(day => !entry.days.some(next => next.date === day.date)).concat(entry.days) };
  }));
}
