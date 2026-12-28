import {
  CONTENT_KEY_CATALOG,
  type ContentCategory,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { OtlpAnyValue } from "@langwatch/otlp/trace-request";

import {
  type Edit,
  nestedEdit,
  pieceEdit,
  pieceFieldsOf,
  rawEdits,
  render,
  type Template,
} from "./json-template.rules.ts";
import {
  type JsonNode,
  type ObjectNode,
  parseJsonAt,
  parseWholeJson,
  type StringNode,
  TOO_DEEP,
} from "./offset-json.rules.ts";

/**
 * What a Strict pass may send the PII redaction model under a field rule
 * (pii-model-field-scope.feature). Text left out keeps the native floor only.
 */
export type PiiModelScope = Readonly<{
  /** JSON keys whose string values alone are sent; empty sends every text outside a skip. */
  fields: ReadonlySet<string>;
  /** Attribute keys of the skipped categories. */
  skippedKeys: ReadonlySet<string>;
  /** Chat message roles of the skipped categories: such a message is never sent. */
  skippedRoles: ReadonlySet<string>;
}>;

/** No field rule: every text goes to the model whole. */
export const UNSCOPED_PII_MODEL: PiiModelScope = {
  fields: new Set(),
  skippedKeys: new Set(),
  skippedRoles: new Set(),
};

/** One value split into the pieces the model reads, and how to put their answers back. */
export type ScopedText = Readonly<{
  pieces: readonly string[];
  /** The value sent whole, as with no field rule. */
  whole: boolean;
  /** Per piece, the listed field's key the piece is the value of; none for other pieces. */
  fields: readonly (string | undefined)[];
  /** The value with each piece replaced by its stored text, given in piece order. */
  rebuild: (stored: readonly (string | undefined)[]) => string;
}>;

const SKIPPED_ROLES: Partial<Record<ContentCategory, readonly string[]>> = {
  system: ["system", "developer"],
  tools: ["tool", "function"],
};

/**
 * Keys naming a chat message's role, with the keys that make such an object a message rather
 * than a business record: OpenAI-style `role`, LangChain's `type` (`model_dump`,
 * `message_to_dict`) and the class path in `id` (`dumpd`).
 */
const ROLE_KEYS: ReadonlyMap<string, readonly string[]> = new Map([
  ["role", ["content", "parts", "tool_calls", "tool_call_id", "function_call"]],
  ["type", ["content", "data", "tool_calls", "tool_call_id", "additional_kwargs"]],
  ["id", ["kwargs"]],
]);

/** Words whose absence proves a text holds no chat message (`kwargs` stands in for `id`). */
const MESSAGE_HINTS = ["role", "type", "kwargs"];

/** LangChain class names for the roles a category can skip, as the transcript reads them. */
const LANGCHAIN_ROLES: ReadonlyMap<string, string> = new Map([
  ["SystemMessage", "system"],
  ["SystemMessageChunk", "system"],
  ["ToolMessage", "tool"],
  ["ToolMessageChunk", "tool"],
  ["FunctionMessage", "function"],
  ["FunctionMessageChunk", "function"],
]);

/** JSON held in a string held in a string, this many levels down at most. */
const MAX_STRING_NESTING = 4;
/** Failed parses per text when looking for JSON inside prose. */
const MAX_FAILED_ATTEMPTS = 256;
/** Characters failed parses may read, as a multiple of the text's length: keeps a scan linear. */
const FAILED_READ_FACTOR = 4;

export function piiModelScopeOf(pii: ResolvedDataPrivacy["pii"]): PiiModelScope {
  const skipped = pii.skipCategories ?? [];
  return {
    fields: new Set(pii.fields ?? []),
    skippedKeys: new Set(skipped.flatMap((category) => CONTENT_KEY_CATALOG[category])),
    skippedRoles: new Set(skipped.flatMap((category) => SKIPPED_ROLES[category] ?? [])),
  };
}

/**
 * The pieces of one value the model reads. `key` is the attribute name, or null for free
 * text such as a status message or a log body. JSON stays valid: a piece is a string value,
 * written back as a JSON string, and an unchanged piece keeps its original bytes.
 */
export function scopedTextOf({
  key,
  value,
  scope,
}: {
  key: string | null;
  value: string;
  scope: PiiModelScope;
}): ScopedText {
  if (key !== null && scope.skippedKeys.has(key)) return noText(value);
  const walk: Walk = { scope, pieces: [], nesting: 0 };
  const named = key === null ? [] : listedNamesOf(key, scope.fields).slice(0, 1);
  const readsAll = scope.fields.size === 0 || named.length > 0;
  if (!readsAll) return fromTemplate({ template: fieldTemplate(value, walk), pieces: walk.pieces });
  if (scope.skippedRoles.size === 0) return wholeText(value, named);
  const collected = collectTemplate(value, walk);
  if (collected.deep) return noText(value);
  if (!collected.withheld) return wholeText(value, named);
  return fromTemplate({ template: collected.template, pieces: walk.pieces });
}

/** `fields`: the listed name the attribute is named for, when it is, which labels its value. */
function wholeText(value: string, fields: readonly string[]): ScopedText {
  return { pieces: [value], whole: true, fields, rebuild: (stored) => stored[0] ?? value };
}

function noText(value: string): ScopedText {
  return { pieces: [], whole: false, fields: [], rebuild: () => value };
}

/** The listed names an attribute is named for: its full key, then its last dotted segment. */
export function listedNamesOf(key: string, fields: ReadonlySet<string>): string[] {
  return [key, key.slice(key.lastIndexOf(".") + 1)].filter((name) => fields.has(name));
}

/** Whether `text` may hold one of `names` as a JSON key, literally or spelled with escapes. */
function mayHoldKey(text: string, names: Iterable<string>): boolean {
  if (text.includes("\\")) return true;
  for (const name of names) if (text.includes(name)) return true;
  return false;
}

/** One value's walk: pieces are numbered across it, nested templates included. */
type Walk = { scope: PiiModelScope; pieces: string[]; nesting: number };

function fromTemplate({ template, pieces }: { template: Template; pieces: string[] }): ScopedText {
  if (pieces.length === 0) return noText(template.source);
  const fields = pieceFieldsOf(template);
  return {
    pieces,
    whole: false,
    fields: pieces.map((_, index) => fields.get(index)),
    rebuild: (stored) => render({ template, pieces, stored }),
  };
}

/** Under a field rule: the listed keys' strings in `text`, as JSON or JSON inside prose. */
function fieldTemplate(text: string, walk: Walk): Template {
  const template: Template = { source: text, edits: [] };
  if (!mayHoldKey(text, walk.scope.fields)) return template;
  if (walk.nesting > MAX_STRING_NESTING) return unwalkedTemplate(text, walk);
  const whole = parseWholeJson(text);
  if (whole === TOO_DEEP) return unwalkedTemplate(text, walk);
  if (whole !== null) {
    walkFields({ node: whole, path: [], walk, template });
    return template;
  }
  const mark = walk.pieces.length;
  const scan = scanObjects({
    text,
    visit: ({ node }) => walkFields({ node, path: [], walk, template }),
  });
  if (scan === "done") return template;
  walk.pieces.length = mark;
  return unwalkedTemplate(text, walk);
}

/**
 * A text the field walk could not finish (too deep, or too many broken objects): sent whole,
 * as with no field rule, so a listed value never drops to the floor. With skipped roles it
 * sends nothing, since a skipped message could hide in the unread part.
 */
function unwalkedTemplate(text: string, walk: Walk): Template {
  const template: Template = { source: text, edits: [] };
  if (walk.scope.skippedRoles.size > 0) return template;
  template.edits.push(...rawEdits({ text, start: 0, end: text.length, pieces: walk.pieces }));
  return template;
}

type FoundObject = { node: ObjectNode; start: number; end: number };

/**
 * Visits each JSON object written into prose, in order. Only failed parses count toward the
 * caps (their number, and the characters they read), so valid objects are read to the end.
 * `stopped`: an object was too deep, or a cap was reached, so part of the text was not read.
 */
function scanObjects({
  text,
  visit,
}: {
  text: string;
  visit: (found: FoundObject) => void;
}): "done" | "stopped" {
  let failures = 0;
  let failedReads = 0;
  let from = text.indexOf("{");
  while (from !== -1) {
    if (failures >= MAX_FAILED_ATTEMPTS) return "stopped";
    if (failedReads > text.length * FAILED_READ_FACTOR) return "stopped";
    const parsed = parseJsonAt(text, from);
    if (parsed === TOO_DEEP) return "stopped";
    if ("invalid" in parsed || parsed.node.kind !== "object") {
      failures++;
      failedReads += "invalid" in parsed ? parsed.readTo - from : 0;
      from = text.indexOf("{", from + 1);
      continue;
    }
    visit({ node: parsed.node, start: from, end: parsed.end });
    from = text.indexOf("{", parsed.end);
  }
  return "done";
}

/**
 * `path`: under a listed key, the innermost listed key and the keys below it, through arrays
 * (`first_name`, `value`); empty outside every listed key. Joined, it labels a value.
 */
function walkFields({
  node,
  path,
  walk,
  template,
}: {
  node: JsonNode;
  path: readonly string[];
  walk: Walk;
  template: Template;
}): void {
  if (node.kind === "object") {
    if (isSkippedMessage(node, walk.scope)) return;
    for (const entry of node.entries) {
      const below = pathBelow({ path, key: entry.key, fields: walk.scope.fields });
      walkFields({ node: entry.value, path: below, walk, template });
    }
  } else if (node.kind === "array") {
    for (const item of node.items) walkFields({ node: item, path, walk, template });
  } else if (node.kind === "string" && node.value.length > 0) {
    template.edits.push(...stringEdits({ node, path, walk }));
  }
}

/** An entry's path: its key alone when listed, else its key below a listed parent's path. */
function pathBelow({
  path,
  key,
  fields,
}: {
  path: readonly string[];
  key: string;
  fields: ReadonlySet<string>;
}): readonly string[] {
  if (fields.has(key)) return [key];
  if (path.length === 0) return path;
  return [...path, key];
}

/** A listed value is read but for skipped messages; any other string may hold listed keys. */
function stringEdits({
  node,
  path,
  walk,
}: {
  node: StringNode;
  path: readonly string[];
  walk: Walk;
}): Edit[] {
  if (path.length > 0) {
    const { edit } = collectString(node, walk, path.join("."));
    return edit === null ? [] : [edit];
  }
  const nested = fieldTemplate(node.value, { ...walk, nesting: walk.nesting + 1 });
  if (nested.edits.length === 0) return [];
  return [nestedEdit(node, nested)];
}

/**
 * Text read whole but for skipped messages, found in JSON, in JSON held in strings and in
 * JSON inside prose. `withheld`: some text was kept from the model. `deep`: structured text
 * was too deep to walk, so the role exclusion could not be applied.
 */
type Collected = { template: Template; withheld: boolean; deep: boolean };

function collectTemplate(text: string, walk: Walk): Collected {
  const template: Template = { source: text, edits: [] };
  if (!mayHoldKey(text, MESSAGE_HINTS)) return { template, withheld: false, deep: false };
  if (walk.nesting > MAX_STRING_NESTING) return { template, withheld: true, deep: true };
  const whole = parseWholeJson(text);
  if (whole === TOO_DEEP) return { template, withheld: true, deep: true };
  if (whole === null) return collectProse(text, walk);
  return { template, withheld: collectJson({ node: whole, walk, template }), deep: false };
}

/**
 * A string sent as one piece, or as its nested pieces when it holds a skipped message. `field`:
 * the key a listed value sits under.
 */
function collectString(
  node: StringNode,
  walk: Walk,
  field?: string,
): { edit: Edit | null; withheld: boolean } {
  if (walk.scope.skippedRoles.size === 0) {
    return { edit: pieceEdit(node, walk.pieces, field), withheld: false };
  }
  const mark = walk.pieces.length;
  const nested = collectTemplate(node.value, { ...walk, nesting: walk.nesting + 1 });
  if (nested.withheld && !nested.deep) {
    return { edit: nestedEdit(node, nested.template), withheld: true };
  }
  walk.pieces.length = mark;
  if (nested.deep) return { edit: null, withheld: true };
  return { edit: pieceEdit(node, walk.pieces, field), withheld: false };
}

/** Collects every string outside a skipped message; true when some text was withheld. */
function collectJson({
  node,
  walk,
  template,
}: {
  node: JsonNode;
  walk: Walk;
  template: Template;
}): boolean {
  if (node.kind === "string") {
    if (node.value.length === 0) return false;
    const { edit, withheld } = collectString(node, walk);
    if (edit !== null) template.edits.push(edit);
    return withheld;
  }
  if (node.kind === "scalar") return false;
  if (node.kind === "object" && isSkippedMessage(node, walk.scope)) return true;
  const children = node.kind === "object" ? node.entries.map((entry) => entry.value) : node.items;
  let withheld = false;
  for (const child of children) {
    withheld = collectJson({ node: child, walk, template }) || withheld;
  }
  return withheld;
}

/** Prose holding JSON objects: the prose and every object without a skipped message are read. */
function collectProse(text: string, walk: Walk): Collected {
  const template: Template = { source: text, edits: [] };
  let withheld = false;
  let position = 0;
  const scan = scanObjects({
    text,
    visit: ({ node, start, end }) => {
      const pieceMark = walk.pieces.length;
      const editMark = template.edits.length;
      const holdsSkipped = collectJson({ node, walk, template });
      walk.pieces.length = pieceMark;
      template.edits.length = editMark;
      if (!holdsSkipped) return;
      template.edits.push(...rawEdits({ text, start: position, end: start, pieces: walk.pieces }));
      collectJson({ node, walk, template });
      position = end;
      withheld = true;
    },
  });
  if (scan === "stopped") return { template, withheld: true, deep: true };
  if (withheld) {
    template.edits.push(
      ...rawEdits({ text, start: position, end: text.length, pieces: walk.pieces }),
    );
  }
  return { template, withheld, deep: false };
}

/**
 * A chat message whose role is skipped. Every role entry counts, so a duplicate key cannot
 * hide a skipped role; a record with a business `role` and no message keys is no message.
 */
function isSkippedMessage(node: ObjectNode, scope: PiiModelScope): boolean {
  if (scope.skippedRoles.size === 0) return false;
  const keys = new Set(node.entries.map((entry) => entry.key));
  return node.entries.some(({ key, value }) => {
    const messageKeys = ROLE_KEYS.get(key);
    if (messageKeys === undefined) return false;
    if (!scope.skippedRoles.has(roleNameOf({ key, value }))) return false;
    return messageKeys.some((messageKey) => keys.has(messageKey));
  });
}

/**
 * The role an entry names, or "" for none. `role` and `type` count only as strings, `type`
 * also as a LangChain class; `id` only as a class path ending in a LangChain message class.
 */
function roleNameOf({ key, value }: { key: string; value: JsonNode }): string {
  if (key === "id") {
    const last = value.kind === "array" ? value.items.at(-1) : undefined;
    return last?.kind === "string" ? (LANGCHAIN_ROLES.get(last.value) ?? "") : "";
  }
  if (value.kind !== "string") return "";
  return key === "type" ? (LANGCHAIN_ROLES.get(value.value) ?? value.value) : value.value;
}

function otlpEntryRole(key: string, value: OtlpAnyValue): string {
  if (key === "id") {
    const last = value.arrayValue?.values.at(-1);
    return typeof last?.stringValue === "string"
      ? (LANGCHAIN_ROLES.get(last.stringValue) ?? "")
      : "";
  }
  if (typeof value.stringValue !== "string") return "";
  return key === "type"
    ? (LANGCHAIN_ROLES.get(value.stringValue) ?? value.stringValue)
    : value.stringValue;
}

/** Whether a structured OTLP `kvlistValue` has the shape of a chat message. */
export function isOtlpChatMessage(
  entries: readonly { key: string; value: OtlpAnyValue }[],
): boolean {
  const keys = new Set(entries.map((entry) => entry.key));
  return entries.some(({ key, value }) => {
    const messageKeys = ROLE_KEYS.get(key);
    if (messageKeys === undefined || otlpEntryRole(key, value).length === 0) return false;
    return messageKeys.some((messageKey) => keys.has(messageKey));
  });
}

/** Whether a structured OTLP `kvlistValue` is a chat message whose role is in `roles`. */
export function isOtlpMessageWithRoles(
  entries: readonly { key: string; value: OtlpAnyValue }[],
  roles: ReadonlySet<string>,
): boolean {
  if (roles.size === 0) return false;
  const keys = new Set(entries.map((entry) => entry.key));
  return entries.some(({ key, value }) => {
    const messageKeys = ROLE_KEYS.get(key);
    if (messageKeys === undefined || !roles.has(otlpEntryRole(key, value))) return false;
    return messageKeys.some((messageKey) => keys.has(messageKey));
  });
}

/** Whether a structured OTLP `kvlistValue` represents a chat message whose role is skipped. */
export function isSkippedOtlpMessage(
  entries: readonly { key: string; value: OtlpAnyValue }[],
  scope: PiiModelScope,
): boolean {
  return isOtlpMessageWithRoles(entries, scope.skippedRoles);
}

function jsonRecordEntryRole(key: string, value: unknown): string {
  if (key === "id") {
    const last = Array.isArray(value) ? value.at(-1) : undefined;
    return typeof last === "string" ? (LANGCHAIN_ROLES.get(last) ?? "") : "";
  }
  if (typeof value !== "string") return "";
  return key === "type" ? (LANGCHAIN_ROLES.get(value) ?? value) : value;
}

/** Whether a parsed plain JSON record has the shape of a chat message. */
export function isJsonRecordChatMessage(record: Record<string, unknown>): boolean {
  return Object.entries(record).some(([key, value]) => {
    const messageKeys = ROLE_KEYS.get(key);
    if (messageKeys === undefined || jsonRecordEntryRole(key, value).length === 0) return false;
    return messageKeys.some((messageKey) => Object.hasOwn(record, messageKey));
  });
}

/** Whether a parsed plain JSON record is a chat message whose role is in `roles`. */
export function isJsonRecordMessageWithRoles(
  record: Record<string, unknown>,
  roles: ReadonlySet<string>,
): boolean {
  if (roles.size === 0) return false;
  return Object.entries(record).some(([key, value]) => {
    const messageKeys = ROLE_KEYS.get(key);
    if (messageKeys === undefined || !roles.has(jsonRecordEntryRole(key, value))) return false;
    return messageKeys.some((messageKey) => Object.hasOwn(record, messageKey));
  });
}
