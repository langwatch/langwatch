/**
 * The text a reader may not see in a trace's attributes and chat turns, gathered so that visible
 * text quoting it is redacted too. Spec: modules/trace/specs/trace-viewer-protection.feature
 */
import {
  compileAttributePatterns,
  matchesAnyAttributePattern,
} from "@langwatch/data-privacy-contract";

import {
  extractRedactionsForObject,
  MIN_CONTAINED_REDACTION_LENGTH,
} from "../features/read/rules/trace-read-redaction.rules.ts";

const REDACTED = "[REDACTED]";

/** Fields that say what a turn or a tool call is: a tool's name is not limited content. */
const TURN_LABEL_KEYS: ReadonlySet<string> = new Set(["role", "type", "name", "toolName"]);
/** Fields of a turn that hold tool calls, labelled the same way. */
const TOOL_CALL_KEYS: ReadonlySet<string> = new Set(["tool_calls", "function"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The object or array a JSON string holds, if it holds one. */
function parseJsonObject(text: string): object | undefined {
  try {
    const parsed = JSON.parse(text) as unknown;

    return typeof parsed === "object" && parsed !== null ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** A hidden value's strings. A number counts once it is as long as an identifier. */
function textsOf(value: unknown): string[] {
  const text = typeof value === "number" ? String(value) : value;
  const trimmed = typeof text === "string" ? text.trim() : "";
  const isNumeric = Number.isFinite(Number(trimmed));
  if (typeof text === "string" && trimmed !== "" && isNumeric) {
    return text.length >= MIN_CONTAINED_REDACTION_LENGTH ? [text] : [];
  }

  return extractRedactionsForObject(value);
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

  const textsUnder = (node: unknown, path: string, isParentHidden: boolean): string[] => {
    if (matchesAnyAttributePattern(path, excepted)) return [];
    const isHidden = isParentHidden || matchesAnyAttributePattern(path, hidden);
    if (!isRecord(node)) return isHidden ? textsOf(node) : [];

    return Object.entries(node).flatMap(([key, value]) =>
      textsUnder(value, `${path}.${key}`, isHidden),
    );
  };

  return records.flatMap((record) =>
    isRecord(record)
      ? Object.entries(record).flatMap(([key, value]) => textsUnder(value, key, false))
      : [],
  );
}

/** What a hidden turn or tool call says, without its labels. */
function textsOfTurn(turn: unknown): string[] {
  if (Array.isArray(turn)) return turn.flatMap(textsOfTurn);
  if (!isRecord(turn)) return textsOf(turn);

  return Object.entries(turn)
    .filter(([key]) => !TURN_LABEL_KEYS.has(key))
    .flatMap(([key, value]) => (TOOL_CALL_KEYS.has(key) ? textsOfTurn(value) : textsOf(value)));
}

interface HiddenTurnRules {
  roles: ReadonlySet<string>;
  stripToolCalls: boolean;
}

function turnTextsInRecord({
  record,
  rules,
}: {
  record: Record<string, unknown>;
  rules: HiddenTurnRules;
}): string[] {
  if (typeof record.role === "string" && rules.roles.has(record.role)) return textsOfTurn(record);

  return Object.entries(record).flatMap(([key, child]) =>
    rules.stripToolCalls && key === "tool_calls"
      ? textsOfTurn(child)
      : turnTextsIn({ node: child, rules }),
  );
}

function turnTextsIn({ node, rules }: { node: unknown; rules: HiddenTurnRules }): string[] {
  const value = typeof node === "string" ? parseJsonObject(node) : node;
  if (Array.isArray(value)) return value.flatMap((item) => turnTextsIn({ node: item, rules }));

  return isRecord(value) ? turnTextsInRecord({ record: value, rules }) : [];
}

/** The strings of every chat turn in a hidden role, and of hidden tool calls, at any depth. */
export function hiddenTurnTexts({
  value,
  roles,
  stripToolCalls,
}: {
  value: unknown;
  roles: ReadonlySet<string>;
  stripToolCalls: boolean;
}): string[] {
  if (roles.size === 0 && !stripToolCalls) return [];

  return turnTextsIn({ node: value, rules: { roles, stripToolCalls } });
}

function redactKeysInJson({ text, quotes }: { text: string; quotes: readonly string[] }): string {
  const parsed = parseJsonObject(text);
  if (!parsed) return text;
  const redacted = JSON.stringify(redactKeysIn({ node: parsed, quotes }));

  return redacted === JSON.stringify(parsed) ? text : redacted;
}

function redactKeysInRecord({
  record,
  quotes,
}: {
  record: Record<string, unknown>;
  quotes: readonly string[];
}): Record<string, unknown> {
  let hiddenKeys = 0;

  return Object.fromEntries(
    Object.entries(record).map(([key, child]) => {
      const redactedChild = redactKeysIn({ node: child, quotes });
      if (!quotes.some((quote) => key.includes(quote))) return [key, redactedChild];
      hiddenKeys += 1;
      return [hiddenKeys === 1 ? REDACTED : `${REDACTED} ${hiddenKeys}`, redactedChild];
    }),
  );
}

function redactKeysIn({ node, quotes }: { node: unknown; quotes: readonly string[] }): unknown {
  if (typeof node === "string") return redactKeysInJson({ text: node, quotes });
  if (Array.isArray(node)) return node.map((item) => redactKeysIn({ node: item, quotes }));

  return isRecord(node) ? redactKeysInRecord({ record: node, quotes }) : node;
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

  return redactKeysIn({ node: value, quotes }) as T;
}
