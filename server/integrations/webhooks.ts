import type { WebhookEventType } from "../../shared/notifications";
import type { Database } from "./common";
import { assertSafeOutboundUrl, decryptCredential, signWebhookPayload } from "./security";

export type WebhookDeliveryResult = {
  success: boolean;
  status_code: number | null;
  duration_ms: number;
  response_snippet: string | null;
};

export async function deliverWebhookOnce(
  db: Database,
  webhook: {
    id: string;
    target_url: string;
    signing_secret_ciphertext: string | null;
    custom_headers: Record<string, string> | null;
  },
  eventType: WebhookEventType,
  data: Record<string, unknown>,
): Promise<WebhookDeliveryResult> {
  const safeUrl = await assertSafeOutboundUrl(webhook.target_url);
  const startedAt = Date.now();
  const timestamp = new Date().toISOString();
  const payloadObj = {
    event: eventType,
    timestamp,
    source: "mpbf-erp",
    environment: process.env.NODE_ENV === "production" ? "production" : "development",
    data,
  };
  const body = JSON.stringify(payloadObj);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": "MPBF-Webhook/2.0",
    "X-MPBF-Event": eventType,
    "X-MPBF-Timestamp": timestamp,
  };
  if (webhook.custom_headers && typeof webhook.custom_headers === "object") {
    for (const [k, v] of Object.entries(webhook.custom_headers)) {
      if (/^[A-Za-z0-9-]+$/.test(k) && typeof v === "string" && k.toLowerCase() !== "host") {
        headers[k] = v.slice(0, 500);
      }
    }
  }
  if (webhook.signing_secret_ciphertext) {
    const secret = decryptCredential(webhook.signing_secret_ciphertext, `webhook:${webhook.id}`);
    headers["X-MPBF-Signature"] = signWebhookPayload(body, secret, timestamp);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  let statusCode: number | null = null;
  let success = false;
  let snippet: string | null = null;

  try {
    const response = await fetch(safeUrl.toString(), {
      method: "POST",
      headers,
      body,
      redirect: "error",
      signal: controller.signal,
    });
    statusCode = response.status;
    success = response.ok;
    const text = await response.text().catch(() => "");
    snippet = text.replace(/\s+/g, " ").trim().slice(0, 280) || `HTTP ${response.status}`;
  } catch (error) {
    snippet = (error instanceof Error ? error.message : "Network error").slice(0, 280);
  } finally {
    clearTimeout(timer);
  }

  const durationMs = Date.now() - startedAt;
  await db.query(
    `INSERT INTO integration_webhook_deliveries (webhook_id, event_type, status_code, success, duration_ms, response_snippet)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [webhook.id, eventType, statusCode, success, durationMs, snippet],
  );
  await db.query(
    `UPDATE integration_webhooks
     SET last_triggered_at = clock_timestamp(),
         last_status_code = $2,
         last_error = $3,
         updated_at = clock_timestamp()
     WHERE id = $1`,
    [webhook.id, statusCode, success ? null : (snippet || "Delivery failed").slice(0, 240)],
  );

  return { success, status_code: statusCode, duration_ms: durationMs, response_snippet: snippet };
}

export async function dispatchWebhookEvent(
  db: Database,
  eventType: WebhookEventType,
  data: Record<string, unknown>,
): Promise<void> {
  const { rows } = await db.query(
    `SELECT id, target_url, signing_secret_ciphertext, custom_headers
     FROM integration_webhooks
     WHERE enabled = true AND $1 = ANY(events)`,
    [eventType],
  );
  await Promise.allSettled(
    rows.map((row) => deliverWebhookOnce(db, row, eventType, data)),
  );
}
