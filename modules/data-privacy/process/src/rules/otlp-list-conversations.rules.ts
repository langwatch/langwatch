import { type ChatMessageForm, stripChatMessages } from "@langwatch/data-privacy-contract";
import type { OtlpAnyValue, OtlpKeyValue, OtlpSpan } from "@langwatch/otlp/trace-request";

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
