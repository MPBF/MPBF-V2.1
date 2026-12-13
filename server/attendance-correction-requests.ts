import { createHash, randomUUID } from "node:crypto";
import { and, eq, gte, isNull, lt, sql } from "drizzle-orm";
import { administrative_requests, attendance_events, attendance_sessions, roles, users } from "@shared/schema";
import { NOTIFICATION_PERMISSIONS } from "../shared/notifications";
import { buildHrAttendanceDeepLink } from "../shared/internal-notifications";
import { isWarehouseOnlyAccount } from "../shared/warehouse-access";
import {
  resolveCorrectionTimes,
  riyadhLocalParts,
  type CorrectionAction,
  type CorrectionTimeEntry,
  type OriginalCorrectionEvent,
} from "../shared/attendance-correction-time";
import { db } from "./db";
import { correctAttendanceInTransaction } from "./hr-correction";
import { dayRange } from "./hr-report";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export const CORRECTION_ACTION_LABELS_AR: Record<CorrectionAction, string> = {
  check_in: "حضور",
  break_start: "بداية استراحة",
  break_end: "نهاية استراحة",
  check_out: "انصراف",
};

const MANAGER_APPROVER_PERMISSIONS = ["admin", "manage_attendance"] as const;

function parsePermissions(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  if (typeof value === "string") {
    try {
      return parsePermissions(JSON.parse(value));
    } catch {
      return [];
    }
  }
  return [];
}

function canReceiveInternalNotifications(status: string | null, permissions: string[]): boolean {
  return status === "active"
    && !isWarehouseOnlyAccount({ permissions })
    && NOTIFICATION_PERMISSIONS.some((grant) => permissions.includes(grant) || permissions.includes("*"));
}

function isAttendanceApprover(permissions: string[]): boolean {
  return MANAGER_APPROVER_PERMISSIONS.some((grant) => permissions.includes(grant));
}

async function insertInternalNotificationBatch(
  tx: Tx,
  options: {
    createdBy: number;
    recipientIds: number[];
    title: string;
    body: string;
    deepLink: string | null;
  },
) {
  const uniqueRecipients = [...new Set(options.recipientIds)].sort((a, b) => a - b);
  if (!uniqueRecipients.length) return 0;
  const batchId = randomUUID();
  const title = options.title.trim().slice(0, 160);
  const body = options.body.trim().slice(0, 4000);
  const deepLink = options.deepLink ? options.deepLink.slice(0, 100) : null;
  const fingerprint = createHash("sha256")
    .update(JSON.stringify({ batchId, uniqueRecipients, title, body, deepLink }))
    .digest("hex");

  await tx.execute(sql`
    INSERT INTO internal_notification_batches (id, created_by, fingerprint, recipient_count)
    VALUES (${batchId}::uuid, ${options.createdBy}, ${fingerprint}, ${uniqueRecipients.length})
  `);
  for (const recipientId of uniqueRecipients) {
    await tx.execute(sql`
      INSERT INTO internal_notifications (batch_id, user_id, title, body, deep_link)
      VALUES (${batchId}::uuid, ${recipientId}, ${title}, ${body}, ${deepLink})
      ON CONFLICT (batch_id, user_id) DO NOTHING
    `);
  }
  return uniqueRecipients.length;
}

export async function notifyManagersOfCorrectionRequest(
  tx: Tx,
  options: {
    requestId: number;
    requesterId: number;
    requesterName: string;
    correctionDate: string;
    correctionAction: CorrectionAction;
    correctionTime: string;
    details: string;
  },
) {
  const candidates = await tx
    .select({
      id: users.id,
      status: users.status,
      permissions: roles.permissions,
    })
    .from(users)
    .leftJoin(roles, eq(roles.id, users.role_id))
    .where(eq(users.status, "active"));

  const recipientIds = candidates
    .filter((row) => {
      const perms = parsePermissions(row.permissions);
      return canReceiveInternalNotifications(row.status, perms) && isAttendanceApprover(perms);
    })
    .map((row) => row.id);

  if (!recipientIds.length) return 0;

  const actionLabel = CORRECTION_ACTION_LABELS_AR[options.correctionAction] ?? options.correctionAction;
  const title = `طلب تصحيح حضور · ${options.requesterName}`;
  const summaryLine = `التاريخ: ${options.correctionDate} · العملية: ${actionLabel} · الوقت المطلوب: ${options.correctionTime}`;
  const trimmedDetails = options.details.trim();
  const body = trimmedDetails && trimmedDetails !== summaryLine
    ? `${summaryLine}\n${trimmedDetails}`
    : summaryLine;
  const deepLink = buildHrAttendanceDeepLink({
    date: options.correctionDate,
    userId: options.requesterId,
    correct: true,
    requestId: options.requestId,
  });

  return insertInternalNotificationBatch(tx, {
    createdBy: options.requesterId,
    recipientIds,
    title,
    body,
    deepLink,
  });
}

