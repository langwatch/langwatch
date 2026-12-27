import {
  matchesAnyAttributePattern,
  type ChatArrayRoleStrip,
  type CompiledAttributeMatcher,
} from "@langwatch/data-privacy-contract";

type UnknownRecord = Record<string, unknown>;

/** What a policy removes from an attribute list, resolved once per request. */
export type ContentStripRules = Readonly<{
  droppedKeys: ReadonlySet<string>;
  dropMatchers: CompiledAttributeMatcher[];
  isChatArrayKey: (key: string) => boolean;
  /** Undefined when no role is dropped, so no conversation has to be read. */
  stripRoles: ((json: string) => ChatArrayRoleStrip) | undefined;
}>;

/** How many attributes, messages or bodies were removed. */
export type StripTally = { droppedCount: number };

type StripContext = { rules: ContentStripRules; tally: StripTally };

export function isUnknownRecord(value: unknown): value is UnknownRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Whether a key is an entry of a dropped list spelled out one attribute at a time, such as
 * `llm.input_messages.0.message.content`.
 */
export function isIndexedDroppedKey(key: string, droppedKeys: ReadonlySet<string>): boolean {
  const index = /\.\d+(?:\.|$)/.exec(key);

  return index !== null && droppedKeys.has(key.slice(0, index.index));
}

function isDroppedPath(path: string, rules: ContentStripRules): boolean {
  return (
    rules.droppedKeys.has(path) ||
    isIndexedDroppedKey(path, rules.droppedKeys) ||
    matchesAnyAttributePattern(path, rules.dropMatchers)
  );
}

/** The entries of an OTLP list or object; empty when it holds none. */
function findEntries(value: unknown): unknown[] {
  return isUnknownRecord(value) && Array.isArray(value.values) ? value.values : [];
}

/** An OTLP value as plain JSON, so a conversation sent as a list reads as one sent as text. */
function plainValueOf(value: unknown): unknown {
  if (!isUnknownRecord(value)) return null;
  if (isUnknownRecord(value.arrayValue)) return findEntries(value.arrayValue).map(plainValueOf);
  if (isUnknownRecord(value.kvlistValue)) {
    return Object.fromEntries(
      findEntries(value.kvlistValue)
        .filter(isUnknownRecord)
        .map((entry) => [String(entry.key), plainValueOf(entry.value)]),
    );
  }

  return value.stringValue ?? value.boolValue ?? value.intValue ?? value.doubleValue ?? null;
}

/** Whether a text was a JSON conversation that a size limit cut, so its roles cannot be read. */
function isCutConversation(text: string): boolean {
  if (!/^\s*(?:\[\s*\{|\{\s*")/.test(text)) return false;
  try {
    JSON.parse(text);

    return false;
  } catch {
    return true;
  }
}

/** A conversation without its dropped roles; `removed` when they cannot be read. */
type StrippedConversation = { kind: "kept"; value: UnknownRecord } | { kind: "removed" };

function strippedConversation(
  value: UnknownRecord,
  stripRoles: NonNullable<ContentStripRules["stripRoles"]>,
  tally: StripTally,
): StrippedConversation {
  const { stringValue } = value;
  if (typeof stringValue === "string" && isCutConversation(stringValue)) {
    return { kind: "removed" };
  }
  const structured = value.arrayValue ?? value.kvlistValue;
  if (typeof stringValue !== "string" && !structured) return { kind: "kept", value };
  const json = typeof stringValue === "string" ? stringValue : JSON.stringify(plainValueOf(value));
  const result = stripRoles(json);
  if (result.kind === "unchanged") return { kind: "kept", value };
  tally.droppedCount += result.removed;

  return { kind: "kept", value: { stringValue: result.json } };
}

/** Walks into a list or an object value, removing the entries whose dotted path is dropped. */
function stripNested({
  value,
  path,
  rules,
  tally,
}: StripContext & { value: unknown; path: string }) {
  if (!isUnknownRecord(value)) return;
  if (isUnknownRecord(value.kvlistValue)) {
    const attributes = findEntries(value.kvlistValue);
    value.kvlistValue.values = stripKeyValues({ attributes, rules, tally, path });
  }
  for (const [index, item] of findEntries(value.arrayValue).entries()) {
    stripNested({ value: item, path: path ? `${path}.${index}` : String(index), rules, tally });
  }
}

/**
 * The OTLP attributes left after the policy's keys, patterns and message roles are removed.
 * Lists and objects are walked in place, each entry under the dotted path it is stored as.
 */
export function stripKeyValues({
  attributes,
  rules,
  tally,
  path = "",
}: StripContext & { attributes: readonly unknown[]; path?: string }): unknown[] {
  return attributes.filter((attribute) => {
    if (!isUnknownRecord(attribute) || typeof attribute.key !== "string") return true;
    const own = path ? `${path}.${attribute.key}` : attribute.key;
    if (isDroppedPath(own, rules)) {
      tally.droppedCount++;

      return false;
    }
    if (rules.stripRoles && rules.isChatArrayKey(own) && isUnknownRecord(attribute.value)) {
      const kept = strippedConversation(attribute.value, rules.stripRoles, tally);
      if (kept.kind === "removed") {
        tally.droppedCount++;

        return false;
      }
      attribute.value = kept.value;
    }
    stripNested({ value: attribute.value, path: own, rules, tally });

    return true;
  });
}

/** Strips the attribute list one OTLP object holds under `field`, when it holds one. */
export function stripAttributesOf({
  owner,
  rules,
  tally,
  field = "attributes",
}: StripContext & { owner: unknown; field?: string }): void {
  if (!isUnknownRecord(owner) || !Array.isArray(owner[field])) return;
  owner[field] = stripKeyValues({ attributes: owner[field], rules, tally });
}

/** Strips an OTLP value that is itself an object, such as a structured log body. */
export function stripBodyValue({ body, rules, tally }: StripContext & { body: unknown }): void {
  stripNested({ value: body, path: "", rules, tally });
}
