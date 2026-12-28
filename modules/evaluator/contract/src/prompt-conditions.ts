/**
 * The one condition a judge's prompt may hold: `{% if name %}...{% else %}...{% endif %}`, read on
 * the Prompts page's own tokens. Every other tag stays plain text, and so does what it encloses.
 * @see modules/evaluation/specs/judge-prompt-conditions.feature
 */
import { tokenizeLiquidTemplate } from "@langwatch/prompt-contract";

/** A prompt as a run of parts: each `if` has its own `endif`, and at most one `else`. */
type PromptPart =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "if"; name: string; text: string }>
  | Readonly<{ kind: "else" | "endif"; text: string }>;

/** A tag that opens a block, by the place of its tokens in the prompt. */
type Block = {
  keyword: string;
  /** Undefined for any other tag, and for a condition with an `elsif` or a second `else`. */
  name: string | undefined;
  /** What it turns out to be: open until its own tag closes it. */
  state: "open" | "condition" | "other";
  hasElse: boolean;
  end: number;
};

/** The blocks of a prompt by the token that opens each, and by its `else` and its end. */
type Blocks = Readonly<{
  starts: Map<number, Block>;
  elses: Map<number, Block>;
  ends: Map<number, Block>;
}>;

const VARIABLE = /\{\{\s*([A-Za-z_][\w.]*)\s*\}\}/g;
// Each tag of a condition is on one line; one written over several is another form.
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

/** Whether a name is one of those words, which a prompt cannot ask for as a variable. */
export function isReservedPromptName(name: string): boolean {
  return RESERVED.has(name);
}

/** The blocks still open, innermost last, with how many there are of each keyword. */
type OpenBlocks = Readonly<{ stack: Block[]; counts: Map<string, number> }>;

function openBlock({ open, tag, keyword }: { open: OpenBlocks; tag: string; keyword: string }) {
  const name = CONDITION.exec(tag)?.[1];
  const block: Block = {
    keyword,
    name: name !== undefined && isReservedPromptName(name) ? undefined : name,
    state: "open",
    hasElse: false,
    end: -1,
  };
  open.stack.push(block);
  open.counts.set(keyword, (open.counts.get(keyword) ?? 0) + 1);
  return block;
}

/** Closes the innermost block of the keyword; those opened inside it and never closed stay open. */
function closeBlock({
  open,
  ends,
  keyword,
  tag,
  at,
}: {
  open: OpenBlocks;
  ends: Blocks["ends"];
  keyword: string;
  tag: string;
  at: number;
}): void {
  let block = open.stack.pop();
  while (block !== undefined) {
    open.counts.set(block.keyword, (open.counts.get(block.keyword) ?? 1) - 1);
    if (block.keyword === keyword) break;
    block = open.stack.pop();
  }
  if (!block) return;
  block.state = block.name !== undefined && END_IF.test(tag) ? "condition" : "other";
  block.end = at;
  ends.set(at, block);
}

function readTag({
  open,
  blocks: { starts, elses, ends },
  tag,
  at,
}: {
  open: OpenBlocks;
  blocks: Blocks;
  tag: string;
  at: number;
}): void {
  const keyword = KEYWORD.exec(tag)?.[1] ?? "";
  const closes = keyword.startsWith("end") ? keyword.slice("end".length) : "";
  if ((open.counts.get(closes) ?? 0) > 0) {
    closeBlock({ open, ends, keyword: closes, tag, at });
    return;
  }
  if (BLOCKS.has(keyword)) {
    starts.set(at, openBlock({ open, tag, keyword }));
    return;
  }
  const block = open.stack.at(-1);
  if (!block || (keyword !== "else" && keyword !== "elsif")) return;
  if (ELSE.test(tag) && !block.hasElse) {
    block.hasElse = true;
    elses.set(at, block);
    return;
  }
  block.name = undefined;
}

/** The prompt's parts in order and its first unclosed condition, in one read of its tokens. */
function readTemplate(prompt: string): { parts: PromptPart[]; unclosed: string[] } {
  const tokens = tokenizeLiquidTemplate(prompt);
  const open: OpenBlocks = { stack: [], counts: new Map() };
  const blocks: Blocks = { starts: new Map(), elses: new Map(), ends: new Map() };
  for (const [at, { type, value }] of tokens.entries()) {
    if (type === "liquid-tag") readTag({ open, blocks, tag: value, at });
  }

  const parts: PromptPart[] = [];
  for (let at = 0; at < tokens.length; at += 1) {
    const block = blocks.starts.get(at);
    if (block?.state === "other") {
      const enclosed = tokens.slice(at, block.end + 1).map(({ value }) => value);
      parts.push({ kind: "text", text: enclosed.join("") });
      at = block.end;
      continue;
    }
    if (block?.state === "open" && block.name !== undefined) {
      // What follows a condition that is never closed is inside it, so all of it stays text.
      const rest = tokens.slice(at).map(({ value }) => value);
      parts.push({ kind: "text", text: rest.join("") });
      return { parts, unclosed: [block.name] };
    }
    parts.push(partAt({ blocks, at, text: tokens[at]?.value ?? "" }));
  }
  return { parts, unclosed: [] };
}

function partAt({ blocks, at, text }: { blocks: Blocks; at: number; text: string }): PromptPart {
  const block = blocks.starts.get(at);
  if (block?.state === "condition" && block.name !== undefined) {
    return { kind: "if", name: block.name, text };
  }
  if (blocks.elses.get(at)?.state === "condition") return { kind: "else", text };
  if (blocks.ends.get(at)?.state === "condition") return { kind: "endif", text };
  return { kind: "text", text };
}

