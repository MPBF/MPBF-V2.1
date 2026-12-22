import type { ErrorRequestHandler } from "express";

import { logSafeError } from "../utils/safe-error-log";

const CHECK_CONSTRAINT_MESSAGES: Record<string, { message: string; message_en: string }> = {
  tax_number_length: {
    message: "الرقم الضريبي يجب أن يتكون من 10 إلى 20 رقماً فقط",
    message_en: "Tax number must contain 10 to 20 digits only.",
  },
  unified_number_format: {
    message: "الرقم الموحد يجب أن يتكون من 10 أرقام ويبدأ بالرقم 7",
    message_en: "Unified number must be 10 digits starting with 7.",
  },
};

function ownProp(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object") return undefined;
  try {
    return Object.getOwnPropertyDescriptor(value, key)?.value;
  } catch {
    return undefined;
  }
}

export const apiErrorHandler: ErrorRequestHandler = (error: unknown, req, res, _next) => {
  const name = ownProp(error, "name");
  const cause = ownProp(error, "cause");
  const code = ownProp(error, "code") ?? ownProp(cause, "code");
  const constraint = ownProp(error, "constraint") ?? ownProp(cause, "constraint");
  const explicitStatus = Number(ownProp(error, "status"));
  const resolvedStatus = name === "ZodError"
    ? 400
    : code === "P0011"
      ? 409
      : code === "23514"
        ? 400
        : explicitStatus || 500;

  if (resolvedStatus >= 500) {
    const traceId = logSafeError(error);
    if (res.headersSent) return;
    res.setHeader("X-Error-Trace-Id", traceId);
  } else if (res.headersSent) {
    return;
  }

  if (name === "ZodError") {
    return res.status(400).json({
      message: "البيانات المدخلة غير صالحة",
      details: ownProp(error, "issues"),
    });
  }
  if (code === "P0011") {
    return res.status(409).json({
      message: "لا يمكن تعديل خطة أو حالة أمر بدأ تنفيذه أو حذف سجلاته؛ استخدم إجراءات الإنتاج",
      message_en: "A started production plan cannot be edited or deleted. Use the production actions.",
    });
  }
  if (code === "23514") {
    const matched = typeof constraint === "string" ? CHECK_CONSTRAINT_MESSAGES[constraint] : undefined;
    return res.status(400).json(matched ?? {
      message: "بعض القيم المدخلة لا تطابق شروط البيانات المسموح بها",
      message_en: "Some entered values do not satisfy the allowed data constraints.",
    });
  }
  if (resolvedStatus === 413) {
    const limit = /^\/api\/(?:orders|customer-products)(?:\/|\?|$)/.test(req.originalUrl) ? "16 ميجابايت" : "10 ميجابايت";
    return res.status(413).json({ message: `حجم البيانات أكبر من الحد المسموح به (${limit})` });
  }
  res.status(resolvedStatus).json({
    message: resolvedStatus === 500 ? "حدث خطأ داخلي" : String((error as Error)?.message || error),
    ...(typeof code === "string" && code ? { code } : {}),
  });
};
