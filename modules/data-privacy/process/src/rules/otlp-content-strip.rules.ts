import {
  matchesAnyAttributePattern,
  type ChatArrayRoleStrip,
  type CompiledAttributeMatcher,
} from "@langwatch/data-privacy-contract";

import { indexedTurnMatcher } from "./otlp-indexed-turns.rules.ts";

type UnknownRecord = Record<string, unknown>;

/** What a policy removes from an attribute list, resolved once per request. */
export type ContentStripRules = Readonly<{
  droppedKeys: ReadonlySet<string>;
  dropMatchers: CompiledAttributeMatcher[];
  isChatArrayKey: (key: string) => boolean;
  /** The turns and tool calls to remove from a conversation spread over numbered attributes. */
  roles: ReadonlySet<string>;
  stripToolCalls: boolean;
  /** Undefined when no role is dropped, so no conversation has to be read. */
  stripRoles: ((json: string) => ChatArrayRoleStrip) | undefined;
}>;

/** How much was removed, and which attributes a custom rule named; never a value. */
export type StripTally = { droppedCount: number; droppedAttributeKeys: Set<string> };

export function emptyTally(): StripTally {
  return { droppedCount: 0, droppedAttributeKeys: new Set() };
}

type StripContext = {
  rules: ContentStripRules;
  tally: StripTally;
  /** Leaves each message's `role`, which still has to say whether the message goes. */
  keepsRoles?: boolean | undefined;
};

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

/** What removes a path: a dropped category's key, a custom rule, or neither. */
function dropReasonOf(path: string, rules: ContentStripRules): "category" | "custom" | "none" {
  if (rules.droppedKeys.has(path) || isIndexedDroppedKey(path, rules.droppedKeys)) {
    return "category";
  }

  return matchesAnyAttributePattern(path, rules.dropMatchers) ? "custom" : "none";
}

/** The dotted path of an entry; empty when its key is not a text. */
function pathOf({ path, key }: { path: string; key: unknown }): string {
  if (typeof key !== "string") return "";

  return path ? `${path}.${key}` : key;
}

/** The entries of an OTLP list or object; empty when it holds none. */
function findEntries(value: unknown): unknown[] {
  return isUnknownRecord(value) && Array.isArray(value.values) ? value.values : [];
}

/** An OTLP integer, which a decoder hands over as a number, a decimal string or a 64-bit pair. */
function plainIntegerOf(value: unknown): unknown {
  const pair = isUnknownRecord(value) ? value : undefined;
  const integer =
    typeof pair?.low === "number" && typeof pair.high === "number"
      ? BigInt.asIntN(64, (BigInt(pair.high) << 32n) | BigInt(pair.low >>> 0))
      : value;
  if (typeof integer !== "bigint" && typeof integer !== "string") return integer;
  const number = Number(integer);

  return Number.isSafeInteger(number) ? number : String(integer);
}

/** An OTLP value as plain JSON, so a conversation sent as a list reads as one sent as text. */
function plainValueOf(value: unknown): unknown {
  if (!isUnknownRecord(value)) return null;
  if (isUnknownRecord(value.arrayValue)) return findEntries(value.arrayValue).map(plainValueOf);
  if (isUnknownRecord(value.kvlistValue)) {
    return Object.fromEntries(
      findEntries(value.kvlistValue)
        .filter(isUnknownRecord)
        .flatMap(({ key, value: entry }) =>
          typeof key === "string" ? [[key, plainValueOf(entry)] as const] : [],
        ),
    );
  }
  if (value.intValue != null) return plainIntegerOf(value.intValue);

  return value.stringValue ?? value.boolValue ?? value.doubleValue ?? null;
}

/** Plain JSON as an OTLP value again, so paths still reach into it. */
function otlpValueOf(value: unknown): UnknownRecord {
  if (Array.isArray(value)) return { arrayValue: { values: value.map(otlpValueOf) } };
  if (isUnknownRecord(value)) {
    const values = Object.entries(value).map(([key, entry]) => ({
      key,
      value: otlpValueOf(entry),
    }));

    return { kvlistValue: { values } };
  }
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { boolValue: value };
  if (typeof value !== "number") return {};

  return Number.isSafeInteger(value) ? { intValue: value } : { doubleValue: value };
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

  return {
    kind: "kept",
    value: structured ? otlpValueOf(JSON.parse(result.json)) : { stringValue: result.json },
  };
}

/** Walks into a list or an object value, removing the entries whose dotted path is dropped. */
function stripNested({
  value,
  path,
  root,
  rules,
  tally,
  keepsRoles,
}: StripContext & { value: unknown; path: string; root?: string | undefined }) {
  if (!isUnknownRecord(value)) return;
  if (isUnknownRecord(value.kvlistValue)) {
    const attributes = findEntries(value.kvlistValue);
    value.kvlistValue.values = stripKeyValues({ attributes, rules, tally, keepsRoles, path, root });
  }
  for (const [index, item] of findEntries(value.arrayValue).entries()) {
    const own = path ? `${path}.${index}` : String(index);
    stripNested({ value: item, path: own, root, rules, tally, keepsRoles });
  }
}

/**
 * Strips what an attribute's value holds, in place; false when all of it has to go. In a
 * conversation the roles are read before a rule may remove them.
 */
function keepsAfterStrip({
  attribute,
  path,
  root,
  rules,
  tally,
  keepsRoles,
}: StripContext & { attribute: UnknownRecord; path: string; root: string }): boolean {
  const nested = { path, root, rules, tally, keepsRoles };
  if (!rules.stripRoles || !rules.isChatArrayKey(path) || !isUnknownRecord(attribute.value)) {
    stripNested({ ...nested, value: attribute.value });

    return true;
  }
  stripNested({ ...nested, value: attribute.value, keepsRoles: true });
  const kept = strippedConversation(attribute.value, rules.stripRoles, tally);
  if (kept.kind === "removed") {
    tally.droppedCount++;

    return false;
  }
  attribute.value = kept.value;
  stripNested({ ...nested, value: kept.value });

  return true;
}

/**
 * The OTLP attributes left after the policy's keys, patterns and message roles are removed.
 * Lists and objects are walked in place, each entry under the dotted path it is stored as.
 * `root` is the attribute they belong to, the only name a marker may repeat.
 */
export function stripKeyValues({
  attributes,
  rules,
  tally,
  keepsRoles,
  path = "",
  root,
}: StripContext & {
  attributes: readonly unknown[];
  path?: string;
  root?: string | undefined;
}): unknown[] {
  const isInDroppedTurn = indexedTurnMatcher({
    attributes: attributes
      .filter(isUnknownRecord)
      .map(({ key, value }) => ({ key: pathOf({ path, key }), value })),
    roles: rules.roles,
    stripToolCalls: rules.stripToolCalls,
    isChatArrayKey: rules.isChatArrayKey,
  });

  return attributes.filter((attribute) => {
    if (!isUnknownRecord(attribute) || typeof attribute.key !== "string") return true;
    const own = pathOf({ path, key: attribute.key });
    if (keepsRoles && attribute.key === "role") return true;
    const reason = isInDroppedTurn(own) ? "category" : dropReasonOf(own, rules);
    if (reason !== "none") {
      tally.droppedCount++;
      if (reason === "custom") tally.droppedAttributeKeys.add(root ?? own);

      return false;
    }

    return keepsAfterStrip({ attribute, path: own, root: root ?? own, rules, tally, keepsRoles });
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
