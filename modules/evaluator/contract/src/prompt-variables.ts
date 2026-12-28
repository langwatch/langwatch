import { isLlmJudgeEvaluator } from "./evaluators.ts";

const PLACEHOLDER = /\{\{\s*([A-Za-z_][\w.]*)\s*\}\}/g;

/** The `{{name}}` references in a judge's prompt, each once, in order; dotted names stay whole. */
export function promptVariablesOf(prompt: string): string[] {
  return [...new Set([...prompt.matchAll(PLACEHOLDER)].flatMap(([, name]) => name ?? []))];
}

/** The text a judge is asked with: its messages when it is written as messages, else its prompt. */
export function judgeTextOf(
  settings: Readonly<Record<string, unknown>> | null | undefined,
): string {
  const messages: unknown[] = Array.isArray(settings?.messages) ? settings.messages : [];
  const texts = messages
    .map((message) => (message as { content?: unknown } | null)?.content)
    .filter((content): content is string => typeof content === "string" && content.trim() !== "");
  if (texts.length > 0) return texts.join("\n");

  return typeof settings?.prompt === "string" ? settings.prompt : "";
}

/** What a judge's texts hold in Liquid's `{% %}` tags, per form. */
export type EvaluatorPromptTagCounts = Readonly<{
  /** `{% if name %}` closed by its `{% endif %}`. */
  closedConditions: number;
  /** `{% if name %}` that nothing closes. */
  unclosedConditions: number;
  /** Any other form, such as `{%- if %}`, `{% elsif %}` or `{% for %}`; a whole block is one. */
  otherTags: number;
}>;

/** Counts still being added up. */
export type PromptTagTotal = { -readonly [Form in keyof EvaluatorPromptTagCounts]: number };

/** A block still open. Its counts are what it holds, dropped when it closes as another form. */
type OpenBlock = {
  keyword: string;
  isCondition: boolean;
  hasElse: boolean;
  counts: PromptTagTotal;
};

