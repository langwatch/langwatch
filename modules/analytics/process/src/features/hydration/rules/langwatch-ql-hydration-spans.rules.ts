/**
 * The values `span_output`, `max_tool_repeats`, `tool_names` and `first_user_message` compute
 * from a trace's spans and input: plain reads of stored fields, no renderer of their own. ADR-248.
 * @see specs/lwql/online-evaluation-functions.feature
 */

import type { LegacySpanInputOutput, Span, Trace } from "@langwatch/trace-contract";
import {
  coerceToChatMessages,
  extractReadableText,
  parseContentBlocks,
} from "@langwatch/trace-contract/transcript";

import {
  parseLangWatchQLJsonPath,
  readLangWatchQLJsonPath,
} from "../../app-functions/rules/langwatch-ql-json-path.rules.ts";
import {
  type LangWatchQLComputedValue,
  LWQL_NOT_RESOLVED,
} from "./langwatch-ql-hydration-plan.rules.ts";

/** A captured input or output as the plain JSON value it carries; a list holds each item's. */
function plainValue(captured: LegacySpanInputOutput): unknown {
  if (captured.type === "list") return captured.value.map((item) => plainValue(item));
  return captured.value;
}

/** A text read below the root, as the JSON it holds; undefined when it holds none. */
function parsedText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The trace's spans under this exact name, the one that started last first. */
function findSpansNamedLatestFirst({
  trace,
  spanName,
}: {
  trace: Trace;
  spanName: string;
}): Span[] {
  return (trace.spans ?? [])
    .filter((span) => span.name === spanName)
    .toSorted((a, b) => b.timestamps.started_at - a.timestamps.started_at);
}

/**
 * `span_output`: the named span's output at the path. No span of that name is an unresolved
 * key; a span with no output, or a path naming nothing in it, resolves to null.
 */
export function computeSpanOutput({
  trace,
  spanName,
  path,
}: {
  trace: Trace;
  spanName: string;
  path: string;
}): LangWatchQLComputedValue {
  const [span] = findSpansNamedLatestFirst({ trace, spanName });
  if (!span) return LWQL_NOT_RESOLVED;
  const segments = parseLangWatchQLJsonPath(path);
  if (segments === null) {
    throw new Error(`lwql hydration: "span_output" was given a path it cannot read: ${path}`);
  }
  const resolvedNull = { value: null, isTruncated: false, isResolved: true } as const;
  if (!span.output) return resolvedNull;
  const whole = plainValue(span.output);
  const root = segments.length > 0 && typeof whole === "string" ? parsedText(whole) : whole;
  const found = readLangWatchQLJsonPath({ value: root, segments });
  if (found === undefined || found === null) return resolvedNull;
  const value = typeof found === "string" ? found : JSON.stringify(found);
  return { value, isTruncated: false, isResolved: true };
}

/** JSON with object keys sorted at every depth, so two inputs equal in content compare equal. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** `max_tool_repeats`: the size of the largest group of tool spans sharing a name and input. */
export function computeMaxToolRepeats({ trace }: { trace: Trace }): number {
  const counts = new Map<string, number>();
  let most = 0;
  for (const span of trace.spans ?? []) {
    if (span.type !== "tool") continue;
    const input = span.input ? plainValue(span.input) : null;
    const key = `${JSON.stringify(span.name ?? "")}:${canonicalJson(input)}`;
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    if (count > most) most = count;
  }
  return most;
}

/** `tool_names`: each tool span's name once, in the order the trace first called it; none, null. */
export function computeToolNames({ trace }: { trace: Trace }): string | null {
  const names = (trace.spans ?? [])
    .filter((span) => span.type === "tool" && (span.name ?? "") !== "")
    .toSorted((a, b) => a.timestamps.started_at - b.timestamps.started_at)
    .map((span) => span.name ?? "");
  const distinct = [...new Set(names)];
  return distinct.length === 0 ? null : distinct.join(", ");
}

/**
 * The earliest user text in one captured input: the first user message of a chat history, or
 * the readable text of anything else. Empty when it holds no user text.
 */
export function firstUserText(raw: string | null | undefined): string {
  if (!raw || isEmptyContainer(raw)) return "";
  const chat = coerceToChatMessages(raw);
  if (!chat) return extractReadableText(raw, "user").trim();
  for (const message of chat) {
    if (message.role !== "user") continue;
    const text = parseContentBlocks(message.content)
      .flatMap((block) => (block.kind === "text" ? [block.text] : []))
      .join("\n")
      .trim();
    if (text !== "") return text;
  }
  return "";
}

/** An input that is only an empty JSON list or object, such as `[]` or `{}`. */
function isEmptyContainer(raw: string): boolean {
  return /^\s*(?:\[\s*\]|\{\s*\})\s*$/.test(raw);
}
