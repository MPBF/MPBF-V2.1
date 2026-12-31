export interface UserenvKeyEntry {
  section: string;
  key: string;
  line: number;
}

export interface UserenvViolation extends UserenvKeyEntry {
  reason: "sensitive" | "unlisted";
}

export interface UserenvAuditResult {
  ok: boolean;
  scannedKeys: UserenvKeyEntry[];
  violations: UserenvViolation[];
}

/**
 * Explicit allowlist of non-secret configuration keys permitted under
 * `[env]` in `.replit`.
 */
export const ALLOWED_ENV_KEYS: ReadonlySet<string> = new Set([
  "PORT",
]);

/**
 * Explicit allowlist of non-secret configuration keys permitted under
 * `[userenv]` / `[userenv.*]` sections in `.replit`.
 * Any secret, credential, token, API key, or sensitive integration identifier
 * must live in Replit Secrets, never in `.replit`.
 */
export const ALLOWED_USERENV_KEYS: ReadonlySet<string> = new Set([
  "ERP_SYNC_ENABLED",
  "PUBLIC_BASE_URL",
  "TAQNYAT_SENDER_NAME",
  "TWILIO_ALLOWED_NUMBERS",
  "WHATSAPP_ARCHIVE_SYNC_ENABLED",
  "WHATSAPP_PRIMARY_URL",
]);

/**
 * Patterns identifying sensitive key names that must never appear in `.replit`
 * `env` or `userenv` sections or be added to any non-secret allowlist.
 */
export const SENSITIVE_KEY_PATTERNS: readonly RegExp[] = [
  /(?:^|_)(?:SECRET|TOKEN|PASSWORD|PASSWD|PASS|CREDENTIAL|CREDENTIALS|PRIVATE)(?:$|_)/i,
  /(?:^|_)(?:PGPASSWORD|PGPASSFILE)(?:$|_)/i,
  /(?:^|_)(?:API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|SIGNING_?KEY|ENCRYPTION_?KEY|APP_?KEY|CLIENT_?KEY|AUTH_?KEY)(?:$|_)/i,
  /(?:^|_)(?:CLIENT_ID|CLIENT_SECRET|APP_ID|APP_SECRET|APP_TOKEN|VERIFY_TOKEN|SYNC_SECRET|WEBHOOK_SECRET)(?:$|_)/i,
  /(?:^|_)(?:AUTH|AUTHORIZATION|BEARER|COOKIE|SESSION_SECRET|JWT)(?:$|_)/i,
  /(?:^|_)(?:DATABASE_URL|DATABASE_URI|DB_URL|DB_URI|POSTGRES(?:QL)?_(?:URL|URI)|MYSQL_(?:URL|URI)|MONGODB?_(?:URL|URI)|REDIS_(?:URL|URI)|CONNECTION_STRING|DSN)(?:$|_)/i,
  /(?:^|_)(?:ACCOUNT_SID|AUTH_TOKEN|SERVICE_SID|CONTENT_SID|MESSAGING_SERVICE_SID)(?:$|_)/i,
  /^(?:ADOBE|META|OPENAI|GEMINI|SENDGRID|CLERK|GITLAB|AIRTABLE|BIOTIME|TAQNYAT_API|TWILIO_ACCOUNT|TWILIO_AUTH|TWILIO_CLIENT|TWILIO_CONTENT|TWILIO_ORGANIZATIONS)_/i,
];

export function isSensitiveKeyName(key: string): boolean {
  const normalized = key.trim();
  if (!normalized) return false;
  return SENSITIVE_KEY_PATTERNS.some((pattern) => pattern.test(normalized));
}

