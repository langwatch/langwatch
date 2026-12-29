import {
  type ChatMessageForm,
  isToolRole,
  stripChatMessages,
  stripToolCallsFromConversation,
  type ToolCallReading,
} from "@langwatch/data-privacy-contract";
import type { OtlpAnyValue, OtlpKeyValue, OtlpSpan } from "@langwatch/otlp/trace-request";

import { MAX_NESTED_VALUE_DEPTH } from "./otlp-span-nested-values.rules.ts";
import { spanAttributeSetsOf } from "./otlp-span-strings.rules.ts";

/** Every value a message's entries of that name hold; a sender may repeat a name. */
function entriesOf(message: OtlpAnyValue, key: string): OtlpAnyValue[] {
  return (message.kvlistValue?.values ?? [])
    .filter((entry) => entry.key === key)
    .map(({ value }) => value);
}

/** Whether a value holds anything, as JSON `!= null` reads the same field as text. */
function isSet(value: OtlpAnyValue): boolean {
  return Object.values(value).some((field) => field != null);
}

/** A conversation sent as an OTLP list of message objects, read as the JSON text rule reads it. */
const LIST_MESSAGE_FORM: ChatMessageForm<OtlpAnyValue> = {
  rolesOf: (message) => entriesOf(message, "role").map(({ stringValue }) => stringValue),
  hasToolCalls: (message) => entriesOf(message, "tool_calls").some(isSet),
  withoutToolCalls: (message) => ({
    ...message,
    kvlistValue: {
      values: (message.kvlistValue?.values ?? []).filter((entry) => entry.key !== "tool_calls"),
    },
  }),
};

const NO_MESSAGES: Readonly<{ values: OtlpAnyValue[] }> = { values: [] };

/** Removes the dropped turns from one list of messages, in place; how many went. */
function stripMessageList({
  list,
  roles,
  stripToolCalls,
}: {
  list: { values: OtlpAnyValue[] };
  roles: ReadonlySet<string>;
  stripToolCalls: boolean;
}): number {
  if (list.values.length === 0) return 0;
  const { next, removed } = stripChatMessages({
    messages: list.values,
    roles,
    stripToolCalls,
    form: LIST_MESSAGE_FORM,
  });
  if (removed > 0) list.values = next;
  return removed;
}

/** Strips every place a conversation can sit: the value as a list, and each `value` entry. */
function stripListConversation({
  value,
  roles,
  stripToolCalls,
}: {
  value: OtlpAnyValue;
  roles: ReadonlySet<string>;
  stripToolCalls: boolean;
}): number {
  const lists = [value, ...entriesOf(value, "value")].map(
    ({ arrayValue }) => arrayValue ?? NO_MESSAGES,
  );
  return lists.reduce(
    (removed, list) => removed + stripMessageList({ list, roles, stripToolCalls }),
    0,
  );
}

/**
 * Removes dropped turns from every conversation the span, its events and its links send as an
 * OTLP list or object, by the rule the same conversation gets as JSON text. Returns how many went.
 */
export function stripListConversations({
  span,
  isChatArrayKey,
  roles,
  stripToolCalls,
}: {
  span: OtlpSpan;
  isChatArrayKey: (key: string) => boolean;
  roles: ReadonlySet<string>;
  stripToolCalls: boolean;
}): number {
  if (roles.size === 0 && !stripToolCalls) return 0;
  const conversations = spanAttributeSetsOf(span)
    .flat()
    .filter(({ key }: OtlpKeyValue) => isChatArrayKey(key));

  return conversations.reduce(
    (removed, { value }) => removed + stripListConversation({ value, roles, stripToolCalls }),
    0,
  );
}

/** A number, bytes or a part past the depth limit: opaque to the tool rule, kept as sent. */
type SentLeaf = () => OtlpAnyValue;
/** An entry whose name repeats in its object, under a name the tool rule never reads. */
const REPEAT = "\u0000repeat:";

function isSentLeaf(value: unknown): value is SentLeaf {
  return typeof value === "function";
}

/** How much an entry of a repeated name says: a tool's role, then a list or object, then any. */
function weightOf(key: string, value: OtlpAnyValue): number {
  if (key === "role" && isToolRole(value.stringValue)) return 3;
  if (value.arrayValue || value.kvlistValue) return 2;

  return isSet(value) ? 1 : 0;
}

/** The entry the tool rule reads when a name repeats: the one that says most, first if tied. */
function readIndex(entries: readonly OtlpKeyValue[], key: string): number {
  return entries.reduce(
    (best, entry, index) =>
      entry.key === key &&
      (best < 0 || weightOf(key, entry.value) > weightOf(key, entries[best]!.value))
        ? index
        : best,
    -1,
  );
}

/** An OTLP list or object as the value its JSON text would parse to, to the depth limit. */
function toPlain(value: OtlpAnyValue, depth: number): unknown {
  if (typeof value.stringValue === "string") return value.stringValue;
  if (depth >= MAX_NESTED_VALUE_DEPTH) return () => value;
  if (value.arrayValue) return value.arrayValue.values.map((item) => toPlain(item, depth + 1));
  if (value.kvlistValue) {
    const entries = value.kvlistValue.values;
    return Object.fromEntries(
      entries.map(({ key, value: entry }, index) => [
        readIndex(entries, key) === index ? key : `${REPEAT}${index}:${key}`,
        toPlain(entry, depth + 1),
      ]),
    );
  }
  if (typeof value.boolValue === "boolean") return value.boolValue;

  return isSet(value) ? () => value : null;
}

/** Back to OTLP: a repeated entry goes when the rule removed the entry it repeats. */
function toOtlp(plain: unknown): OtlpAnyValue {
  if (typeof plain === "string") return { stringValue: plain };
  if (typeof plain === "boolean") return { boolValue: plain };
  if (isSentLeaf(plain)) return plain();
  if (Array.isArray(plain)) return { arrayValue: { values: plain.map(toOtlp) } };
  if (plain === null || typeof plain !== "object") return {};
  const entries = Object.entries(plain).flatMap(([name, entry]) => {
    if (!name.startsWith(REPEAT)) return [{ key: name, value: toOtlp(entry) }];
    const key = name.slice(name.indexOf(":", REPEAT.length) + 1);
    return Object.hasOwn(plain, key) ? [{ key, value: toOtlp(entry) }] : [];
  });

  return { kvlistValue: { values: entries } };
}

/**
 * Removes the tool calls and results of a conversation sent as an OTLP list or object, by the
 * rule its JSON text gets. Returns the stripped value and how many went; 0 leaves it as sent.
 */
export function stripToolCallsFromListValue({
  value,
  reading,
}: {
  value: OtlpAnyValue;
  reading: ToolCallReading;
}): { value: OtlpAnyValue; removed: number } {
  if (!value.arrayValue && !value.kvlistValue) return { value, removed: 0 };
  const { next, removed } = stripToolCallsFromConversation({ value: toPlain(value, 0), reading });

  return removed === 0 ? { value, removed } : { value: toOtlp(next), removed };
}
