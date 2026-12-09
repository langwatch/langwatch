import type { ContributionFacts } from "../coding-agent-processing.ts";

/**
 * Custom attributes a tool declares for the turns that follow, as one JSON
 * object string on a `session_context` record. The rules repeat the CLI's.
 * Spec: specs/coding-agent/session-attributes.feature
 */
export const SESSION_ATTRIBUTES_ATTR = "langwatch.session.attributes";
/** `"true"` when the prompt hook made the declaration, for the turn its prompt started. */
export const SESSION_ATTRIBUTES_FROM_PROMPT_ATTR = "langwatch.session.attributes.from_prompt";

export const MAX_SESSION_ATTRIBUTES = 16;
const MAX_KEY_CHARS = 64;
const MAX_VALUE_CHARS = 200;
/**
 * The most raw JSON read off a record; a longer string is no declaration. Room
 * for the largest set the CLI sends, every character escaped as `\uXXXX`.
 */
const MAX_RAW_CHARS = MAX_SESSION_ATTRIBUTES * (MAX_KEY_CHARS + MAX_VALUE_CHARS) * 6 + 1024;

const KEY_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;

const RESERVED_NAMESPACES: ReadonlySet<string> = new Set([
  "langwatch",
  "session",
  "vcs",
  "gen_ai",
  "user",
  "claude_code",
  "codex",
  "otel",
  "service",
  "telemetry",
  "event",
  "prompt",
]);

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{16,}/,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\bBearer\s+\S{8,}/i,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

const OPAQUE_RUN = /[A-Za-z0-9+/=]{40,}/g;

export type SessionAttributes = Record<string, string>;

/**
 * The row kinds a declaration is kept as in `coding_agent_session_events`. A
 * prompt hook declares after its prompt was submitted, so its set starts at that
 * prompt, which the `coding_session_events` view finds when it is read.
 */
export const ATTRIBUTES_DECLARED_EVENT_KIND = "attributes_declared";
export const PROMPT_ATTRIBUTES_DECLARED_EVENT_KIND = "prompt_attributes_declared";
/** Both declaration kinds. The session-events read leaves them out unless asked for by kind. */
export const ATTRIBUTE_DECLARATION_EVENT_KINDS: readonly string[] = [
  ATTRIBUTES_DECLARED_EVENT_KIND,
  PROMPT_ATTRIBUTES_DECLARED_EVENT_KIND,
];

function looksLikeSecret(value: string): boolean {
  if (SECRET_PATTERNS.some((pattern) => pattern.test(value))) return true;
  return (value.match(OPAQUE_RUN) ?? []).some(
    (run) => /[0-9]/.test(run) && /[a-z]/.test(run) && /[A-Z]/.test(run),
  );
}

function isAttributeKey(key: string): boolean {
  if (key.length > MAX_KEY_CHARS || !KEY_PATTERN.test(key)) return false;
  return !RESERVED_NAMESPACES.has(key.slice(0, key.indexOf(".")));
}

/** The safe part of an untrusted attribute object, keys sorted and capped. */
export function sanitizeSessionAttributes(raw: unknown): SessionAttributes {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
  const kept: SessionAttributes = {};
  for (const key of Object.keys(raw).toSorted()) {
    if (Object.keys(kept).length >= MAX_SESSION_ATTRIBUTES) break;
    if (!isAttributeKey(key)) continue;
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
      continue;
    }
    const collapsed = String(value).replace(/\s+/g, " ").trim();
    if (collapsed === "" || looksLikeSecret(collapsed)) continue;
    kept[key] = collapsed.slice(0, MAX_VALUE_CHARS);
  }
  return kept;
}

/**
 * The set a `session_context` record declares, or null when it declares none
 * (the attribute is absent or is not a JSON object). `{}` is a declaration.
 */
export function extractSessionAttributes(facts: ContributionFacts): SessionAttributes | null {
  const raw = facts[SESSION_ATTRIBUTES_ATTR];
  if (typeof raw !== "string" || raw.length > MAX_RAW_CHARS) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  return sanitizeSessionAttributes(parsed);
}

/** Whether a `session_context` record was declared by the prompt hook for its turn. */
export function isPromptDeclaration(facts: ContributionFacts): boolean {
  return facts[SESSION_ATTRIBUTES_FROM_PROMPT_ATTR] === "true";
}
