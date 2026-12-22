/** Keep payroll error text usable without exposing raw database/provider errors. */
export function arabicPayrollError(message: string) {
  const at = message.match(/(\d{4}-\d{2}-\d{2})/)?.[1];
  const employee = message.match(/(?:ID: |required: |date: )(\d+)/)?.[1];
  const row = message.match(/row (\d+)/)?.[1];
  const suffix = [employee ? `الموظف ${employee}` : "", at, row ? `الصف ${row}` : ""].filter(Boolean).join(" · ");
  const rules: [RegExp, string][] = [
    [/Recalculate payroll using Article 107/i, "أعد حساب المسير وفق المادة 107 قبل الاعتماد."],
    [/Factory payroll configuration/i, "ثوابت الرواتب في إعدادات المصنع مفقودة أو غير صالحة. راجع ساعات الأساس وعلاوة الإضافي."],
    [/Employee attendance visibility changed/i, "تغير خيار ظهور أحد الموظفين في الحضور. حدّث المسير وأنشئ معاينة جديدة قبل الحفظ."],
    [/Saved payroll revision was not found/i, "المراجعة المحفوظة غير موجودة للشهر المختار."],
    [/Invalid payroll review pagination/i, "معاملات ترقيم صفحات المراجعات غير صالحة."],
    [/Invalid payroll review action filter/i, "نوع إجراء التصفية في سجل المراجعات غير صالح."],
    [/invalid monthly totals/i, "أدخل مجموع ساعات الإضافي من 0 إلى 744 ومجموع أيام الغياب من 0 إلى 30 بأرقام عشرية حتى منزلتين؛ أدخل صفرًا بدل ترك أحد الحقلين فارغًا."],
    [/missing salary profile|missing positive basic salary/i, "سجّل راتبًا أساسيًا موجبًا للموظف في رواتب المستخدمين، أو صحّح راتبه في المسير، ثم أعد المعاينة."],
    [/Invalid monthly payroll summary/i, "إجماليات المسير غير صالحة. تحقق من الراتب وساعات الإضافي وأيام الغياب."],
    [/Factory logo/i, "شعار المصنع غير متاح بصيغة PNG أو JPEG. حدّث الشعار في إعدادات المصنع ثم أعد التنزيل."],
    [/locked/i, "المسير معتمد ومقفل. تلزم إعادة فتح مصرح بها قبل التعديل."],
    [/incomplete/i, "المسير غير مكتمل. عالج الأيام المعلقة وأدخل راتبًا أساسيًا موجبًا لكل موظف."],
    [/payroll policy approval is required/i, "اعتماد هذه المسودة بانتظار اعتماد سياسة الرواتب."],
    [/not approved/i, "المسير غير معتمد؛ لا يمكن إعادة فتحه."],
    [/changed/i, "تغير المسير منذ تحميله. حدّث الشهر ثم راجع التغييرات مجددًا."],
    [/expired/i, "انتهت صلاحية المعاينة. أنشئ معاينة جديدة قبل الحفظ."],
    [/Preview was not found/i, "المعاينة غير موجودة أو لا تخص المستخدم الحالي."],
    [/note is required/i, "أضف ملاحظة توضح مراجعة بيانات اليوم."],
    [/unknown employee|missing from Employees/i, "معرف الموظف غير معروف أو غير مدرج في ورقة الموظفين."],
    [/duplicate/i, "يوجد تكرار للموظف أو التاريخ. أصلح التكرار قبل الاستيراد."],
    [/out-of-month|Invalid payroll month/i, "الشهر أو تاريخ السجل غير صالح أو خارج الشهر المختار."],
    [/headers|Missing worksheet/i, "أسماء أوراق Excel أو أعمدتها غير صحيحة. استخدم النموذج الجاهز."],
    [/minutes|net hours|HH:mm/i, "ساعات العمل غير صالحة. استخدم ساعة:دقيقة وفق حالة اليوم."],
    [/formula|hyperlink|rich cell/i, "لا يسمح بصيغ Excel أو الروابط أو الخلايا المركبة. استخدم قيمًا مباشرة."],
    [/too large|exceeds|too many|3 MiB/i, "حجم ملف Excel أو عدد صفوفه يتجاوز الحد المسموح؛ الحد الأقصى للرفع 3 ميجابايت."],
    [/timed out/i, "استغرق فحص Excel وقتًا طويلًا. جرّب ملفًا أصغر."],
    [/empty/i, "ورقة الموظفين فارغة. أضف بيانات الموظفين أولًا."],
    [/XLSX|archive|directory|Excel parser/i, "ملف Excel غير صالح. ارفع ملف XLSX مطابقًا للنموذج."],
    [/Invalid payroll data/i, "بيانات المسير غير صالحة. تحقق من الراتب وبدل الطعام وحالة اليوم ودقائق العمل."],
  ];
  return `${rules.find(([pattern]) => pattern.test(message))?.[1] ?? "تعذر تنفيذ الطلب. راجع البيانات ثم أعد المحاولة."}${suffix ? ` (${suffix})` : ""}`;
}
