import {
  CONTENT_KEY_CATALOG,
  type ContentCategory,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";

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
  /** The value with each piece replaced by its stored text, given in piece order. */
  rebuild: (stored: readonly (string | undefined)[]) => string;
}>;

const SKIPPED_ROLES: Partial<Record<ContentCategory, readonly string[]>> = {
  system: ["system", "developer"],
  tools: ["tool", "function"],
};

/** Deeper JSON is left to the floor rather than walked. */
const MAX_JSON_DEPTH = 64;
/** JSON held in a string held in a string, this many levels down at most. */
const MAX_STRING_NESTING = 4;
/** Objects tried per text when looking for JSON inside prose. */
const MAX_EMBEDDED_ATTEMPTS = 256;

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
  if (scope.fields.size === 0) {
    return scope.skippedRoles.size === 0 ? wholeText(value) : skipOnlyText(value, scope);
  }
  if (key !== null && namesField(key, scope.fields)) return wholeText(value);
  const walk: Walk = { scope, pieces: [], nesting: 0 };
  return fromTemplate({ template: fieldTemplate(value, walk), pieces: walk.pieces });
}

function wholeText(value: string): ScopedText {
  return { pieces: [value], whole: true, rebuild: (stored) => stored[0] ?? value };
}

function noText(value: string): ScopedText {
  return { pieces: [], whole: false, rebuild: () => value };
}

/** An attribute named for a field, by its full key or its last dotted segment. */
function namesField(key: string, fields: ReadonlySet<string>): boolean {
  return fields.has(key) || fields.has(key.slice(key.lastIndexOf(".") + 1));
}

type Template = { source: string; edits: Edit[] };
type Edit = { start: number; end: number; slot: Slot };
type Slot =
  | { kind: "piece"; index: number }
  | { kind: "nested"; decoded: string; template: Template };

/** One value's walk: pieces are numbered across it, nested templates included. */
type Walk = { scope: PiiModelScope; pieces: string[]; nesting: number };

function fromTemplate({ template, pieces }: { template: Template; pieces: string[] }): ScopedText {
  if (pieces.length === 0) return noText(template.source);
  return {
    pieces,
    whole: false,
    rebuild: (stored) => render({ template, pieces, stored }),
  };
}

function render({
  template,
  pieces,
  stored,
}: {
  template: Template;
  pieces: readonly string[];
  stored: readonly (string | undefined)[];
}): string {
  let out = "";
  let position = 0;
  for (const edit of template.edits) {
    out += template.source.slice(position, edit.start);
    out += replacementOf({ edit, source: template.source, pieces, stored });
    position = edit.end;
  }
  return out + template.source.slice(position);
}

/** An unchanged value keeps its original bytes; a changed one is written as a JSON string. */
function replacementOf({
  edit,
  source,
  pieces,
  stored,
}: {
  edit: Edit;
  source: string;
  pieces: readonly string[];
  stored: readonly (string | undefined)[];
}): string {
  const original = source.slice(edit.start, edit.end);
  if (edit.slot.kind === "piece") {
    const before = pieces[edit.slot.index];
    const next = stored[edit.slot.index] ?? before;
    return next === before ? original : JSON.stringify(next);
  }
  const inner = render({ template: edit.slot.template, pieces, stored });
  return inner === edit.slot.decoded ? original : JSON.stringify(inner);
}

/** Under a field rule: the listed keys' strings in `text`, as JSON or JSON inside prose. */
function fieldTemplate(text: string, walk: Walk): Template {
  const template: Template = { source: text, edits: [] };
  const mentionsField = [...walk.scope.fields].some((field) => text.includes(field));
  if (walk.nesting > MAX_STRING_NESTING || !mentionsField) return template;
  const whole = parseWholeJson(text);
  if (whole !== null) {
    walkFields({ node: whole, underField: false, walk, template });
    return template;
  }
  let from = text.indexOf("{");
  for (let attempt = 0; from !== -1 && attempt < MAX_EMBEDDED_ATTEMPTS; attempt++) {
    const parsed = parseJsonAt(text, from);
    if (parsed?.node.kind === "object") {
      walkFields({ node: parsed.node, underField: false, walk, template });
      from = text.indexOf("{", parsed.end);
    } else {
      from = text.indexOf("{", from + 1);
    }
  }
  return template;
}

