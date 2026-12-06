/**
 * Custom session attributes (`kanban.conversation`, `laze.channel`): pure
 * validation, merging and the wire form.
 * Spec: specs/ai-governance/cli-wrappers/session-attributes.feature
 */

/** The record attribute the set rides on, as one JSON object string. */
export const SESSION_ATTRIBUTES_ATTR = "langwatch.session.attributes";
/** Marks a set the prompt hook declared: it applies from the prompt that started the turn. */
export const SESSION_ATTRIBUTES_FROM_PROMPT_ATTR = "langwatch.session.attributes.from_prompt";

/** The most keys one declaration carries; the rest are dropped. */
export const MAX_SESSION_ATTRIBUTES = 16;

/** The longest key kept. */
export const MAX_ATTRIBUTE_KEY_CHARS = 64;

/** The longest value kept; a longer one is cut. */
export const MAX_ATTRIBUTE_VALUE_CHARS = 200;

/** `<namespace>.<name>`, lowercase, at least two segments. */
const KEY_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;

/** A provider file name that can be a namespace. */
const NAMESPACE_PATTERN = /^[a-z][a-z0-9_]*$/;

/**
 * Namespaces that already mean something on the record or in the platform's
 * own vocabulary. A tool declaring under them could pass for the platform.
 */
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

/**
 * Values shaped like credentials. A provider reads prompt text, so a token
 * pasted into a prompt could reach a value; these never leave the machine.
 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{16,}/,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\bBearer\s+\S{8,}/i,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

/** A run of base64 or hex long enough to be a key rather than a name. */
const OPAQUE_RUN = /[A-Za-z0-9+/=]{40,}/g;

export type SessionAttributes = Record<string, string>;

/** Whether `name` can namespace a provider's keys. */
export function isAttributeNamespace(name: string): boolean {
  return NAMESPACE_PATTERN.test(name) && !RESERVED_NAMESPACES.has(name);
}

/** Whether a key is well formed and outside every reserved namespace. */
export function isAttributeKey(key: string): boolean {
  if (key.length > MAX_ATTRIBUTE_KEY_CHARS || !KEY_PATTERN.test(key)) return false;
  return !RESERVED_NAMESPACES.has(key.slice(0, key.indexOf(".")));
}

/** Whether a value reads like a credential. */
export function looksLikeSecret(value: string): boolean {
  if (SECRET_PATTERNS.some((pattern) => pattern.test(value))) return true;
  // Ids and paths are fine; a long run mixing digits and both cases is not a name.
  return (value.match(OPAQUE_RUN) ?? []).some(
    (run) => /[0-9]/.test(run) && /[a-z]/.test(run) && /[A-Z]/.test(run),
  );
}

/**
 * The value as it is kept: whitespace collapsed, cut to the cap. Null when
 * nothing is left or it looks like a secret.
 */
function keptValue(raw: unknown): string | null {
  if (typeof raw !== "string" && typeof raw !== "number" && typeof raw !== "boolean") {
    return null;
  }
  const collapsed = String(raw).replace(/\s+/g, " ").trim();
  if (collapsed === "" || looksLikeSecret(collapsed)) return null;
  return collapsed.slice(0, MAX_ATTRIBUTE_VALUE_CHARS);
}

/**
 * The safe part of an untrusted attribute object: well formed keys (inside
 * `namespace` when one is given), scalar values, no secrets, capped. Keys are
 * sorted so the same set always serializes the same way.
 */
export function sanitizeSessionAttributes(
  raw: unknown,
  { namespace }: { namespace?: string } = {},
): SessionAttributes {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
  const kept: SessionAttributes = {};
  for (const key of Object.keys(raw).toSorted()) {
    if (Object.keys(kept).length >= MAX_SESSION_ATTRIBUTES) break;
    if (!isAttributeKey(key)) continue;
    if (namespace !== undefined && !key.startsWith(`${namespace}.`)) continue;
    const value = keptValue((raw as Record<string, unknown>)[key]);
    if (value !== null) kept[key] = value;
  }
  return kept;
}

/**
 * Many providers' sets as one. Each is already inside its own namespace, so
 * no two can collide; the cap still holds over the whole.
 */
export function mergeSessionAttributes(sets: readonly SessionAttributes[]): SessionAttributes {
  const merged: SessionAttributes = {};
  for (const set of sets) Object.assign(merged, set);
  return sanitizeSessionAttributes(merged);
}

/** `key=value` arguments, as `langwatch ingest attributes` takes them. */
export function parseAttributeArguments(args: readonly string[]): {
  attributes: SessionAttributes;
  rejected: string[];
} {
  const raw: Record<string, string> = {};
  const rejected: string[] = [];
  for (const arg of args) {
    const separator = arg.indexOf("=");
    const key = separator > 0 ? arg.slice(0, separator).trim() : "";
    if (!isAttributeKey(key)) {
      // Only the key: the value of a malformed pair may be a token.
      rejected.push(separator > 0 ? key : `argument ${args.indexOf(arg) + 1}`);
      continue;
    }
    raw[key] = arg.slice(separator + 1);
  }
  const attributes = sanitizeSessionAttributes(raw);
  for (const key of Object.keys(raw)) {
    if (!(key in attributes)) rejected.push(key);
  }
  return { attributes, rejected };
}

/** The wire form: a JSON object with sorted keys. */
export function serializeSessionAttributes(attributes: SessionAttributes): string {
  return JSON.stringify(sanitizeSessionAttributes(attributes));
}
