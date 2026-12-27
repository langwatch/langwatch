import type { ChatArrayRoleStrip } from "@langwatch/data-privacy-contract";
import type { OtlpAnyValue, OtlpKeyValue } from "@langwatch/otlp/trace-request";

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
  if (!isPlainRecord(parsed)) return { kind: "unchanged" };
  if (typeof parsed.role === "string" && roles.has(parsed.role)) {
    return { kind: "drop" };
  }
  if (stripToolCalls && parsed.tool_calls != null) {
    const { tool_calls: _dropped, ...rest } = parsed;
    return { kind: "replace", json: JSON.stringify(rest) };
  }
  return { kind: "unchanged" };
}

function hasDroppedRoleEntry(
  entries: readonly OtlpKeyValue[],
  roles: ReadonlySet<string>,
): boolean {
  return entries.some(
    (entry) =>
      entry.key === "role" &&
      typeof entry.value.stringValue === "string" &&
      roles.has(entry.value.stringValue),
  );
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
    const res = stripSingleJsonMessage(item.stringValue, options.roles, options.stripToolCalls);
    if (res.kind === "drop") return { kind: "drop", removed: 1 };
    if (res.kind === "replace") {
      return { kind: "keep", value: { ...item, stringValue: res.json }, removed: 1 };
    }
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

function stripKvlistEntry(
  entry: OtlpKeyValue,
  options: StripOptions,
): { kind: "keep"; entry: OtlpKeyValue; removed: number } | { kind: "drop"; removed: number } {
  if (options.stripToolCalls && entry.key === "tool_calls" && hasPresentOtlpValue(entry.value)) {
    return { kind: "drop", removed: 1 };
  }

  if (entry.value.arrayValue || entry.value.kvlistValue) {
    const res = stripRolesFromOtlpChatValue({ value: entry.value, ...options });
    if (res.kind === "drop_all") return { kind: "drop", removed: res.removed };
    if (res.kind === "stripped") {
      return { kind: "keep", entry: { ...entry, value: res.value }, removed: res.removed };
    }
    return { kind: "keep", entry, removed: 0 };
  }

  if (
    (entry.key === "value" || entry.key === "messages") &&
    typeof entry.value.stringValue === "string"
  ) {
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

function stripKvlistValue(value: OtlpAnyValue, options: StripOptions): OtlpChatValueRoleStrip {
  const kvlistValue = value.kvlistValue;
  if (!kvlistValue) return { kind: "unchanged" };
  if (hasDroppedRoleEntry(kvlistValue.values, options.roles)) {
    return { kind: "drop_all", removed: 1 };
  }

  let removed = 0;
  const nextEntries: OtlpKeyValue[] = [];
  for (const entry of kvlistValue.values) {
    const res = stripKvlistEntry(entry, options);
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
