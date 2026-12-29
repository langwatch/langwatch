import { type ChatMessageForm, stripChatMessages } from "@langwatch/data-privacy-contract";
import type { OtlpAnyValue, OtlpKeyValue, OtlpSpan } from "@langwatch/otlp/trace-request";

import { spanAttributeSetsOf } from "./otlp-span-strings.rules.ts";

const NO_VALUE: OtlpAnyValue = {};

/** A message's own entry of that name; an empty value when the message has none. */
function entryOf(message: OtlpAnyValue, key: string): OtlpAnyValue {
  return message.kvlistValue?.values.find((entry) => entry.key === key)?.value ?? NO_VALUE;
}

/** Whether a value holds anything, as JSON `!= null` reads the same field as text. */
function isSet(value: OtlpAnyValue): boolean {
  return Object.values(value).some((field) => field != null);
}

/** A conversation sent as an OTLP list of message objects, read as the JSON text rule reads it. */
const LIST_MESSAGE_FORM: ChatMessageForm<OtlpAnyValue> = {
  roleOf: (message) => entryOf(message, "role").stringValue,
  hasToolCalls: (message) => isSet(entryOf(message, "tool_calls")),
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

/** Strips both places a conversation can sit: the value as a list, and its `value` entry. */
function stripListConversation({
  value,
  roles,
  stripToolCalls,
}: {
  value: OtlpAnyValue;
  roles: ReadonlySet<string>;
  stripToolCalls: boolean;
}): number {
  const outer = value.arrayValue ?? NO_MESSAGES;
  const wrapped = entryOf(value, "value").arrayValue ?? NO_MESSAGES;
  return (
    stripMessageList({ list: outer, roles, stripToolCalls }) +
    stripMessageList({ list: wrapped, roles, stripToolCalls })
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
