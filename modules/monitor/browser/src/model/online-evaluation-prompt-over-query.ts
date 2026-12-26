/**
 * The one rule for what a judge's prompt reads: the prompt last typed or saved, over what the
 * accepted query selects. One whose variables are all selected stays as written. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-conversation-level.feature
 */
import { promptVariablesOf } from "@langwatch/evaluator-contract";

import {
  defaultPromptsHolding,
  defaultPromptsOf,
  withPrompt,
  type JudgeDraft,
} from "./online-evaluation-judge.ts";
import type { EditorLevel } from "./online-evaluation-query-words.ts";
import { promptWithRename, type VariableRename } from "./online-evaluation-variable-rename.ts";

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

/** A text as last typed or saved, and what the query gave the judge then. */
type SourceText = Readonly<{
  text: string;
  over: QuerySelection;
  /** Each variable renamed since, by the name it has now: the name the text reads it by. */
  names: Readonly<Record<string, string>>;
}>;

/**
 * The judge the member last typed or saved. The one shown is worked out from it and the accepted
 * query each time, so nothing here holds a reworded text.
 */
export type JudgeSource = Readonly<{
  /** Everything but the words, which the texts below hold. */
  judge: JudgeDraft;
  prompt: SourceText;
  messages: readonly SourceText[];
}>;

/** The judge as it opens; what its query gives it is known once that has parsed. */
export function judgeSourceOf({
  judge,
  level,
}: {
  judge: JudgeDraft;
  level: EditorLevel;
}): JudgeSource {
  const over = { level, variables: undefined };
  const typed = (text: string): SourceText => ({ text, over, names: {} });
  return {
    judge,
    prompt: typed(judge.prompt),
    messages: judge.messages.map((message) => typed(message.content)),
  };
}

function withTexts({
  source,
  change,
}: {
  source: JudgeSource;
  change: (text: SourceText) => SourceText;
}): JudgeSource {
  const prompt = change(source.prompt);
  const messages = source.messages.map(change);
  const isSame =
    prompt === source.prompt && messages.every((one, index) => one === source.messages[index]);
  return isSame ? source : { ...source, prompt, messages };
}

/** A saved query's first parse says what its judge was written over. */
export function sourceOnceRead({
  source,
  selection,
}: {
  source: JudgeSource;
  selection: QuerySelection;
}): JudgeSource {
  if (selection.variables === undefined) return source;
  return withTexts({
    source,
    change: (one) =>
      one.over.variables === undefined && one.over.level === selection.level
        ? { ...one, over: selection }
        : one,
  });
}

/** A variable renamed in the query: every text goes on reading it, under its new name. */
export function sourceWithRename({
  source,
  rename: { from, to },
}: {
  source: JudgeSource;
  rename: VariableRename;
}): JudgeSource {
  return withTexts({
    source,
    change: (one) => {
      const { [from]: written = from, ...names } = one.names;
      return { ...one, names: written === to ? names : { ...names, [to]: written } };
    },
  });
}

/**
 * The source after an edit of the judge as shown. A changed text is the new source; one left as it
 * was shown, moved to another message included, keeps the words behind it.
 */
export function sourceAfterEdit({
  source,
  shown,
  next,
  selection: over,
}: {
  source: JudgeSource;
  shown: JudgeDraft;
  next: JudgeDraft;
  selection: QuerySelection;
}): JudgeSource {
  const held = [
    { shown: shown.prompt, behind: source.prompt },
    ...source.messages.map((behind, index) => ({
      shown: shown.messages[index]?.content,
      behind,
    })),
  ];
  const sourceAt = (text: string, place: number): SourceText => {
    const same = held[place]?.shown === text ? held[place] : held.find((one) => one.shown === text);
    return same?.behind ?? { text, over, names: {} };
  };
  return {
    judge: next,
    prompt: sourceAt(next.prompt, 0),
    messages: next.messages.map((message, index) => sourceAt(message.content, index + 1)),
  };
}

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
  names: SourceText["names"];
  variables: readonly string[];
}): string {
  const renamed = Object.entries(names).filter(([now]) => variables.includes(now));
  const marked = renamed.reduce(
    (prompt, [, from], index) => promptWithRename({ prompt, rename: { from, to: `#${index}` } }),
    text,
  );
  return renamed.reduce(
    (prompt, [to], index) => promptWithRename({ prompt, rename: { from: `#${index}`, to } }),
    marked,
  );
}

/**
 * One text over the accepted query. A default becomes the other view's default when the query
 * selects what that one reads; any other text is reworded.
 */
function shownText({
  source: { text, over, names },
  selection: { level, variables = [] },
  resultType,
}: {
  source: SourceText;
  selection: QuerySelection;
  resultType: JudgeDraft["resultType"];
}): string {
  // Read by the names the text knows, so a renamed variable is still the one it reads.
  const known = variables.map((name) => names[name] ?? name);
  const lost = lostIn({ text, over, now: { level, variables: known } });
  const byView = defaultPromptsOf(level)[resultType];
  const isSwapped =
    lost.length > 0 &&
    over.level !== level &&
    defaultPromptsHolding(text) !== undefined &&
    unselectedIn({ text: byView, variables: known }).length === 0;
  const worded = isSwapped ? byView : reworded({ text, names: lost, level, variables: known });
  return withNamesNow({ text: worded, names, variables });
}

/** The judge as shown: its source over what the accepted query selects. */
export function judgeOverSelection({
  source,
  selection,
}: {
  source: JudgeSource;
  selection: QuerySelection;
}): JudgeDraft {
  const { judge } = source;
  const over = (one: SourceText) =>
    selection.variables === undefined
      ? one.text
      : shownText({ source: one, selection, resultType: judge.resultType });
  const prompt = over(source.prompt);
  const texts = source.messages.map(over);
  const isSame =
    prompt === judge.prompt && judge.messages.every(({ content }, at) => content === texts[at]);
  if (isSame) return judge;
  const messages = judge.messages.map((one, at) => ({ ...one, content: texts[at] ?? one.content }));
  return { ...judge, prompt, messages };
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