function walkFields({
  node,
  underField,
  walk,
  template,
}: {
  node: JsonNode;
  underField: boolean;
  walk: Walk;
  template: Template;
}): void {
  if (node.kind === "object") {
    if (isSkippedMessage(node, walk.scope)) return;
    for (const entry of node.entries) {
      const under = underField || walk.scope.fields.has(entry.key);
      walkFields({ node: entry.value, underField: under, walk, template });
    }
  } else if (node.kind === "array") {
    for (const item of node.items) walkFields({ node: item, underField, walk, template });
  } else if (node.kind === "string" && node.value.length > 0) {
    template.edits.push(...stringEdits({ node, underField, walk }));
  }
}

/** A listed value is one piece; any other string may hold JSON with listed keys. */
function stringEdits({
  node,
  underField,
  walk,
}: {
  node: StringNode;
  underField: boolean;
  walk: Walk;
}): Edit[] {
  if (underField) return [pieceEdit(node, walk.pieces)];
  const nested = fieldTemplate(node.value, { ...walk, nesting: walk.nesting + 1 });
  if (nested.edits.length === 0) return [];
  return [
    {
      start: node.start,
      end: node.end,
      slot: { kind: "nested", decoded: node.value, template: nested },
    },
  ];
}

function pieceEdit(node: StringNode, pieces: string[]): Edit {
  pieces.push(node.value);
  return { start: node.start, end: node.end, slot: { kind: "piece", index: pieces.length - 1 } };
}

/**
 * Skipped categories with no field rule: JSON holding a skipped message sends every string
 * outside it; any other value goes whole, as it does with no rule.
 */
function skipOnlyText(value: string, scope: PiiModelScope): ScopedText {
  const root = parseWholeJson(value);
  if (root === null) return wholeText(value);
  const pieces: string[] = [];
  const template: Template = { source: value, edits: [] };
  const skipped = walkOutsideSkipped({ node: root, scope, pieces, template });
  return skipped ? fromTemplate({ template, pieces }) : wholeText(value);
}

/** Collects every string outside a skipped message; true when one was skipped. */
function walkOutsideSkipped({
  node,
  scope,
  pieces,
  template,
}: {
  node: JsonNode;
  scope: PiiModelScope;
  pieces: string[];
  template: Template;
}): boolean {
  if (node.kind === "string") {
    if (node.value.length > 0) template.edits.push(pieceEdit(node, pieces));
    return false;
  }
  if (node.kind === "scalar") return false;
  if (node.kind === "object" && isSkippedMessage(node, scope)) return true;
  const children = node.kind === "object" ? node.entries.map((entry) => entry.value) : node.items;
  let skipped = false;
  for (const child of children) {
    skipped = walkOutsideSkipped({ node: child, scope, pieces, template }) || skipped;
  }
  return skipped;
}

function isSkippedMessage(node: ObjectNode, scope: PiiModelScope): boolean {
  if (scope.skippedRoles.size === 0) return false;
  const role = node.entries.find((entry) => entry.key === "role")?.value;
  return role?.kind === "string" && scope.skippedRoles.has(role.value);
}

type StringNode = { kind: "string"; start: number; end: number; value: string };
type ObjectNode = { kind: "object"; entries: { key: string; value: JsonNode }[] };
type JsonNode = StringNode | ObjectNode | { kind: "array"; items: JsonNode[] } | { kind: "scalar" };
type Parsed<N extends JsonNode = JsonNode> = { node: N; end: number };

