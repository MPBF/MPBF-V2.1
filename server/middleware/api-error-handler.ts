import type { ErrorRequestHandler } from "express";

import { logSafeError } from "../utils/safe-error-log";

export const apiErrorHandler: ErrorRequestHandler = (error: unknown, req, res, _next) => {
  const traceId = logSafeError(error);
  if (res.headersSent) return;
  res.setHeader("X-Error-Trace-Id", traceId);
  if ((error as { name?: string })?.name === "ZodError") {
    return res.status(400).json({
      message: "البيانات المدخلة غير صالحة",
      details: (error as { issues?: unknown }).issues,
    });
  }
  const status = Number((error as { status?: number })?.status) || 500;
  const code = (error as { code?: unknown; cause?: { code?: unknown } })?.code
    ?? (error as { cause?: { code?: unknown } })?.cause?.code;
  if (code === "P0011") return res.status(409).json({
    message: "لا يمكن تعديل خطة أو حالة أمر بدأ تنفيذه أو حذف سجلاته؛ استخدم إجراءات الإنتاج",
    message_en: "A started production plan cannot be edited or deleted. Use the production actions.",
  });
  if (status === 413) {
    const limit = /^\/api\/(?:orders|customer-products)(?:\/|\?|$)/.test(req.originalUrl) ? "16 ميجابايت" : "10 ميجابايت";
    return res.status(413).json({ message: `حجم البيانات أكبر من الحد المسموح به (${limit})` });
  }
  res.status(status).json({
    message: status === 500 ? "حدث خطأ داخلي" : String((error as Error)?.message || error),
    ...(typeof code === "string" && code ? { code } : {}),
  });
};