/** Opens a block whose contents are text, not tags. */
const TEXT_BLOCK = /^\{%-?\s*(raw|comment)\s*-?%\}$/;
// A judge's prompt reads a condition only when each of its tags is on one line.
const CONDITION = /^\{%[^\S\r\n]*if[^\S\r\n]+([A-Za-z_][\w.]*)[^\S\r\n]*%\}$/;
const ELSE = /^\{%[^\S\r\n]*else[^\S\r\n]*%\}$/;
const END_IF = /^\{%[^\S\r\n]*endif[^\S\r\n]*%\}$/;
const KEYWORD = /^\{%-?\s*(\w+)/;
const BLOCKS: ReadonlySet<string> = new Set([
  "if",
  "unless",
  "case",
  "for",
  "tablerow",
  "capture",
  "comment",
  "raw",
]);
/** Words Liquid keeps for itself, so a condition on one names no variable. */
const RESERVED: ReadonlySet<string> = new Set(["true", "false", "nil", "null", "empty", "blank"]);

/** No tag of any form. */
export function noPromptTags(): PromptTagTotal {
  return { closedConditions: 0, unclosedConditions: 0, otherTags: 0 };
}

/** Adds the counts to the total, in place. */
export function addPromptTags({
  total,
  counts,
}: {
  total: PromptTagTotal;
  counts: EvaluatorPromptTagCounts;
}): void {
  total.closedConditions += counts.closedConditions;
  total.unclosedConditions += counts.unclosedConditions;
  total.otherTags += counts.otherTags;
}

function blockOpenedBy({ tag, keyword }: { tag: string; keyword: string }): OpenBlock {
  const name = CONDITION.exec(tag)?.[1];
  return {
    keyword,
    isCondition: name !== undefined && !RESERVED.has(name),
    hasElse: false,
    counts: noPromptTags(),
  };
}

/** The blocks still open, innermost last; the text itself is the first and never closes. */
type OpenBlocks = {
  blocks: [OpenBlock, ...OpenBlock[]];
  /** How many blocks of each keyword are open. */
  perKeyword: Map<string, number>;
};

function innermost({ blocks }: OpenBlocks): OpenBlock {
  return blocks.at(-1) ?? blocks[0];
}

function openBlock({ open, block }: { open: OpenBlocks; block: OpenBlock }): void {
  open.blocks.push(block);
  open.perKeyword.set(block.keyword, (open.perKeyword.get(block.keyword) ?? 0) + 1);
}

function endInnermost(open: OpenBlocks): OpenBlock {
  const block = open.blocks.pop() ?? open.blocks[0];
  open.perKeyword.set(block.keyword, (open.perKeyword.get(block.keyword) ?? 0) - 1);
  return block;
}

/** Ends the innermost block unclosed: what it holds is read as if it were not there. */
function leaveUnclosed(open: OpenBlocks): void {
  const { isCondition, counts } = endInnermost(open);
  const { counts: total } = innermost(open);
  if (isCondition) total.unclosedConditions += 1;
  else total.otherTags += 1;
  addPromptTags({ total, counts });
}

/** Closes the innermost block of the keyword. Another form takes what it encloses with it. */
function closeBlock({ open, tag, keyword }: { open: OpenBlocks; tag: string; keyword: string }) {
  while (innermost(open).keyword !== keyword) leaveUnclosed(open);
  const { isCondition, counts } = endInnermost(open);
  const { counts: total } = innermost(open);
  if (!isCondition || !END_IF.test(tag)) {
    total.otherTags += 1;
    return;
  }
  total.closedConditions += 1;
  addPromptTags({ total, counts });
}

function readTag({ open, tag }: { open: OpenBlocks; tag: string }): void {
  const keyword = KEYWORD.exec(tag)?.[1] ?? "";
  const closes = keyword.startsWith("end") ? keyword.slice("end".length) : "";
  if (closes !== "" && (open.perKeyword.get(closes) ?? 0) > 0) {
    closeBlock({ open, tag, keyword: closes });
    return;
  }
  if (BLOCKS.has(keyword)) {
    openBlock({ open, block: blockOpenedBy({ tag, keyword }) });
    return;
  }
  const block = innermost(open);
  if (block.isCondition && !block.hasElse && ELSE.test(tag)) {
    block.hasElse = true;
    return;
  }
  if (keyword === "else" || keyword === "elsif") block.isCondition = false;
  block.counts.otherTags += 1;
}

/**
 * The tags in order, a closed `raw` or `comment` block as one. Reads the text once: a closer that
 * is not found is not searched for again, so a long text of unclosed tags stays quick.
 */
function* tagsOf(text: string): Generator<{ tag: string; isTextBlock: boolean }> {
  const closers = new Map([
    ["raw", /\{%-?\s*endraw\s*-?%\}/g],
    ["comment", /\{%-?\s*endcomment\s*-?%\}/g],
  ]);
  let at = 0;
  for (;;) {
    const start = text.indexOf("{%", at);
    const end = start === -1 ? -1 : text.indexOf("%}", start + 2);
    if (end === -1) return;
    const tag = text.slice(start, end + 2);
    at = end + 2;
    const name = TEXT_BLOCK.exec(tag)?.[1] ?? "";
    const closer = closers.get(name);
    if (closer) closer.lastIndex = at;
    const isTextBlock = closer?.test(text) === true;
    if (closer && isTextBlock) at = closer.lastIndex;
    else closers.delete(name);
    yield { tag, isTextBlock };
  }
}

/** The tags of one text. A block of another form counts once, with whatever it encloses. */
export function promptTagCountsOf(text: string): EvaluatorPromptTagCounts {
  const root = blockOpenedBy({ tag: "", keyword: "" });
  const open: OpenBlocks = { blocks: [root], perKeyword: new Map() };
  for (const { tag, isTextBlock } of tagsOf(text)) {
    if (isTextBlock) innermost(open).counts.otherTags += 1;
    else readTag({ open, tag });
  }
  while (open.blocks.length > 1) leaveUnclosed(open);
  return root.counts;
}

/** A message's content: one text, or parts that each hold one. */
function contentsOf(message: unknown): unknown[] {
  const content = fieldOf({ value: message, key: "content" });
  return Array.isArray(content)
    ? content.map((part) => fieldOf({ value: part, key: "text" }))
    : [content];
}

function fieldOf({ value, key }: { value: unknown; key: string }): unknown {
  if (value === null || typeof value !== "object") return undefined;
  return Object.entries(value).find(([name]) => name === key)?.[1];
}

/** The tags in a saved judge's prompt and messages; none for a check that is no LLM judge. */
export function judgePromptTagCountsOf({
  evaluatorType,
  settings,
}: {
  evaluatorType: string;
  settings: Readonly<Record<string, unknown>>;
}): EvaluatorPromptTagCounts {
  const total = noPromptTags();
  if (!isLlmJudgeEvaluator(evaluatorType)) return total;
  const messages: unknown[] = Array.isArray(settings.messages) ? settings.messages : [];
  for (const text of [settings.prompt, ...messages.flatMap(contentsOf)]) {
    if (typeof text === "string") addPromptTags({ total, counts: promptTagCountsOf(text) });
  }
  return total;
}
