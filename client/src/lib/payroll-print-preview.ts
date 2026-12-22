/** Open during the user's click, before any asynchronous report request. */
export function openPayrollPrintPreview(language: "ar" | "en"): Window {
  const target = window.open("about:blank", "_blank");
  if (!target) {
    throw new Error(language === "ar"
      ? "تعذر فتح المعاينة. اسمح بالنوافذ المنبثقة لهذا الموقع ثم حاول مجددًا."
      : "Could not open preview. Allow pop-ups for this site and try again.");
  }
  target.opener = null;
  target.document.documentElement.lang = language;
  target.document.documentElement.dir = language === "ar" ? "rtl" : "ltr";
  target.document.title = language === "ar" ? "معاينة مسير الرواتب" : "Payroll preview";
  const message = target.document.createElement("p");
  message.textContent = language === "ar" ? "جارٍ تجهيز معاينة المسير المحفوظ…" : "Preparing saved payroll preview…";
  message.setAttribute("role", "status");
  message.style.cssText = "padding:24px;font:16px sans-serif";
  target.document.body.append(message);
  return target;
}