/** The texts of the sides that are read, given which sides of a condition on a name are. */
function textsRead({
  parts,
  sidesOf,
}: {
  parts: readonly PromptPart[];
  sidesOf: (name: string) => Readonly<{ whenSet: boolean; otherwise: boolean }>;
}): string[] {
  const texts: string[] = [];
  /** For each condition around the part: whether its other side is read. */
  const others: { outer: boolean; otherwise: boolean }[] = [];
  let isRead = true;
  for (const part of parts) {
    if (part.kind === "text") {
      if (isRead) texts.push(part.text);
    } else if (part.kind === "if") {
      const { whenSet, otherwise } = sidesOf(part.name);
      others.push({ outer: isRead, otherwise });
      isRead &&= whenSet;
    } else if (part.kind === "else") {
      const around = others.at(-1);
      isRead = around !== undefined && around.outer && around.otherwise;
    } else {
      isRead = others.pop()?.outer ?? true;
    }
  }
  return texts;
}

/** The prompt with each condition replaced by the side this run takes. */
export function settledPromptOf({
  prompt,
  hasValue,
}: {
  prompt: string;
  hasValue: (name: string) => boolean;
}): string {
  if (!prompt.includes("{%")) return prompt;
  const known = new Map<string, boolean>();
  const isSet = (name: string) => {
    const value = known.get(name) ?? hasValue(name);
    known.set(name, value);
    return value;
  };
  const { parts } = readTemplate(prompt);
  const sidesOf = (name: string) => ({ whenSet: isSet(name), otherwise: !isSet(name) });
  return textsRead({ parts, sidesOf }).join("");
}

const namesIn = (text: string) => [...text.matchAll(VARIABLE)].flatMap(([, name]) => name ?? []);

/** Every name the prompt reads, as `{{name}}` or as a condition: each once, in order. */
export function promptVariablesOf(prompt: string): string[] {
  const names = readTemplate(prompt).parts.flatMap((part) => {
    if (part.kind === "text") return namesIn(part.text);
    return part.kind === "if" ? [part.name] : [];
  });
  return [...new Set(names)];
}

/** The prompt with each condition asking the name it became; every other tag is text and stays. */
export function renamedPromptConditionsOf({
  prompt,
  nameOf,
}: {
  prompt: string;
  /** What a name became, or the name itself. */
  nameOf: (name: string) => string;
}): string {
  if (!prompt.includes("{%")) return prompt;
  return readTemplate(prompt)
    .parts.map((part) =>
      part.kind === "if"
        ? part.text.replace(CONDITION, (tag, name: string) => {
            const at = tag.lastIndexOf(name);
            return tag.slice(0, at) + nameOf(name) + tag.slice(at + name.length);
          })
        : part.text,
    )
    .join("");
}

/**
 * The names the prompt cannot do without. A condition's own name may be missing, which leaves its
 * `else`; one that is given may still be blank on a run, so both its sides are read.
 */
export function requiredPromptVariablesOf({
  prompt,
  isGiven,
}: {
  prompt: string;
  isGiven: (name: string) => boolean;
}): string[] {
  const { parts } = readTemplate(prompt);
  const sidesOf = (name: string) => ({ whenSet: isGiven(name), otherwise: true });
  return [...new Set(textsRead({ parts, sidesOf }).flatMap(namesIn))];
}

/** The conditions around a part, and for each name how many of them hold it in its own side. */
type Around = Readonly<{
  conditions: { name: string; isElse: boolean }[];
  guards: Map<string, number>;
}>;

function guard({ around, name, by }: { around: Around; name: string; by: number }): void {
  around.guards.set(name, (around.guards.get(name) ?? 0) + by);
}

function crossTag({ around, part }: { around: Around; part: PromptPart }): void {
  if (part.kind === "if") {
    around.conditions.push({ name: part.name, isElse: false });
    guard({ around, name: part.name, by: 1 });
    return;
  }
  const condition = around.conditions.pop();
  if (!condition) return;
  const { name, isElse } = condition;
  if (!isElse) guard({ around, name, by: -1 });
  if (part.kind === "else") around.conditions.push({ name, isElse: true });
}

/** The names the prompt can do without while it is given every other one. */
export function optionalPromptVariablesOf(prompt: string): string[] {
  const needed = new Set<string>();
  const around: Around = { conditions: [], guards: new Map() };
  for (const part of readTemplate(prompt).parts) {
    if (part.kind !== "text") {
      crossTag({ around, part });
      continue;
    }
    // A name inside a condition that asks for it goes with that side when it is not given.
    const read = namesIn(part.text).filter((name) => !around.guards.get(name));
    for (const name of read) needed.add(name);
  }
  return promptVariablesOf(prompt).filter((name) => !needed.has(name));
}

/** Why a prompt cannot be saved: a condition it opens and never closes. */
export function promptConditionCheckOf(
  prompt: string,
): Readonly<{ kind: "closed" }> | Readonly<{ kind: "unclosed"; message: string }> {
  const [name] = readTemplate(prompt).unclosed;
  if (name === undefined) return { kind: "closed" };
  return {
    kind: "unclosed",
    message: `The prompt opens {% if ${name} %} and never closes it. Add {% endif %} where it ends.`,
  };
}
