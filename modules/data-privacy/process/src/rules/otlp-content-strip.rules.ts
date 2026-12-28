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

type StripContext = { rules: ContentStripRules; tally: StripTally };

/** A walk through one owner's attributes, with what its numbered turns lose. */
type WalkContext = StripContext & { isInDroppedTurn: (path: string) => boolean };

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

type TextEntry = { key: string; value: UnknownRecord };

/** Adds every text below a value with its dotted path, whichever lists and objects hold it. */
function collectTexts({
  value,
  path,
  into,
}: {
  value: unknown;
  path: string;
  into: TextEntry[];
}): void {
  if (!isUnknownRecord(value)) return;
  if (typeof value.stringValue === "string") into.push({ key: path, value });
  for (const field of findEntries(value.kvlistValue)) {
    const key = isUnknownRecord(field) ? pathOf({ path, key: field.key }) : "";
    if (isUnknownRecord(field) && key !== "") collectTexts({ value: field.value, path: key, into });
  }
  for (const [index, item] of findEntries(value.arrayValue).entries()) {
    collectTexts({ value: item, path: pathOf({ path, key: String(index) }), into });
  }
}

/** The numbered turns to remove, with every role below the value read before anything goes. */
function droppedTurnsIn(value: unknown, rules: ContentStripRules): (path: string) => boolean {
  const attributes: TextEntry[] = [];
  if (rules.roles.size > 0) collectTexts({ value, path: "", into: attributes });

  return indexedTurnMatcher({
    attributes,
    roles: rules.roles,
    stripToolCalls: rules.stripToolCalls,
    isChatArrayKey: rules.isChatArrayKey,
  });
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

/** Strips a conversation sent as JSON text; false when its roles cannot be read. */
function keepsTextConversation({
  value,
  text,
  rules,
  tally,
}: StripContext & { value: UnknownRecord; text: string }): boolean {
  if (isCutConversation(text)) {
    tally.droppedCount++;

    return false;
  }
  const result = rules.stripRoles?.(text);
  if (result?.kind === "stripped") {
    tally.droppedCount += result.removed;
    value.stringValue = result.json;
  }

  return true;
}

/** The list that holds a conversation's messages: the value itself, or its `value` entry. */
function messageListOf(value: UnknownRecord): unknown {
  if (value.arrayValue) return value.arrayValue;
  const wrapped = findEntries(value.kvlistValue).find(
    (entry) => isUnknownRecord(entry) && entry.key === "value",
  );

  return isUnknownRecord(wrapped) && isUnknownRecord(wrapped.value)
    ? wrapped.value.arrayValue
    : undefined;
}

function hasDroppedRole(message: unknown, roles: ReadonlySet<string>): boolean {
  return (
    isUnknownRecord(message) &&
    findEntries(message.kvlistValue).some(
      (entry) =>
        isUnknownRecord(entry) &&
        entry.key === "role" &&
        isUnknownRecord(entry.value) &&
        typeof entry.value.stringValue === "string" &&
        roles.has(entry.value.stringValue),
    )
  );
}

/**
 * Strips a conversation sent as a list, in place. Its roles are read first, as a custom rule may
 * remove them, and its turns go last, so a rule still finds each one at the number it was sent.
 */
function stripListConversation({
  value,
  path,
  root,
  ...context
}: WalkContext & { value: UnknownRecord; path: string; root: string }): void {
  const { rules, tally } = context;
  const list = messageListOf(value);
  const dropped = new Set(
    findEntries(list).filter((message) => hasDroppedRole(message, rules.roles)),
  );
  if (rules.stripToolCalls) dropToolCalls(findEntries(list), tally);
  stripNested({ ...context, value, path, root });
  if (!isUnknownRecord(list) || dropped.size === 0) return;
  list.values = findEntries(list).filter((message) => !dropped.has(message));
  tally.droppedCount += dropped.size;
}

function dropToolCalls(messages: readonly unknown[], tally: StripTally): void {
  for (const message of messages) {
    if (!isUnknownRecord(message) || !isUnknownRecord(message.kvlistValue)) continue;
    const entries = findEntries(message.kvlistValue);
    const kept = entries.filter((entry) => !isUnknownRecord(entry) || entry.key !== "tool_calls");
    tally.droppedCount += entries.length - kept.length;
    message.kvlistValue.values = kept;
  }
}

/** Walks into a list or an object value, removing the entries whose dotted path is dropped. */
function stripNested({
  value,
  path,
  root,
  ...context
}: WalkContext & { value: unknown; path: string; root?: string | undefined }): void {
  if (!isUnknownRecord(value)) return;
  if (isUnknownRecord(value.kvlistValue)) {
    const attributes = findEntries(value.kvlistValue);
    value.kvlistValue.values = stripKeyValues({ ...context, attributes, path, root });
  }
  for (const [index, item] of findEntries(value.arrayValue).entries()) {
    stripNested({ ...context, value: item, path: pathOf({ path, key: String(index) }), root });
  }
}

/** Strips what an attribute's value holds, in place; false when all of it has to go. */
function keepsAfterStrip({
  value,
  path,
  root,
  ...context
}: WalkContext & { value: unknown; path: string; root: string }): boolean {
  const { rules, tally } = context;
  if (!isUnknownRecord(value) || !rules.stripRoles || !rules.isChatArrayKey(path)) {
    stripNested({ ...context, value, path, root });

    return true;
  }
  if (typeof value.stringValue === "string") {
    return keepsTextConversation({ value, text: value.stringValue, rules, tally });
  }
  stripListConversation({ ...context, value, path, root });

  return true;
}

/**
 * The OTLP attributes left after the policy's keys, patterns and message roles are removed.
 * Lists and objects are walked in place, each entry under the dotted path it is stored as.
 * `root` is the attribute they belong to, the only name a marker may repeat.
 */
function stripKeyValues({
  attributes,
  path,
  root,
  ...context
}: WalkContext & {
  attributes: readonly unknown[];
  path: string;
  root?: string | undefined;
}): unknown[] {
  const { rules, tally, isInDroppedTurn } = context;

  return attributes.filter((attribute) => {
    if (!isUnknownRecord(attribute) || typeof attribute.key !== "string") return true;
    const own = pathOf({ path, key: attribute.key });
    const reason = isInDroppedTurn(own) ? "category" : dropReasonOf(own, rules);
    if (reason !== "none") {
      tally.droppedCount++;
      if (reason === "custom") tally.droppedAttributeKeys.add(root ?? own);

      return false;
    }

    return keepsAfterStrip({ ...context, value: attribute.value, path: own, root: root ?? own });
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
  const attributes: unknown[] = owner[field];
  const isInDroppedTurn = droppedTurnsIn({ kvlistValue: { values: attributes } }, rules);
  owner[field] = stripKeyValues({ attributes, path: "", rules, tally, isInDroppedTurn });
}

/** Strips an OTLP value that is itself an object, such as a structured log body. */
export function stripBodyValue({ body, rules, tally }: StripContext & { body: unknown }): void {
  const isInDroppedTurn = droppedTurnsIn(body, rules);
  stripNested({ value: body, path: "", rules, tally, isInDroppedTurn });
}
