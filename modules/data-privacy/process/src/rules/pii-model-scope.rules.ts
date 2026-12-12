import {
  CONTENT_KEY_CATALOG,
  type ContentCategory,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";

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
  /** The value with each piece replaced by its stored text, given in piece order. */
  rebuild: (stored: readonly (string | undefined)[]) => string;
}>;

const SKIPPED_ROLES: Partial<Record<ContentCategory, readonly string[]>> = {
  system: ["system", "developer"],
  tools: ["tool", "function"],
};

/** Keys that make an object with a `role` a chat message rather than a business record. */
const CHAT_MESSAGE_KEYS = new Set([
  "content",
  "parts",
  "tool_calls",
  "tool_call_id",
  "function_call",
]);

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
  const walk: Walk = { scope, pieces: [], nesting: 0 };
  const readsAll = scope.fields.size === 0 || (key !== null && namesField(key, scope.fields));
  if (!readsAll) return fromTemplate({ template: fieldTemplate(value, walk), pieces: walk.pieces });
  if (scope.skippedRoles.size === 0) return wholeText(value);
  const collected = collectTemplate(value, walk);
  if (collected.deep) return noText(value);
  if (!collected.withheld) return wholeText(value);
  return fromTemplate({ template: collected.template, pieces: walk.pieces });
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

/** Whether `text` may hold one of `names` as a JSON key, literally or spelled with escapes. */
function mayHoldKey(text: string, names: Iterable<string>): boolean {
  if (text.includes("\\")) return true;
  for (const name of names) if (text.includes(name)) return true;
  return false;
}

type Template = { source: string; edits: Edit[] };
type Edit = { start: number; end: number; slot: Slot };
/** `piece` is a JSON string value, `raw` a stretch of prose, `nested` JSON inside a string. */
type Slot =
  | { kind: "piece"; index: number }
  | { kind: "raw"; index: number }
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
  if (edit.slot.kind === "raw") return stored[edit.slot.index] ?? original;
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
  if (walk.nesting > MAX_STRING_NESTING || !mayHoldKey(text, walk.scope.fields)) return template;
  const whole = parseWholeJson(text);
  if (whole === TOO_DEEP && walk.scope.skippedRoles.size > 0) return template;
  if (whole !== null && whole !== TOO_DEEP) {
    walkFields({ node: whole, underField: false, walk, template });
    return template;
  }
  let from = text.indexOf("{");
  for (let attempt = 0; from !== -1 && attempt < MAX_EMBEDDED_ATTEMPTS; attempt++) {
    const parsed = parseJsonAt(text, from);
    if (parsed !== null && parsed !== TOO_DEEP && parsed.node.kind === "object") {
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

/** A listed value is read but for skipped messages; any other string may hold listed keys. */
function stringEdits({
  node,
  underField,
  walk,
}: {
  node: StringNode;
  underField: boolean;
  walk: Walk;
}): Edit[] {
  if (underField) {
    const { edit } = collectString(node, walk);
    return edit === null ? [] : [edit];
  }
  const nested = fieldTemplate(node.value, { ...walk, nesting: walk.nesting + 1 });
  if (nested.edits.length === 0) return [];
  return [nestedEdit(node, nested)];
}

function nestedEdit(node: StringNode, template: Template): Edit {
  return {
    start: node.start,
    end: node.end,
    slot: { kind: "nested", decoded: node.value, template },
  };
}

function pieceEdit(node: StringNode, pieces: string[]): Edit {
  pieces.push(node.value);
  return { start: node.start, end: node.end, slot: { kind: "piece", index: pieces.length - 1 } };
}

/**
 * Text read whole but for skipped messages, found in JSON, in JSON held in strings and in
 * JSON inside prose. `withheld`: some text was kept from the model. `deep`: structured text
 * was too deep to walk, so the role exclusion could not be applied.
 */
type Collected = { template: Template; withheld: boolean; deep: boolean };

function collectTemplate(text: string, walk: Walk): Collected {
  const template: Template = { source: text, edits: [] };
  if (!mayHoldKey(text, ["role"])) return { template, withheld: false, deep: false };
  if (walk.nesting > MAX_STRING_NESTING) return { template, withheld: true, deep: true };
  const whole = parseWholeJson(text);
  if (whole === TOO_DEEP) return { template, withheld: true, deep: true };
  if (whole === null) return collectProse(text, walk);
  return { template, withheld: collectJson({ node: whole, walk, template }), deep: false };
}

/** A string sent as one piece, or as its nested pieces when it holds a skipped message. */
function collectString(node: StringNode, walk: Walk): { edit: Edit | null; withheld: boolean } {
  if (walk.scope.skippedRoles.size === 0) {
    return { edit: pieceEdit(node, walk.pieces), withheld: false };
  }
  const mark = walk.pieces.length;
  const nested = collectTemplate(node.value, { ...walk, nesting: walk.nesting + 1 });
  if (nested.withheld && !nested.deep) {
    return { edit: nestedEdit(node, nested.template), withheld: true };
  }
  walk.pieces.length = mark;
  if (nested.deep) return { edit: null, withheld: true };
  return { edit: pieceEdit(node, walk.pieces), withheld: false };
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
  let from = text.indexOf("{");
  for (let attempt = 0; from !== -1 && attempt < MAX_EMBEDDED_ATTEMPTS; attempt++) {
    const parsed = parseJsonAt(text, from);
    if (parsed === TOO_DEEP) return { template, withheld: true, deep: true };
    if (parsed === null || parsed.node.kind !== "object") {
      from = text.indexOf("{", from + 1);
      continue;
    }
    const pieceMark = walk.pieces.length;
    const editMark = template.edits.length;
    if (collectJson({ node: parsed.node, walk, template })) {
      const gap = rawEdits({ text, start: position, end: from, pieces: walk.pieces });
      template.edits.splice(editMark, 0, ...gap);
      position = parsed.end;
      withheld = true;
    } else {
      walk.pieces.length = pieceMark;
      template.edits.length = editMark;
    }
    from = text.indexOf("{", parsed.end);
  }
  if (withheld) {
    template.edits.push(
      ...rawEdits({ text, start: position, end: text.length, pieces: walk.pieces }),
    );
  }
  return { template, withheld, deep: false };
}

/** A stretch of prose as one piece, written back as the model returns it; none if blank. */
function rawEdits({
  text,
  start,
  end,
  pieces,
}: {
  text: string;
  start: number;
  end: number;
  pieces: string[];
}): Edit[] {
  const stretch = text.slice(start, end);
  if (stretch.trim().length === 0) return [];
  pieces.push(stretch);
  return [{ start, end, slot: { kind: "raw", index: pieces.length - 1 } }];
}

/** A chat message whose role is skipped; a record with a business `role` is not a message. */
function isSkippedMessage(node: ObjectNode, scope: PiiModelScope): boolean {
  if (scope.skippedRoles.size === 0) return false;
  const role = node.entries.find((entry) => entry.key === "role")?.value;
  if (role?.kind !== "string" || !scope.skippedRoles.has(role.value)) return false;
  return node.entries.some((entry) => CHAT_MESSAGE_KEYS.has(entry.key));
}