export async function notifyEmployeeOfCorrectionDecision(
  tx: Tx,
  options: {
    actorId: number;
    employeeId: number;
    status: "approved" | "rejected";
    correctionDate: string;
    correctionAction: CorrectionAction;
    correctionTime: string;
    response?: string | null;
  },
) {
  const [employee] = await tx
    .select({
      id: users.id,
      status: users.status,
      permissions: roles.permissions,
    })
    .from(users)
    .leftJoin(roles, eq(roles.id, users.role_id))
    .where(eq(users.id, options.employeeId))
    .limit(1);

  if (!employee) return 0;
  const perms = parsePermissions(employee.permissions);
  if (!canReceiveInternalNotifications(employee.status, perms)) return 0;

  const actionLabel = CORRECTION_ACTION_LABELS_AR[options.correctionAction] ?? options.correctionAction;
  const title = options.status === "approved"
    ? `تمت الموافقة على طلب تصحيح الحضور (${options.correctionDate})`
    : `تم رفض طلب تصحيح الحضور (${options.correctionDate})`;
  const baseBody = `العملية: ${actionLabel} · الوقت المطلوب: ${options.correctionTime}`;
  const note = options.response?.trim();
  const body = note ? `${baseBody}\nرد الإدارة: ${note}` : baseBody;

  return insertInternalNotificationBatch(tx, {
    createdBy: options.actorId,
    recipientIds: [employee.id],
    title,
    body,
    deepLink: "/my-dashboard",
  });
}

type CorrectionRequestRow = Pick<
  typeof administrative_requests.$inferSelect,
  "id" | "user_id" | "correction_date" | "correction_action" | "correction_time" | "correction_session_id" | "details"
>;

/**
 * Apply an approved employee attendance correction request inside the current transaction
 * using the standard audited attendance correction engine.
 */
export async function applyCorrectionRequestInTransaction(
  tx: Tx,
  request: CorrectionRequestRow,
  actorId: number,
  managerNote?: string | null,
) {
  const shiftDate = request.correction_date;
  const targetAction = request.correction_action as CorrectionAction | null;
  const targetTime = request.correction_time;
  if (!shiftDate || !targetAction || !targetTime) {
    throw Object.assign(new Error("بيانات طلب تصحيح الحضور غير مكتملة"), { status: 400 });
  }

  let session = null;
  if (request.correction_session_id != null) {
    const [byId] = await tx
      .select()
      .from(attendance_sessions)
      .where(and(
        eq(attendance_sessions.id, request.correction_session_id),
        eq(attendance_sessions.user_id, request.user_id),
        eq(attendance_sessions.shift_date, shiftDate),
      ))
      .limit(1);
    session = byId ?? null;
  }
  if (!session) {
    const [byDate] = await tx
      .select()
      .from(attendance_sessions)
      .where(and(
        eq(attendance_sessions.user_id, request.user_id),
        eq(attendance_sessions.shift_date, shiftDate),
      ))
      .limit(1);
    session = byDate ?? null;
  }

  const range = dayRange(shiftDate);
  const scope = and(
    eq(attendance_events.user_id, request.user_id),
    session
      ? eq(attendance_events.session_id, session.id)
      : and(
        isNull(attendance_events.session_id),
        gte(attendance_events.occurred_at, range.start),
        lt(attendance_events.occurred_at, range.end),
      ),
  );
  const current = await tx
    .select()
    .from(attendance_events)
    .where(scope)
    .orderBy(attendance_events.id);

  const actionCounts = new Map<string, number>();
  for (const ev of current) {
    actionCounts.set(ev.action, (actionCounts.get(ev.action) ?? 0) + 1);
  }
  if ([...actionCounts.values()].some((count) => count > 1)) {
    throw Object.assign(
      new Error("يحتوي هذا السجل على حركات مكررة؛ افتح سجل اليوم لمعالجته يدويًا"),
      { status: 409 },
    );
  }

  const originals: OriginalCorrectionEvent[] = current.map((ev) => ({
    id: ev.id,
    action: ev.action as CorrectionAction,
    occurred_at: ev.occurred_at.toISOString(),
  }));

  const entries: CorrectionTimeEntry[] = originals.map((ev) => ({
    id: ev.id,
    action: ev.action,
    time: ev.action === targetAction ? targetTime : riyadhLocalParts(ev.occurred_at).time,
  }));

  if (!entries.some((entry) => entry.action === targetAction)) {
    entries.push({ action: targetAction, time: targetTime });
  }

  const resolved = resolveCorrectionTimes(entries, shiftDate, originals);
  const eventsPayload = entries.map((entry) => ({
    ...(entry.id ? { id: entry.id } : {}),
    action: entry.action,
    occurred_at: resolved[entry.action]!,
  }));

  const actionLabel = CORRECTION_ACTION_LABELS_AR[targetAction] ?? targetAction;
  const reasonParts = [`موافقة على طلب التصحيح #${request.id} (${actionLabel} ← ${targetTime})`];
  if (managerNote?.trim()) reasonParts.push(managerNote.trim());
  const reason = reasonParts.join(" · ").slice(0, 1000);

  return correctAttendanceInTransaction(
    tx,
    {
      session_id: session?.id ?? null,
      user_id: request.user_id,
      shift_date: shiftDate,
      reason,
      expected_events: current.map((ev) => ({
        id: ev.id,
        updated_at: ev.updated_at.toISOString(),
      })),
      events: eventsPayload,
    },
    actorId,
    false,
    "manual",
  );
}
