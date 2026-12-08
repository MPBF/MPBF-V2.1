import {
  administrative_requests,
  internal_messages,
  user_violations,
  users,
} from "@shared/schema";
import { aliasedTable, and, desc, eq, isNull, ne, or, sql } from "drizzle-orm";
import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";

import { requireAuth, requirePermission } from "./auth";
import { db } from "./db";
import { requestInput, reviewInput } from "./self-service-inputs";

const router = Router();
const admin = requirePermission("admin");

function httpError(message: string, status: number, code?: string) {
  return Object.assign(new Error(message), { status, code });
}

function handle(
  fn: (req: Request, res: Response) => Promise<unknown>,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res)).catch(next);
  };
}

const idParam = z.string().regex(/^[1-9]\d*$/, "المعرّف غير صالح")
  .transform(Number).refine(Number.isSafeInteger, "المعرّف غير صالح");
const messageInput = z.object({
  recipient_id: z.number().int().positive(),
  body: z.string().trim().min(1, "محتوى الرسالة مطلوب").max(4000, "الرسالة طويلة جدًا"),
  reply_to_id: z.number().int().positive().optional(),
}).strict();
const violationInput = z.object({
  user_id: z.number().int().positive(),
  title: z.string().trim().min(1).max(200),
  details: z.string().trim().min(1).max(10000),
}).strict();

router.use(requireAuth);

router.get("/recipients", handle(async (req, res) => {
  const recipients = await db.select({
    id: users.id,
    display_name: users.display_name,
    display_name_ar: users.display_name_ar,
  })
    .from(users)
    .where(and(eq(users.status, "active"), ne(users.id, req.user!.id)))
    .orderBy(users.display_name_ar, users.display_name, users.id);
  res.json(recipients);
}));

router.get("/messages", handle(async (req, res) => {
  const userId = req.user!.id;
  const sender = aliasedTable(users, "message_sender");
  const recipient = aliasedTable(users, "message_recipient");
  const rows = await db.select({
    id: internal_messages.id,
    sender_id: internal_messages.sender_id,
    recipient_id: internal_messages.recipient_id,
    sender_name: sql<string>`COALESCE(${sender.display_name_ar}, ${sender.display_name}, ${sender.username}, 'مستخدم')`,
    recipient_name: sql<string>`COALESCE(${recipient.display_name_ar}, ${recipient.display_name}, ${recipient.username}, 'مستخدم')`,
    body: internal_messages.body,
    reply_to_id: internal_messages.reply_to_id,
    created_at: internal_messages.created_at,
    read_at: internal_messages.read_at,
  })
    .from(internal_messages)
    .innerJoin(sender, eq(internal_messages.sender_id, sender.id))
    .innerJoin(recipient, eq(internal_messages.recipient_id, recipient.id))
    .where(or(
      eq(internal_messages.sender_id, userId),
      eq(internal_messages.recipient_id, userId),
    ))
    .orderBy(desc(internal_messages.created_at), desc(internal_messages.id))
    .limit(200);
  res.json(rows);
}));

router.post("/messages", handle(async (req, res) => {
  const input = messageInput.parse(req.body);
  const senderId = req.user!.id;
  if (input.recipient_id === senderId) {
    throw httpError("لا يمكن إرسال رسالة إلى حسابك", 400);
  }
  const recipient = await db.select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, input.recipient_id), eq(users.status, "active")))
    .limit(1);
  if (!recipient[0]) throw httpError("المستخدم المستلِم غير موجود أو غير نشط", 404);
  if (input.reply_to_id) {
    const parent = await db.select({
      sender_id: internal_messages.sender_id,
      recipient_id: internal_messages.recipient_id,
    })
      .from(internal_messages)
      .where(eq(internal_messages.id, input.reply_to_id))
      .limit(1);
    const message = parent[0];
    const samePair = message && (
      (message.sender_id === senderId && message.recipient_id === input.recipient_id) ||
      (message.sender_id === input.recipient_id && message.recipient_id === senderId)
    );
    if (!samePair) throw httpError("لا يمكن الرد إلا على رسالة بين هذين المستخدمين", 400);
  }
  const [created] = await db.insert(internal_messages).values({
    sender_id: senderId,
    recipient_id: input.recipient_id,
    body: input.body,
    reply_to_id: input.reply_to_id ?? null,
  }).returning({
    id: internal_messages.id,
    sender_id: internal_messages.sender_id,
    recipient_id: internal_messages.recipient_id,
    body: internal_messages.body,
    reply_to_id: internal_messages.reply_to_id,
    created_at: internal_messages.created_at,
    read_at: internal_messages.read_at,
  });
  res.status(201).json(created);
}));

