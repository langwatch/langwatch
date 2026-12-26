/**
 * The one rule for what a judge's prompt reads: it follows what the confirmed query selects. A
 * prompt whose variables are all selected stays as written, whichever level was picked. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-conversation-level.feature
 */
import { promptVariablesOf } from "@langwatch/evaluator-contract";

import {
  defaultPromptsHolding,
  defaultPromptsOf,
  withPrompt,
  type JudgeDraft,
  type JudgeWords,
} from "./online-evaluation-judge.ts";
import type { EditorLevel } from "./online-evaluation-query-words.ts";

/** What the last query that parsed gives the judge. */
export type QuerySelection = Readonly<{
  /** The view the query's own FROM reads. */
  level: EditorLevel;
  /** The names the judge is given; undefined until a saved query has parsed. */
  variables: readonly string[] | undefined;
}>;

/** The variables a level starts with, which a prompt can read under the other level's name. */
const LEVEL_VARIABLES: Readonly<Record<EditorLevel, readonly string[]>> = {
  trace: ["input", "output"],
  conversation: ["conversation"],
};
const MOVED_VARIABLES = Object.values(LEVEL_VARIABLES).flat();

/** `{{ name }}` in a prompt, spaces allowed inside the braces. */
const placeholder = (name: string) => new RegExp(String.raw`\{\{\s*${name}\s*\}\}`, "g");

/** The levels' variables a text reads and the query does not select. */
function unselectedIn({ text, variables }: { text: string; variables: readonly string[] }) {
  const read = promptVariablesOf(text);
  return MOVED_VARIABLES.filter((name) => read.includes(name) && !variables.includes(name));
}

/** The text with each of `names` read as the level's own variables, those the query selects. */
function reworded({
  text,
  names,
  level,
  variables,
}: {
  text: string;
  names: readonly string[];
  level: EditorLevel;
  variables: readonly string[];
}): string {
  const selected = LEVEL_VARIABLES[level].filter((name) => variables.includes(name));
  if (selected.length === 0) return text;
  const instead = selected.map((name) => `{{${name}}}`).join(" and ");
  const moved = names
    .filter((name) => !LEVEL_VARIABLES[level].includes(name))
    .reduce((held, name) => held.replace(placeholder(name), instead), text);
  // "{{input}} and {{output}}" become one conversation, not two.
  return moved.replace(/\{\{conversation\}\}(\s+and\s+\{\{conversation\}\})+/g, "{{conversation}}");
}

type Move = Readonly<{ before: QuerySelection; after: QuerySelection }>;

/**
 * The variables of a text to replace: what it reads and the query does not select. While the query
 * reads the same view, only what an edit took away, so a name written ahead of the query stays.
 */
function lostIn({ text, before, after }: Move & { text: string }): string[] {
  const unselected = unselectedIn({ text, variables: after.variables ?? [] });
  if (before.level !== after.level) return unselected;
  return unselected.filter((name) => before.variables?.includes(name));
}

/** One text over the new query: a default the level's own default replaces, any other reworded. */
function textOver({ text, judge, ...move }: Move & { text: string; judge: JudgeDraft }): string {
  const names = lostIn({ text, ...move });
  if (names.length === 0) return text;
  const { level, variables = [] } = move.after;
  const own = reworded({ text, names, level, variables });
  if (!defaultPromptsHolding(text)) return own;
  const byLevel = defaultPromptsOf(level)[judge.resultType];
  const reads = (one: string) => unselectedIn({ text: one, variables }).length === 0;
  return reads(byLevel) || !reads(own) ? byLevel : own;
}

const sameWords = (a: JudgeWords, b: JudgeWords) => JSON.stringify(a) === JSON.stringify(b);

function isSelected({ words, variables }: { words: JudgeWords; variables: readonly string[] }) {
  return [words.prompt, ...words.messages.map((message) => message.content)].every(
    (text) => unselectedIn({ text, variables }).length === 0,
  );
}

/**
 * The judge once the query it reads has changed. Back at a level, words nobody edited since are
 * the ones it had there, as long as the query selects what they read.
 */
export function judgeOverSelection({
  judge,
  before,
  after,
}: Move & { judge: JudgeDraft }): JudgeDraft {
  if (after.variables === undefined) return judge;
  const { variables } = after;
  const words: JudgeWords = { prompt: judge.prompt, messages: judge.messages };
  const over = (text: string) => textOver({ text, judge, before, after });
  const moved: JudgeWords = {
    prompt: over(judge.prompt),
    messages: judge.messages.map((one) => ({ ...one, content: over(one.content) })),
  };
  if (before.level === after.level) {
    return sameWords(moved, words) ? judge : { ...judge, ...moved };
  }
  const held = judge.wordsBefore;
  const isGivenBack =
    held?.level === after.level &&
    sameWords(held.became, words) &&
    (sameWords(held.words, words) || isSelected({ words: held.words, variables }));
  const became = isGivenBack ? held.words : moved;
  return { ...judge, ...became, wordsBefore: { level: before.level, words, became } };
}

/**
 * A new evaluator's untouched prompt: today's default for what the query selects. A query that
 * selects neither default's variables keeps the one it has.
 */
export function withDefaultPromptOver({
  judge,
  selection: { level, variables },
}: {
  judge: JudgeDraft;
  selection: QuerySelection;
}): JudgeDraft {
  const own = defaultPromptsHolding(judge.prompt)?.[judge.resultType];
  if (own === undefined) return judge;
  const byLevel = defaultPromptsOf(level)[judge.resultType];
  const read = [own, byLevel].find(
    (text) => variables !== undefined && unselectedIn({ text, variables }).length === 0,
  );
  const prompt = read ?? own;
  return prompt === judge.prompt ? judge : withPrompt({ judge, prompt });
}
