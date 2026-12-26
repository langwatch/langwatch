/**
 * Which `{% %}` tags the prompts of saved judges hold, for staff reads (ADR-202). One form is a
 * condition: `{% if name %}...{% else %}...{% endif %}`. Any other tag is another form.
 * Spec: modules/evaluator/specs/evaluator-prompt-conditions.feature
 */
import {
  evaluatorOwnSettingsOf,
  type EvaluatorPromptConditions,
  type EvaluatorPromptTagCounts,
  evaluatorTypeAliasOfVersion,
} from "@langwatch/evaluator-contract";

type TagCounts = { -readonly [Form in keyof EvaluatorPromptTagCounts]: number };

/** A block still open. Its counts are what it holds, dropped when it closes as another form. */
type OpenBlock = {
  keyword: string;
  isCondition: boolean;
  hasElse: boolean;
  counts: TagCounts;
};

const TAG = /\{%[\s\S]*?%\}/g;
const CONDITION = /^\{%\s*if\s+([A-Za-z_][\w.]*)\s*%\}$/;
const ELSE = /^\{%\s*else\s*%\}$/;
const END_IF = /^\{%\s*endif\s*%\}$/;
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
const JUDGE_TYPES: ReadonlySet<string> = new Set([
  "langevals/llm_boolean",
  "langevals/llm_score",
  "langevals/llm_category",
]);

function noTags(): TagCounts {
  return { closedConditions: 0, unclosedConditions: 0, otherTags: 0 };
}

function addTo({ total, counts }: { total: TagCounts; counts: EvaluatorPromptTagCounts }): void {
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
    counts: noTags(),
  };
}

/** The blocks still open, innermost last; the text itself is the first and never closes. */
type OpenBlocks = [OpenBlock, ...OpenBlock[]];

function innermost(open: OpenBlocks): OpenBlock {
  return open.at(-1) ?? open[0];
}

/** Ends the innermost block unclosed: what it holds is read as if it were not there. */
function leaveUnclosed(open: OpenBlocks): void {
  const { isCondition, counts } = open.pop() ?? open[0];
  const { counts: total } = innermost(open);
  if (isCondition) total.unclosedConditions += 1;
  else total.otherTags += 1;
  addTo({ total, counts });
}

/** Closes the innermost block of the keyword. Another form takes what it encloses with it. */
function closeBlock({ open, tag, keyword }: { open: OpenBlocks; tag: string; keyword: string }) {
  while (innermost(open).keyword !== keyword) leaveUnclosed(open);
  const { isCondition, counts } = open.pop() ?? open[0];
  const { counts: total } = innermost(open);
  if (!isCondition || !END_IF.test(tag)) {
    total.otherTags += 1;
    return;
  }
  total.closedConditions += 1;
  addTo({ total, counts });
}

function readTag({ open, tag }: { open: OpenBlocks; tag: string }): void {
  const keyword = KEYWORD.exec(tag)?.[1] ?? "";
  const closes = keyword.startsWith("end") ? keyword.slice("end".length) : "";
  if (closes !== "" && open.some((block) => block.keyword === closes)) {
    closeBlock({ open, tag, keyword: closes });
    return;
  }
  if (BLOCKS.has(keyword)) {
    open.push(blockOpenedBy({ tag, keyword }));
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

/** The tags of one text. A block of another form counts once, with whatever it encloses. */
export function promptTagCountsOf(text: string): EvaluatorPromptTagCounts {
  const open: OpenBlocks = [blockOpenedBy({ tag: "", keyword: "" })];
  for (const [tag] of text.matchAll(TAG)) readTag({ open, tag });
  while (open.length > 1) leaveUnclosed(open);
  return open[0].counts;
}

/** The texts a judge sends: its prompt, and the content of its messages when it saves some. */
function judgeTextsOf(config: unknown): string[] {
  const own = evaluatorOwnSettingsOf(config);
  if (own.kind === "none") return [];
  const { prompt, messages } = own.settings;
  const contents: unknown[] = Array.isArray(messages)
    ? messages.flatMap((message) => contentsOf(message))
    : [];
  return [prompt, ...contents].filter((text) => typeof text === "string");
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

/** One saved version of an evaluator; the latest is the evaluator's own row. */
export type EvaluatorPromptVersionRow = {
  id: string;
  projectId: string;
  isArchived: boolean;
  isLatest: boolean;
  type: string;
  config: unknown;
  engine: unknown;
};

function tagCountsOfVersion({
  type,
  config,
  engine,
}: EvaluatorPromptVersionRow): EvaluatorPromptTagCounts {
  const total = noTags();
  const alias = evaluatorTypeAliasOfVersion({ type, config, engine });
  if (alias.kind !== "alias" || !JUDGE_TYPES.has(alias.evaluatorType)) return total;
  for (const text of judgeTextsOf(config)) addTo({ total, counts: promptTagCountsOf(text) });
  return total;
}

/** Each judge with a tag in its latest or an older version; ids and counts, never the text. */
export function findEvaluatorPromptConditions({
  rows,
}: {
  rows: readonly EvaluatorPromptVersionRow[];
}): EvaluatorPromptConditions[] {
  const byEvaluator = new Map<string, EvaluatorPromptVersionRow[]>();
  for (const row of rows) byEvaluator.set(row.id, [...(byEvaluator.get(row.id) ?? []), row]);
  return [...byEvaluator].flatMap(([evaluatorId, versions]) => {
    const latest = noTags();
    const olderVersions = noTags();
    for (const row of versions) {
      const counts = tagCountsOfVersion(row);
      addTo({
        total: row.isLatest ? latest : olderVersions,
        counts: row.isLatest ? counts : oncePerForm(counts),
      });
    }
    const [first] = versions;
    const hasTags = [latest, olderVersions].some((counts) =>
      Object.values(counts).some((count) => count > 0),
    );
    if (!first || !hasTags) return [];
    const { projectId, isArchived } = first;
    return [{ projectId, evaluatorId, isArchived, latest, olderVersions }];
  });
}

/** One version counts once in each form it holds, however many tags it has. */
function oncePerForm(counts: EvaluatorPromptTagCounts): EvaluatorPromptTagCounts {
  return {
    closedConditions: Math.min(counts.closedConditions, 1),
    unclosedConditions: Math.min(counts.unclosedConditions, 1),
    otherTags: Math.min(counts.otherTags, 1),
  };
}