/** `text` as one JSON object or array with only whitespace around it, else null. */
function parseWholeJson(text: string): JsonNode | null {
  const start = skipWhitespace(text, 0);
  const first = text[start];
  if (first !== "{" && first !== "[") return null;
  const parsed = parseJsonAt(text, start);
  if (parsed === null || skipWhitespace(text, parsed.end) !== text.length) return null;
  return parsed.node;
}

/** The JSON value starting at `start`, with string offsets into `text`; null when invalid. */
function parseJsonAt(text: string, start: number): Parsed | null {
  try {
    return parseValue({ text, at: start, depth: 0 });
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

/** Every parse failure is a SyntaxError, as JSON.parse's own are. */
function invalidJson(): SyntaxError {
  return SyntaxError("Invalid JSON");
}

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const LITERALS = ["true", "false", "null"] as const;

function parseValue({ text, at, depth }: { text: string; at: number; depth: number }): Parsed {
  if (depth > MAX_JSON_DEPTH) throw invalidJson();
  const i = skipWhitespace(text, at);
  const c = text[i];
  if (c === '"') return parseString(text, i);
  if (c === "{") return parseObject({ text, start: i, depth });
  if (c === "[") return parseArray({ text, start: i, depth });
  const literal = LITERALS.find((candidate) => text.startsWith(candidate, i));
  if (literal !== undefined) return { node: { kind: "scalar" }, end: i + literal.length };
  NUMBER.lastIndex = i;
  const number = NUMBER.exec(text);
  if (number === null || number[0].length === 0) throw invalidJson();
  return { node: { kind: "scalar" }, end: i + number[0].length };
}

function parseString(text: string, start: number): Parsed<StringNode> {
  let escaped = false;
  for (let j = start + 1; j < text.length; j++) {
    const code = text.charCodeAt(j);
    if (code === 0x5c) {
      escaped = true;
      j++;
    } else if (code === 0x22) {
      const literal = text.slice(start, j + 1);
      const value = escaped ? decodeEscaped(literal) : literal.slice(1, -1);
      return { node: { kind: "string", start, end: j + 1, value }, end: j + 1 };
    } else if (code < 0x20) {
      throw invalidJson();
    }
  }
  throw invalidJson();
}

function decodeEscaped(literal: string): string {
  try {
    return JSON.parse(literal) as string;
  } catch {
    throw invalidJson();
  }
}

function parseObject({
  text,
  start,
  depth,
}: {
  text: string;
  start: number;
  depth: number;
}): Parsed {
  const entries: ObjectNode["entries"] = [];
  let i = skipWhitespace(text, start + 1);
  if (text[i] === "}") return { node: { kind: "object", entries }, end: i + 1 };
  while (i < text.length) {
    if (text[i] !== '"') break;
    const key = parseString(text, i);
    i = skipWhitespace(text, key.end);
    if (text[i] !== ":") break;
    const value = parseValue({ text, at: i + 1, depth: depth + 1 });
    entries.push({ key: key.node.value, value: value.node });
    i = skipWhitespace(text, value.end);
    if (text[i] === "}") return { node: { kind: "object", entries }, end: i + 1 };
    if (text[i] !== ",") break;
    i = skipWhitespace(text, i + 1);
  }
  throw invalidJson();
}

function parseArray({
  text,
  start,
  depth,
}: {
  text: string;
  start: number;
  depth: number;
}): Parsed {
  const items: JsonNode[] = [];
  let i = skipWhitespace(text, start + 1);
  if (text[i] === "]") return { node: { kind: "array", items }, end: i + 1 };
  while (i < text.length) {
    const value = parseValue({ text, at: i, depth: depth + 1 });
    items.push(value.node);
    i = skipWhitespace(text, value.end);
    if (text[i] === "]") return { node: { kind: "array", items }, end: i + 1 };
    if (text[i] !== ",") break;
    i++;
  }
  throw invalidJson();
}

function skipWhitespace(text: string, from: number): number {
  let i = from;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (code !== 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return i;
    i++;
  }
  return i;
}
