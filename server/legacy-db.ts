import { Pool, neonConfig } from "@neondatabase/serverless";
import ws from "ws";

neonConfig.webSocketConstructor = ws;

let legacyPool: Pool | null = null;
let legacyPoolInitFailed = false;

export function getLegacyPool(): Pool | null {
  if (legacyPoolInitFailed) return null;
  if (legacyPool) return legacyPool;

  const url = process.env.LEGACY_DATABASE_URL;
  if (!url) return null;

  try {
    legacyPool = new Pool({
      connectionString: url,
      max: 3,
      idleTimeoutMillis: 5000,
      connectionTimeoutMillis: 10_000,
    });
    legacyPool.on("error", (err: Error) => {
      console.error("Legacy DB pool error (non-fatal):", (err as { code?: string }).code || "pool_error");
    });
    return legacyPool;
  } catch (err) {
    console.error("Failed to initialize legacy DB pool:", (err as { code?: string }).code || "init_error");
    legacyPoolInitFailed = true;
    return null;
  }
}

export function isLegacyDbConfigured(): boolean {
  return Boolean(process.env.LEGACY_DATABASE_URL);
}

export async function closeLegacyPool(): Promise<void> {
  if (!legacyPool) return;
  const active = legacyPool;
  legacyPool = null;
  await active.end();
}
