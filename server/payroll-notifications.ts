import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { roles, users } from "@shared/schema";
import { NOTIFICATION_PERMISSIONS } from "../shared/notifications";
import { isWarehouseOnlyAccount } from "../shared/warehouse-access";
import type { db } from "./db";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const MAX_BATCH_RECIPIENTS = 5000;
const PAYSLIP_DEEP_LINK = "/my-dashboard";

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

export function formatArabicPayrollMonth(month: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return month;
  const year = Number(match[1]);
  const monthNumber = Number(match[2]);
  if (!Number.isInteger(year) || monthNumber < 1 || monthNumber > 12) return month;
  return new Intl.DateTimeFormat("ar-SA-u-nu-latn", {
    month: "long",
    year: "numeric",
    calendar: "gregory",
    timeZone: "Asia/Riyadh",
  }).format(new Date(Date.UTC(year, monthNumber - 1, 15, 9)));
}

/**
 * Build a strictly non-financial internal notification for an approved monthly payroll.
 * Never accepts or embeds salaries, allowances, overtime, deductions, or net amounts.
 */
export function buildPayrollApprovedNotification(month: string): {
  title: string;
  body: string;
  deepLink: string;
} {
  const label = formatArabicPayrollMonth(month);
  return {
    title: `قسيمة راتب ${label} متاحة الآن`.slice(0, 160),
    body: `تم اعتماد مسير رواتب شهر ${label} (${month}) وأصبحت قسيمة راتبك متاحة للعرض والطباعة في لوحة المستخدم.`,
    deepLink: PAYSLIP_DEEP_LINK,
  };
}

/**
 * Send internal notifications inside the payroll approval transaction to active,
 * attendance-visible, notification-eligible employees included in the approved month.
 */
export async function notifyEmployeesOfApprovedPayroll(
  tx: Tx,
  options: {
    actorId: number;
    month: string;
    revision: number;
    employeeIds: number[];
  },
): Promise<number> {
  const uniqueIds = [...new Set(options.employeeIds)]
    .filter((id) => Number.isInteger(id) && id > 0)
    .sort((a, b) => a - b);
  if (!uniqueIds.length) return 0;

  const candidates = await tx
    .select({
      id: users.id,
      status: users.status,
      isSystemUser: users.is_system_user,
      permissions: roles.permissions,
    })
    .from(users)
    .leftJoin(roles, eq(roles.id, users.role_id))
    .where(and(
      inArray(users.id, uniqueIds),
      eq(users.status, "active"),
      eq(users.include_in_attendance, true),
    ));

  const recipientIds = candidates
    .filter((row) => {
      if (row.isSystemUser) return false;
      const permissions = parsePermissions(row.permissions);
      return canReceiveInternalNotifications(row.status, permissions);
    })
    .map((row) => row.id)
    .sort((a, b) => a - b);

  if (!recipientIds.length) return 0;

  const { title, body, deepLink } = buildPayrollApprovedNotification(options.month);
  let delivered = 0;

  for (let offset = 0; offset < recipientIds.length; offset += MAX_BATCH_RECIPIENTS) {
    const chunk = recipientIds.slice(offset, offset + MAX_BATCH_RECIPIENTS);
    const batchId = randomUUID();
    const fingerprint = createHash("sha256")
      .update(JSON.stringify({
        kind: "payroll_approved",
        month: options.month,
        revision: options.revision,
        batchId,
        recipients: chunk,
        title,
        body,
        deepLink,
      }))
      .digest("hex");

    await tx.execute(sql`
      INSERT INTO internal_notification_batches (id, created_by, fingerprint, recipient_count)
      VALUES (${batchId}::uuid, ${options.actorId}, ${fingerprint}, ${chunk.length})
    `);
    for (const recipientId of chunk) {
      await tx.execute(sql`
        INSERT INTO internal_notifications (batch_id, user_id, title, body, deep_link)
        VALUES (${batchId}::uuid, ${recipientId}, ${title}, ${body}, ${deepLink})
        ON CONFLICT (batch_id, user_id) DO NOTHING
      `);
    }
    delivered += chunk.length;
  }

  return delivered;
}
