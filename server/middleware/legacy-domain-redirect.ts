import type { Request, RequestHandler } from "express";

export const DEFAULT_LEGACY_HOSTS = ["m.modplastic.com"] as const;
export const DEFAULT_CANONICAL_ORIGIN = "https://v2.mpbf.net";

const BYPASS_PATHS = new Set(["/api/health"]);

interface CanonicalTarget {
  origin: string;
  hostname: string;
}

function normalizeHostname(raw: string): string {
  return raw.trim().toLowerCase().replace(/\.+$/, "");
}

function resolveCanonicalTarget(rawBaseUrl?: string): CanonicalTarget {
  const candidate = (rawBaseUrl || "").trim();
  if (candidate) {
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return {
          origin: parsed.origin,
          hostname: normalizeHostname(parsed.hostname),
        };
      }
    } catch {
      // Fall back to default canonical origin.
    }
  }
  const fallback = new URL(DEFAULT_CANONICAL_ORIGIN);
  return {
    origin: fallback.origin,
    hostname: normalizeHostname(fallback.hostname),
  };
}

function extractRequestHostname(req: Request): string {
  const raw = req.hostname || "";
  return normalizeHostname(raw);
}

function buildCanonicalLocation(originalUrl: string | undefined, targetOrigin: string): string {
  const safePath = "/" + (originalUrl || "/").replace(/^\/+/, "");
  try {
    const resolved = new URL(safePath, targetOrigin);
    if (resolved.origin === targetOrigin) {
      return resolved.toString();
    }
  } catch {
    // Fall back to canonical root if URL parsing fails.
  }
  return `${targetOrigin}/`;
}

export interface LegacyDomainRedirectOptions {
  legacyHosts?: readonly string[];
  canonicalBaseUrl?: string;
}

export function createLegacyDomainRedirect(options: LegacyDomainRedirectOptions = {}): RequestHandler {
  const target = resolveCanonicalTarget(options.canonicalBaseUrl ?? process.env.PUBLIC_BASE_URL);
  const legacyHostSet = new Set(
    (options.legacyHosts ?? DEFAULT_LEGACY_HOSTS)
      .map(normalizeHostname)
      .filter((host) => host.length > 0 && host !== target.hostname),
  );

  return (req, res, next) => {
    if (BYPASS_PATHS.has(req.path)) {
      return next();
    }

    const hostname = extractRequestHostname(req);
    if (!hostname || !legacyHostSet.has(hostname)) {
      return next();
    }

    const location = buildCanonicalLocation(req.originalUrl, target.origin);
    const status = req.method === "GET" || req.method === "HEAD" ? 301 : 308;
    return res.redirect(status, location);
  };
}
