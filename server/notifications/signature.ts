import { createHmac } from "node:crypto";
import { safeEqual } from "../integrations/security";

export function verifyWebhookSignature(body: Buffer, signature: string, secret: string) {
  if (!/^sha256=[a-f0-9]{64}$/.test(signature)) return false;
  return safeEqual(signature, `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`);
}
