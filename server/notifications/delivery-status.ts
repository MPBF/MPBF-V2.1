import type { Queryable } from "../integrations/common";
import { safeProviderErrorCode } from "./provider";

export async function applyDeliveryEvent(db: Queryable, providerId: string, status: string, code: string | null) {
  const predecessor: Record<string, string[]> = {
    sent: ["sending", "accepted", "unknown"],
    delivered: ["sending", "accepted", "sent", "unknown", "failed"],
    read: ["sending", "accepted", "sent", "delivered", "unknown", "failed"],
    failed: ["sending", "accepted", "sent", "unknown"],
  };
  if (!predecessor[status]) return;
  const safeCode = status === "failed" ? safeProviderErrorCode(code, "DELIVERY_FAILED") : null;
  await db.query(`UPDATE notification_messages SET status=$2,error_code=$3,retryable=$4,updated_at=clock_timestamp()
    WHERE provider_id=$1 AND status=ANY($5::text[])`, [providerId, status, safeCode,
    status === "failed", predecessor[status]]);
}
