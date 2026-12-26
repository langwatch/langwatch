/**
 * The one rule for what a judge's prompt reads: the prompt last typed or saved, over what the
 * accepted query selects. One whose variables are all selected stays as written. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-conversation-level.feature
 */
import { promptVariablesOf } from "@langwatch/evaluator-contract";

import {
  defaultPromptsHolding,
  defaultPromptsOf,
  type JudgeDraft,
} from "./online-evaluation-judge.ts";
import type { EditorLevel } from "./online-evaluation-query-words.ts";
import { promptWithRename } from "./online-evaluation-variable-rename.ts";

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

/** A text as typed or saved, and what the query gave the judge then. */
export type WrittenText = Readonly<{
  text: string;
  over: QuerySelection;
  /** Each variable renamed since, by its name now: how the text reads it, and the view it is in. */
  names: Readonly<Record<string, Readonly<{ written: string; level: EditorLevel }>>>;
}>;

/**
 * The variables of a text to replace: what it reads and the query does not select. Over the view
 * it was written for, only what the query gave then, so a name written ahead of the query stays.
 */
function lostIn({ text, over, now }: { text: string; over: QuerySelection; now: QuerySelection }) {
  const unselected = unselectedIn({ text, variables: now.variables ?? [] });
  if (over.level !== now.level) return unselected;
  return unselected.filter((name) => over.variables?.includes(name));
}

/** The text with every renamed variable the query selects under its name now, all at once. */
function withNamesNow({
  text,
  names,
  variables,
}: {
  text: string;
  names: WrittenText["names"];
  variables: readonly string[];
}): string {
  const renamed = Object.entries(names).filter(([now]) => variables.includes(now));
  const marked = renamed.reduce(
    (prompt, [, { written }], index) =>
      promptWithRename({ prompt, rename: { from: written, to: `#${index}` } }),
    text,
  );
  return renamed.reduce(
    (prompt, [to], index) => promptWithRename({ prompt, rename: { from: `#${index}`, to } }),
    marked,
  );
}

/**
 * A new evaluator's untouched prompt: today's default for what the query selects. A query that
 * selects neither default's variables keeps the one it has.
 */
function todaysDefault({
  text,
  selection: { level, variables = [] },
  resultType,
}: {
  text: string;
  selection: QuerySelection;
  resultType: JudgeDraft["resultType"];
}): string {
  const own = defaultPromptsHolding(text)?.[resultType];
  if (own === undefined) return text;
  const byView = defaultPromptsOf(level)[resultType];
  return [own, byView].find((one) => unselectedIn({ text: one, variables }).length === 0) ?? own;
}

/**
 * The words one text is shown with over the accepted query. A default becomes the other view's
 * default when the query selects what that one reads; any other text is reworded.
 */
export function wordsOver({
  written: { text, over, names },
  selection: { level, variables },
  resultType,
  followsDefaults,
}: {
  written: WrittenText;
  selection: QuerySelection;
  resultType: JudgeDraft["resultType"];
  /** A new evaluator's untouched prompt is today's default; a saved one's stays as saved. */
  followsDefaults: boolean;
}): string {
  if (variables === undefined) return text;
  // Read by the names the text knows, so a renamed variable is still the one it reads.
  const known = variables.map((name) => names[name]?.written ?? name);
  const selection = { level, variables: known };
  const lost = lostIn({ text, over, now: selection });
  const byView = defaultPromptsOf(level)[resultType];
  const isSwapped =
    lost.length > 0 &&
    over.level !== level &&
    defaultPromptsHolding(text) !== undefined &&
    unselectedIn({ text: byView, variables: known }).length === 0;
  const worded = isSwapped ? byView : reworded({ text, names: lost, level, variables: known });
  const shown = followsDefaults ? todaysDefault({ text: worded, selection, resultType }) : worded;
  return withNamesNow({ text: shown, names, variables });
}
