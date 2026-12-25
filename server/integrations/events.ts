import type { WebhookEventType } from "../../shared/notifications";
import { logSafeError } from "../utils/safe-error-log";
import type { Database } from "./common";
import { dispatchWebhookEvent } from "./webhooks";

let database: Database | null = null;

/** Set once at server start; until then (tests, scripts) events are dropped. */
export function setWebhookDatabase(db: Database | null) {
  database = db;
}

/**
 * Call only after the business change is committed. Delivery is a single
 * best-effort attempt in the background and never fails the caller.
 */
export function emitWebhookEvent(type: WebhookEventType, data: Record<string, unknown>) {
  if (database) void dispatchWebhookEvent(database, type, data).catch(error => { logSafeError(error); });
}
