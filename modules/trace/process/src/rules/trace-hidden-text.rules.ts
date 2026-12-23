/**
 * The text a reader may not see in a trace's attributes, gathered so that visible text quoting it
 * is redacted too, in a field's name as well. Chat turns are in trace-hidden-turns.rules.ts.
 * Spec: modules/trace/specs/trace-viewer-protection.feature
 */
import {
  compileAttributePatterns,
  matchesAnyAttributePattern,
} from "@langwatch/data-privacy-contract";

import {
  extractRedactionsForObject,
  MIN_CONTAINED_REDACTION_LENGTH,
} from "../features/read/rules/trace-read-redaction.rules.ts";
import { isNestedTooDeep, MAX_CONTENT_DEPTH } from "./trace-content-depth.rules.ts";
import { createQuoteMatcher } from "./trace-quote-matcher.rules.ts";

const REDACTED = "[REDACTED]";

/** Whether a value is an object with named fields. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The object, array or string a JSON text holds, if it holds one. */
export function parseJsonText(text: string): object | string | undefined {
  if (!/^\s*[[{"]/.test(text)) return undefined;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed === "string") return parsed;

    return typeof parsed === "object" && parsed !== null ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** A hidden value's strings. A number counts once it is as long as an identifier. */
export function textsOf(value: unknown): string[] {
  return extractRedactionsForObject(value, { longNumbers: true });
}

/** Appends one by one: spreading a long list into `push` overflows the stack. */
export function pushAll<T>(list: T[], items: readonly T[]): void {
  for (const item of items) list.push(item);
}

/** The strings of every attribute a pattern hides, leaving out the ones in `except`. */
export function hiddenAttributeTexts({
  records,
  patterns,
  except,
}: {
  records: readonly unknown[];
  patterns: string[];
  except: string[];
}): string[] {
  if (patterns.length === 0) return [];
  const hidden = compileAttributePatterns(patterns);
  const excepted = compileAttributePatterns(except);

  const texts: string[] = [];
  const pending: { node: unknown; path: string; isParentHidden: boolean }[] = [];
  const queue = (node: Record<string, unknown>, prefix: string, isParentHidden: boolean) => {
    for (const [key, value] of Object.entries(node)) {
      pending.push({ node: value, path: `${prefix}${key}`, isParentHidden });
    }
  };
  for (const record of records) {
    if (isRecord(record)) queue(record, "", false);
  }

  for (let next = pending.pop(); next; next = pending.pop()) {
    const { node, path, isParentHidden } = next;
    if (matchesAnyAttributePattern(path, excepted)) continue;
    const isHidden = isParentHidden || matchesAnyAttributePattern(path, hidden);
    if (isRecord(node)) queue(node, `${path}.`, isHidden);
    else if (isHidden) pushAll(texts, textsOf(node));
  }

  return texts;
}

type QuoteMatcher = (text: string) => boolean;

/** Whether any key in a value quotes hidden text, however deep it sits. */
function hasQuotingKey(value: unknown, quotesHidden: QuoteMatcher): boolean {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const next = pending.pop();
    const node = typeof next === "string" ? parseJsonText(next) : next;
    if (typeof node === "string") pending.push(node);
    if (typeof node !== "object" || node === null) continue;
    const keys = isRecord(node) ? Object.keys(node) : [];
    if (keys.some(quotesHidden)) return true;
    pushAll<unknown>(pending, Object.values(node));
  }

  return false;
}

interface KeyRedaction<T> {
  node: T;
  quotesHidden: QuoteMatcher;
  depth: number;
}

function redactKeysInJson({ node: text, quotesHidden, depth }: KeyRedaction<string>): string {
  const parsed = parseJsonText(text);
  if (parsed === undefined) return text;
  if (isNestedTooDeep(parsed)) return hasQuotingKey(parsed, quotesHidden) ? REDACTED : text;
  const redacted = JSON.stringify(redactKeysIn({ node: parsed, quotesHidden, depth }));

  return redacted === JSON.stringify(parsed) ? text : redacted;
}

function redactKeysInRecord({
  node: record,
  quotesHidden,
  depth,
}: KeyRedaction<Record<string, unknown>>): Record<string, unknown> {
  let hiddenKeys = 0;

  return Object.fromEntries(
    Object.entries(record).map(([key, child]) => {
      const redactedChild = redactKeysIn({ node: child, quotesHidden, depth: depth + 1 });
      if (!quotesHidden(key)) return [key, redactedChild];
      hiddenKeys += 1;
      return [hiddenKeys === 1 ? REDACTED : `${REDACTED} ${hiddenKeys}`, redactedChild];
    }),
  );
}

function redactKeysIn({ node, quotesHidden, depth }: KeyRedaction<unknown>): unknown {
  if (typeof node === "string") return redactKeysInJson({ node, quotesHidden, depth });
  if (typeof node !== "object" || node === null) return node;
  if (depth >= MAX_CONTENT_DEPTH) return hasQuotingKey(node, quotesHidden) ? REDACTED : node;
  if (Array.isArray(node)) {
    return node.map((item) => redactKeysIn({ node: item, quotesHidden, depth: depth + 1 }));
  }

  return isRecord(node) ? redactKeysInRecord({ node, quotesHidden, depth }) : node;
}

/**
 * A value with the marker for every key that quotes hidden text, numbered when there are several.
 * Short hidden strings are left out: a field's name often is a common word.
 */
export function redactQuotingKeys<T>({
  value,
  redactions,
}: {
  value: T;
  redactions: ReadonlySet<string>;
}): T {
  const quotes = [...redactions].filter((text) => text.length >= MIN_CONTAINED_REDACTION_LENGTH);
  if (quotes.length === 0) return value;

  return redactKeysIn({ node: value, quotesHidden: createQuoteMatcher(quotes), depth: 0 }) as T;
}
