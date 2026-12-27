import type { ChatArrayRoleStrip } from "@langwatch/data-privacy-contract";
import type { OtlpAnyValue, OtlpKeyValue } from "@langwatch/otlp/trace-request";

import {
  isJsonRecordChatMessage,
  isJsonRecordMessageWithRoles,
  isOtlpChatMessage,
  isOtlpMessageWithRoles,
} from "./pii-model-scope.rules.ts";

type OtlpChatValueRoleStrip =
  | { kind: "unchanged" }
  | { kind: "drop_all"; removed: number }
  | { kind: "stripped"; value: OtlpAnyValue; removed: number };

type StripJsonChatArray = (
  json: string,
  roles: ReadonlySet<string>,
  stripToolCalls: boolean,
) => ChatArrayRoleStrip;

type StripOptions = {
  roles: ReadonlySet<string>;
  stripToolCalls: boolean;
  stripJsonChatArray: StripJsonChatArray;
};

function hasPresentOtlpValue(value: OtlpAnyValue): boolean {
  return (
    (value.stringValue !== undefined && value.stringValue !== null) ||
    (value.boolValue !== undefined && value.boolValue !== null) ||
    (value.intValue !== undefined && value.intValue !== null) ||
    (value.doubleValue !== undefined && value.doubleValue !== null) ||
    (value.bytesValue !== undefined && value.bytesValue !== null) ||
    (value.arrayValue !== undefined && value.arrayValue !== null) ||
    (value.kvlistValue !== undefined && value.kvlistValue !== null)
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stripSingleJsonMessage(
  json: string,
  roles: ReadonlySet<string>,
  stripToolCalls: boolean,
): { kind: "unchanged" } | { kind: "drop" } | { kind: "replace"; json: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { kind: "unchanged" };
  }
  if (!isPlainRecord(parsed) || !isJsonRecordChatMessage(parsed)) {
    return { kind: "unchanged" };
  }
  if (isJsonRecordMessageWithRoles(parsed, roles)) {
    return { kind: "drop" };
  }
  if (stripToolCalls && parsed.tool_calls != null) {
    const { tool_calls: _dropped, ...rest } = parsed;
    return { kind: "replace", json: JSON.stringify(rest) };
  }
  return { kind: "unchanged" };
}

function stripArrayStringElement(
  item: OtlpAnyValue,
  options: StripOptions,
): { kind: "keep"; value: OtlpAnyValue; removed: number } | { kind: "drop"; removed: number } {
  const text = item.stringValue;
  if (typeof text !== "string") return { kind: "keep", value: item, removed: 0 };

  const chatRes = options.stripJsonChatArray(text, options.roles, options.stripToolCalls);
  if (chatRes.kind === "stripped") {
    return {
      kind: "keep",
      value: { ...item, stringValue: chatRes.json },
      removed: chatRes.removed,
    };
  }

  const singleRes = stripSingleJsonMessage(text, options.roles, options.stripToolCalls);
  if (singleRes.kind === "drop") return { kind: "drop", removed: 1 };
  if (singleRes.kind === "replace") {
    return { kind: "keep", value: { ...item, stringValue: singleRes.json }, removed: 1 };
  }

  return { kind: "keep", value: item, removed: 0 };
}

function stripArrayElement(
  item: OtlpAnyValue,
  options: StripOptions,
): { kind: "keep"; value: OtlpAnyValue; removed: number } | { kind: "drop"; removed: number } {
  if (item.kvlistValue || item.arrayValue) {
    const res = stripRolesFromOtlpChatValue({ value: item, ...options });
    if (res.kind === "drop_all") return { kind: "drop", removed: res.removed };
    if (res.kind === "stripped") return { kind: "keep", value: res.value, removed: res.removed };
    return { kind: "keep", value: item, removed: 0 };
  }

  if (typeof item.stringValue === "string") {
    return stripArrayStringElement(item, options);
  }

  return { kind: "keep", value: item, removed: 0 };
}

function stripArrayValue(value: OtlpAnyValue, options: StripOptions): OtlpChatValueRoleStrip {
  const arrayValue = value.arrayValue;
  if (!arrayValue) return { kind: "unchanged" };

  let removed = 0;
  const nextValues: OtlpAnyValue[] = [];
  for (const item of arrayValue.values) {
    const res = stripArrayElement(item, options);
    removed += res.removed;
    if (res.kind === "keep") nextValues.push(res.value);
  }

  if (removed === 0) return { kind: "unchanged" };
  return {
    kind: "stripped",
    value: { ...value, arrayValue: { ...arrayValue, values: nextValues } },
    removed,
  };
}

function stripChatMessageKvlist(
  value: OtlpAnyValue,
  options: StripOptions,
): OtlpChatValueRoleStrip {
  const kvlistValue = value.kvlistValue;
  if (!kvlistValue) return { kind: "unchanged" };
  if (isOtlpMessageWithRoles(kvlistValue.values, options.roles)) {
    return { kind: "drop_all", removed: 1 };
  }
  if (!options.stripToolCalls) return { kind: "unchanged" };

  let removed = 0;
  const nextEntries: OtlpKeyValue[] = [];
  for (const entry of kvlistValue.values) {
    if (entry.key === "tool_calls" && hasPresentOtlpValue(entry.value)) {
      removed += 1;
      continue;
    }
    nextEntries.push(entry);
  }

  if (removed === 0) return { kind: "unchanged" };
  return {
    kind: "stripped",
    value: { ...value, kvlistValue: { ...kvlistValue, values: nextEntries } },
    removed,
  };
}

function stripWrapperEntry(
  entry: OtlpKeyValue,
  options: StripOptions,
): { kind: "keep"; entry: OtlpKeyValue; removed: number } | { kind: "drop"; removed: number } {
  if (entry.key !== "value" && entry.key !== "messages") {
    return { kind: "keep", entry, removed: 0 };
  }

  if (entry.value.arrayValue || entry.value.kvlistValue) {
    const res = stripRolesFromOtlpChatValue({ value: entry.value, ...options });
    if (res.kind === "drop_all") return { kind: "drop", removed: res.removed };
    if (res.kind === "stripped") {
      return { kind: "keep", entry: { ...entry, value: res.value }, removed: res.removed };
    }
    return { kind: "keep", entry, removed: 0 };
  }

  if (typeof entry.value.stringValue === "string") {
    const res = options.stripJsonChatArray(
      entry.value.stringValue,
      options.roles,
      options.stripToolCalls,
    );
    if (res.kind === "stripped") {
      return {
        kind: "keep",
        entry: { ...entry, value: { ...entry.value, stringValue: res.json } },
        removed: res.removed,
      };
    }
  }

  return { kind: "keep", entry, removed: 0 };
}

function isChatWrapperKvlist(entries: readonly OtlpKeyValue[]): boolean {
  const hasWrapperType = entries.some(
    (entry) => entry.key === "type" && entry.value.stringValue === "chat_messages",
  );
  const hasContainer = entries.some((entry) => entry.key === "value" || entry.key === "messages");
  return hasWrapperType && hasContainer;
}

function stripKvlistValue(value: OtlpAnyValue, options: StripOptions): OtlpChatValueRoleStrip {
  const kvlistValue = value.kvlistValue;
  if (!kvlistValue) return { kind: "unchanged" };
  if (!isChatWrapperKvlist(kvlistValue.values) && isOtlpChatMessage(kvlistValue.values)) {
    return stripChatMessageKvlist(value, options);
  }

  let removed = 0;
  const nextEntries: OtlpKeyValue[] = [];
  for (const entry of kvlistValue.values) {
    const res = stripWrapperEntry(entry, options);
    removed += res.removed;
    if (res.kind === "keep") nextEntries.push(res.entry);
  }

  if (removed === 0) return { kind: "unchanged" };
  return {
    kind: "stripped",
    value: { ...value, kvlistValue: { ...kvlistValue, values: nextEntries } },
    removed,
  };
}

/**
 * Strips dropped chat roles (and assistant `tool_calls`) from structured OTLP
 * `arrayValue` and `kvlistValue` chat attributes while preserving non-string scalar types.
 */
export function stripRolesFromOtlpChatValue({
  value,
  roles,
  stripToolCalls,
  stripJsonChatArray,
}: { value: OtlpAnyValue } & StripOptions): OtlpChatValueRoleStrip {
  if (roles.size === 0 && !stripToolCalls) {
    return { kind: "unchanged" };
  }
  const options = { roles, stripToolCalls, stripJsonChatArray };
  if (value.arrayValue) return stripArrayValue(value, options);
  if (value.kvlistValue) return stripKvlistValue(value, options);
  return { kind: "unchanged" };
}