function unquoteSegment(segment: string): string {
  const trimmed = segment.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\(["\\])/g, "$1");
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function splitDottedKey(rawKey: string): string[] {
  const segments: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let escaped = false;

  for (let i = 0; i < rawKey.length; i++) {
    const ch = rawKey[i];
    if (quote) {
      current += ch;
      if (quote === '"' && !escaped && ch === "\\") {
        escaped = true;
      } else if (!escaped && ch === quote) {
        quote = null;
      } else {
        escaped = false;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ".") {
      if (current.trim()) segments.push(unquoteSegment(current));
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) segments.push(unquoteSegment(current));
  return segments;
}

function findUnquotedChar(line: string, target: string): number {
  let quote: '"' | "'" | null = null;
  let escaped = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (quote === '"' && !escaped && ch === "\\") {
        escaped = true;
      } else if (!escaped && ch === quote) {
        quote = null;
      } else {
        escaped = false;
      }
      continue;
    }
    if (ch === "#") return -1;
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === target) return i;
  }
  return -1;
}

function parseTableHeader(trimmedLine: string): string | null {
  const isArrayTable = trimmedLine.startsWith("[[");
  const start = isArrayTable ? 2 : 1;
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let end = -1;

  for (let i = start; i < trimmedLine.length; i++) {
    const ch = trimmedLine[i];
    if (quote) {
      if (quote === '"' && !escaped && ch === "\\") {
        escaped = true;
      } else if (!escaped && ch === quote) {
        quote = null;
      } else {
        escaped = false;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "]") {
      if (isArrayTable) {
        if (trimmedLine[i + 1] === "]") {
          end = i;
          break;
        }
      } else {
        end = i;
        break;
      }
    }
  }
  if (end === -1) return null;
  const segments = splitDottedKey(trimmedLine.slice(start, end));
  return segments.length > 0 ? segments.join(".") : null;
}

function detectUnclosedMultilineDelimiter(rawValue: string): '"""' | "'''" | null {
  const trimmed = rawValue.trimStart();
  const delimiter: '"""' | "'''" | null = trimmed.startsWith('"""')
    ? '"""'
    : trimmed.startsWith("'''")
      ? "'''"
      : null;
  if (!delimiter) return null;

  const rest = trimmed.slice(3);
  if (delimiter === "'''") {
    return rest.includes("'''") ? null : "'''";
  }

  let escaped = false;
  for (let i = 0; i < rest.length; i++) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if (rest[i] === "\\") {
      escaped = true;
      continue;
    }
    if (rest.startsWith('"""', i)) {
      return null;
    }
  }
  return '"""';
}

function closesMultilineDelimiter(line: string, delimiter: '"""' | "'''"): boolean {
  if (delimiter === "'''") return line.includes("'''");
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if (line[i] === "\\") {
      escaped = true;
      continue;
    }
    if (line.startsWith('"""', i)) return true;
  }
  return false;
}

/**
 * Extracts only key names from a TOML inline table (`{ KEY = ... }`).
 * Never stores, returns, or exposes any value text.
 */
function extractInlineTableKeyNames(
  rawValue: string,
  parentSection: string,
  line: number,
  out: UserenvKeyEntry[],
): boolean {
  const trimmed = rawValue.trimStart();
  if (!trimmed.startsWith("{")) return false;

  let i = 1;
  let foundAny = false;

  while (i < trimmed.length) {
    while (i < trimmed.length && /[\s,]/.test(trimmed[i])) i++;
    if (i >= trimmed.length || trimmed[i] === "}") break;

    const keyStart = i;
    let quote: '"' | "'" | null = null;
    let escaped = false;
    let eqPos = -1;

    for (; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (quote) {
        if (quote === '"' && !escaped && ch === "\\") {
          escaped = true;
        } else if (!escaped && ch === quote) {
          quote = null;
        } else {
          escaped = false;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === "=") {
        eqPos = i;
        break;
      }
      if (ch === "}") break;
    }

    if (eqPos === -1) break;
    const segments = splitDottedKey(trimmed.slice(keyStart, eqPos));
    i = eqPos + 1;
    while (i < trimmed.length && /\s/.test(trimmed[i])) i++;

    // Advance past the value without storing it; recurse only if it is another inline table.
    const valStart = i;
    let braceDepth = 0;
    let bracketDepth = 0;
    quote = null;
    escaped = false;

    for (; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (quote) {
        if (quote === '"' && !escaped && ch === "\\") {
          escaped = true;
        } else if (!escaped && ch === quote) {
          quote = null;
        } else {
          escaped = false;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === "{") {
        braceDepth++;
      } else if (ch === "}") {
        if (braceDepth === 0) break;
        braceDepth--;
      } else if (ch === "[") {
        bracketDepth++;
      } else if (ch === "]") {
        if (bracketDepth > 0) bracketDepth--;
      } else if (ch === "," && braceDepth === 0 && bracketDepth === 0) {
        break;
      }
    }

    if (segments.length > 0) {
      const nestedSection =
        segments.length > 1
          ? [parentSection, ...segments.slice(0, -1)].join(".")
          : parentSection;
      const leafKey = segments[segments.length - 1];
      if (trimmed[valStart] === "{") {
        const subTable = trimmed.slice(valStart, i);
        const subFound = extractInlineTableKeyNames(
          subTable,
          `${nestedSection}.${leafKey}`,
          line,
          out,
        );
        if (!subFound) {
          out.push({ section: nestedSection, key: leafKey, line });
        }
      } else {
        out.push({ section: nestedSection, key: leafKey, line });
      }
      foundAny = true;
    }
  }

  return foundAny;
}

function isEnvSection(section: string | null): boolean {
  return section === "env" || (section !== null && section.startsWith("env."));
}

function isUserenvSection(section: string | null): boolean {
  return section === "userenv" || (section !== null && section.startsWith("userenv."));
}

/**
 * Extracts ONLY section names, key names, and line numbers from `env` and
 * `userenv` sections of a `.replit` TOML file. Values are never stored or returned.
 */
export function extractUserenvKeyNames(content: string): UserenvKeyEntry[] {
  const entries: UserenvKeyEntry[] = [];
  const lines = content.split(/\r?\n/);
  let currentSection: string | null = null;
  let multilineDelimiter: '"""' | "'''" | null = null;

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const lineNumber = idx + 1;

    if (multilineDelimiter !== null) {
      if (closesMultilineDelimiter(line, multilineDelimiter)) {
        multilineDelimiter = null;
      }
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    if (trimmed.startsWith("[")) {
      const parsedHeader = parseTableHeader(trimmed);
      if (parsedHeader !== null) {
        currentSection = parsedHeader;
      }
      continue;
    }

    const eqIndex = findUnquotedChar(trimmed, "=");
    if (eqIndex === -1) continue;

    const rawKeyPart = trimmed.slice(0, eqIndex).trim();
    const rawValuePart = trimmed.slice(eqIndex + 1);
    multilineDelimiter = detectUnclosedMultilineDelimiter(rawValuePart);

    const segments = splitDottedKey(rawKeyPart);
    if (segments.length === 0) continue;

    const inAuditedSection =
      isEnvSection(currentSection) || isUserenvSection(currentSection);

    if (!inAuditedSection) {
      if (
        currentSection === null &&
        (segments[0] === "env" || segments[0] === "userenv")
      ) {
        if (segments.length === 1) {
          if (rawValuePart.trimStart().startsWith("{")) {
            extractInlineTableKeyNames(
              rawValuePart,
              segments[0],
              lineNumber,
              entries,
            );
          }
        } else {
          const section = segments.slice(0, -1).join(".");
          const key = segments[segments.length - 1];
          if (rawValuePart.trimStart().startsWith("{")) {
            const found = extractInlineTableKeyNames(
              rawValuePart,
              `${section}.${key}`,
              lineNumber,
              entries,
            );
            if (!found) entries.push({ section, key, line: lineNumber });
          } else {
            entries.push({ section, key, line: lineNumber });
          }
        }
      }
      continue;
    }

    const section =
      segments.length > 1
        ? [currentSection, ...segments.slice(0, -1)].join(".")
        : currentSection!;
    const key = segments[segments.length - 1];

    if (rawValuePart.trimStart().startsWith("{")) {
      const found = extractInlineTableKeyNames(
        rawValuePart,
        `${section}.${key}`,
        lineNumber,
        entries,
      );
      if (!found) {
        entries.push({ section, key, line: lineNumber });
      }
    } else {
      entries.push({ section, key, line: lineNumber });
    }
  }

  return entries;
}

export function auditReplitUserenv(
  content: string,
  allowedUserenvKeys: ReadonlySet<string> = ALLOWED_USERENV_KEYS,
  allowedEnvKeys: ReadonlySet<string> = ALLOWED_ENV_KEYS,
): UserenvAuditResult {
  const scannedKeys = extractUserenvKeyNames(content);
  const violations: UserenvViolation[] = [];

  for (const entry of scannedKeys) {
    if (isSensitiveKeyName(entry.key)) {
      violations.push({ ...entry, reason: "sensitive" });
    } else if (isEnvSection(entry.section)) {
      if (entry.section !== "env" || !allowedEnvKeys.has(entry.key)) {
        violations.push({ ...entry, reason: "unlisted" });
      }
    } else if (!allowedUserenvKeys.has(entry.key)) {
      violations.push({ ...entry, reason: "unlisted" });
    }
  }

  return {
    ok: violations.length === 0,
    scannedKeys,
    violations,
  };
}

/**
 * Formats a human-readable audit report containing ONLY section names,
 * key names, line numbers, and violation reasons — never any values.
 */
export function formatUserenvAuditReport(result: UserenvAuditResult): string {
  if (result.ok) {
    const keyList = result.scannedKeys.map((k) => `${k.section}.${k.key}`).join(", ");
    return `PASS: .replit env/userenv audit passed (${result.scannedKeys.length} allowed non-secret key(s): ${keyList || "none"}).`;
  }

  const lines = [
    `FAIL: .replit env/userenv audit found ${result.violations.length} disallowed key(s) (key names only; values are never printed):`,
  ];
  for (const v of result.violations) {
    const detail =
      v.reason === "sensitive"
        ? "sensitive key name must be stored in Replit Secrets, not .replit"
        : "unlisted key name is not in the non-secret allowlist";
    lines.push(`  - line ${v.line} [${v.section}] ${v.key}: ${detail}`);
  }
  return lines.join("\n");
}