router.post("/messages/:id/read", handle(async (req, res) => {
  const id = idParam.parse(req.params.id);
  const recipientId = req.user!.id;
  const [updated] = await db.update(internal_messages)
    .set({ read_at: new Date() })
    .where(and(
      eq(internal_messages.id, id),
      eq(internal_messages.recipient_id, recipientId),
      sql`${internal_messages.read_at} IS NULL`,
    ))
    .returning({ id: internal_messages.id });
  if (!updated) {
    const ownMessage = await db.select({ id: internal_messages.id })
      .from(internal_messages)
      .where(and(eq(internal_messages.id, id), eq(internal_messages.recipient_id, recipientId)))
      .limit(1);
    if (!ownMessage[0]) throw httpError("الرسالة غير موجودة", 404);
  }
  res.json({ success: true });
}));

router.get("/requests", handle(async (req, res) => {
  const rows = await db.select({
    id: administrative_requests.id,
    type: administrative_requests.type,
    title: administrative_requests.title,
    details: administrative_requests.details,
    leave_start_date: administrative_requests.leave_start_date,
    leave_end_date: administrative_requests.leave_end_date,
    status: administrative_requests.status,
    response: administrative_requests.response,
    created_at: administrative_requests.created_at,
    responded_at: administrative_requests.responded_at,
  })
    .from(administrative_requests)
    .where(eq(administrative_requests.user_id, req.user!.id))
    .orderBy(desc(administrative_requests.created_at), desc(administrative_requests.id))
    .limit(200);
  res.json(rows);
}));

router.post("/requests", handle(async (req, res) => {
  const input = requestInput.parse(req.body);
  const [created] = await db.insert(administrative_requests).values({
    user_id: req.user!.id,
    ...input,
  }).returning({
    id: administrative_requests.id,
    type: administrative_requests.type,
    title: administrative_requests.title,
    details: administrative_requests.details,
    leave_start_date: administrative_requests.leave_start_date,
    leave_end_date: administrative_requests.leave_end_date,
    status: administrative_requests.status,
    response: administrative_requests.response,
    created_at: administrative_requests.created_at,
    responded_at: administrative_requests.responded_at,
  });
  res.status(201).json(created);
}));

router.get("/violations", handle(async (req, res) => {
  const rows = await db.select({
    id: user_violations.id,
    title: user_violations.title,
    details: user_violations.details,
    created_at: user_violations.created_at,
    acknowledged_at: user_violations.acknowledged_at,
  })
    .from(user_violations)
    .where(eq(user_violations.user_id, req.user!.id))
    .orderBy(desc(user_violations.created_at), desc(user_violations.id))
    .limit(200);
  res.json(rows);
}));

router.post("/violations/:id/ack", handle(async (req, res) => {
  const id = idParam.parse(req.params.id);
  const userId = req.user!.id;
  const [updated] = await db.update(user_violations)
    .set({ acknowledged_at: new Date() })
    .where(and(
      eq(user_violations.id, id),
      eq(user_violations.user_id, userId),
      sql`${user_violations.acknowledged_at} IS NULL`,
    ))
    .returning({ id: user_violations.id });
  if (!updated) {
    const ownViolation = await db.select({ id: user_violations.id })
      .from(user_violations)
      .where(and(eq(user_violations.id, id), eq(user_violations.user_id, userId)))
      .limit(1);
    if (!ownViolation[0]) throw httpError("المخالفة غير موجودة", 404);
  }
  res.json({ success: true });
}));

router.get("/admin/requests", admin, handle(async (req, res) => {
  const rows = await db.select({
    id: administrative_requests.id,
    user_id: administrative_requests.user_id,
    user_name: sql<string>`COALESCE(${users.display_name_ar}, ${users.display_name}, ${users.username}, 'مستخدم')`,
    type: administrative_requests.type,
    title: administrative_requests.title,
    details: administrative_requests.details,
    leave_start_date: administrative_requests.leave_start_date,
    leave_end_date: administrative_requests.leave_end_date,
    status: administrative_requests.status,
    response: administrative_requests.response,
    created_at: administrative_requests.created_at,
    responded_at: administrative_requests.responded_at,
  })
    .from(administrative_requests)
    .innerJoin(users, eq(administrative_requests.user_id, users.id))
    .where(req.query.missing_leave_dates === "1" ? and(
      eq(administrative_requests.type, "leave"),
      eq(administrative_requests.status, "approved"),
      or(isNull(administrative_requests.leave_start_date), isNull(administrative_requests.leave_end_date)),
    ) : undefined)
    .orderBy(desc(administrative_requests.created_at), desc(administrative_requests.id))
    .limit(500);
  res.json(rows);
}));

router.patch("/admin/requests/:id", admin, handle(async (req, res) => {
  const id = idParam.parse(req.params.id);
  const input = reviewInput.parse(req.body);
  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(administrative_requests)
      .where(eq(administrative_requests.id, id)).limit(1).for("update");
    if (!existing) throw httpError("الطلب غير موجود", 404);
    const datesProvided = input.leave_start_date !== undefined;
    if (datesProvided && existing.type !== "leave") throw httpError("تواريخ الإجازة متاحة لطلبات الإجازة فقط", 400);
    const start = input.leave_start_date ?? existing.leave_start_date;
    const end = input.leave_end_date ?? existing.leave_end_date;
    if (input.status === "approved" && existing.type === "leave" && (!start || !end || start > end)) {
      throw httpError("تاريخ بداية ونهاية الإجازة مطلوبان", 400);
    }
    const [row] = await tx.update(administrative_requests).set({
      ...(input.status ? { status: input.status, response: input.response || null, responded_at: new Date() } : {}),
      ...(datesProvided ? { leave_start_date: start, leave_end_date: end } : {}),
    }).where(eq(administrative_requests.id, id)).returning({
      id: administrative_requests.id,
      user_id: administrative_requests.user_id,
      status: administrative_requests.status,
      response: administrative_requests.response,
      responded_at: administrative_requests.responded_at,
      leave_start_date: administrative_requests.leave_start_date,
      leave_end_date: administrative_requests.leave_end_date,
    });
    return row;
  });
  res.json(updated);
}));

router.get("/admin/violations", admin, handle(async (_req, res) => {
  const rows = await db.select({
    id: user_violations.id,
    user_id: user_violations.user_id,
    user_name: sql<string>`COALESCE(${users.display_name_ar}, ${users.display_name}, ${users.username}, 'مستخدم')`,
    title: user_violations.title,
    details: user_violations.details,
    created_at: user_violations.created_at,
    acknowledged_at: user_violations.acknowledged_at,
  })
    .from(user_violations)
    .innerJoin(users, eq(user_violations.user_id, users.id))
    .orderBy(desc(user_violations.created_at), desc(user_violations.id))
    .limit(500);
  res.json(rows);
}));

router.post("/admin/violations", admin, handle(async (req, res) => {
  const input = violationInput.parse(req.body);
  const user = await db.select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, input.user_id), eq(users.status, "active")))
    .limit(1);
  if (!user[0]) throw httpError("المستخدم المحدد غير موجود أو غير نشط", 404);
  const [created] = await db.insert(user_violations).values(input).returning({
    id: user_violations.id,
    user_id: user_violations.user_id,
    title: user_violations.title,
    details: user_violations.details,
    created_at: user_violations.created_at,
    acknowledged_at: user_violations.acknowledged_at,
  });
  res.status(201).json(created);
}));

export default router;
