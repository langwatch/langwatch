/**
 * The one rule for what a judge's text reads. The text shown is the member's: it changes only when
 * the query does, only by whole variable names, and only names that query does not select. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-conversation-level.feature
 */
import { promptVariablesOf, renamedPromptConditionsOf } from "@langwatch/evaluator-contract";

import {
  detectDefaultPrompts,
  defaultPromptsOf,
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

/** A text as shown, and the replacement that last changed it, which can be taken back. */
export type JudgeText = Readonly<{
  text: string;
  replaced?: Readonly<{
    before: string;
    after: string;
    /** What each replaced name became. */
    names: Readonly<Record<string, readonly string[]>>;
    /** Every name only follows its rename, so the words behind it are as good as the ones shown. */
    isRename: boolean;
  }>;
}>;

/** A change of the query, and what else the words depend on. */
export type QueryChange = Readonly<{
  from: QuerySelection;
  to: QuerySelection;
  /** The variables renamed so far. */
  renames: readonly VariableRename[];
  resultType: JudgeDraft["resultType"];
  /** A new evaluator's untouched prompt is today's default; a saved one's stays as saved. */
  followsDefaults: boolean;
}>;

/** The variables a level starts with, which a prompt can read under the other level's name. */
const LEVEL_VARIABLES: Readonly<Record<EditorLevel, readonly string[]>> = {
  trace: ["input", "output"],
  conversation: ["conversation"],
};
/** The names of the other level a prompt's words move from, the whole trace's among them. */
const OTHER_LEVEL_VARIABLES: Readonly<Record<EditorLevel, readonly string[]>> = {
  trace: LEVEL_VARIABLES.conversation,
  conversation: [...LEVEL_VARIABLES.trace, "trace"],
};

const wordsFor = (names: readonly string[]) => names.map((name) => `{{${name}}}`).join(" and ");

const VARIABLE = /\{\{\s*([\w.]+)\s*\}\}/g;
const JOINED_VARIABLES = /\{\{\s*[\w.]+\s*\}\}(?:\s+and\s+\{\{\s*[\w.]+\s*\}\})*/g;

/**
 * The text with each name read as the ones it became; one joined to what it now repeats is one. A
 * condition asks one name, so it asks the first.
 */
function withNames(text: string, names: Readonly<Record<string, readonly string[]>>): string {
  const conditioned = renamedPromptConditionsOf({
    prompt: text,
    nameOf: (name) => (Object.hasOwn(names, name) ? (names[name]?.[0] ?? name) : name),
  });
  return conditioned.replace(JOINED_VARIABLES, (group) => {
    let last = { words: "", isNew: false };
    let end = 0;
    return [...group.matchAll(VARIABLE)].reduce((reworded, { 0: whole, 1: name = "", index }) => {
      const became = Object.hasOwn(names, name) ? names[name] : undefined;
      const now = { words: became ? wordsFor(became) : whole, isNew: became !== undefined };
      const joint = group.slice(end, index);
      const isRepeat = now.words === last.words && (now.isNew || last.isNew);
      end = index + whole.length;
      last = now;
      return isRepeat ? reworded : reworded + joint + now.words;
    }, "");
  });
}

/** The variable a name is by a rename, there or back, unless another has its old name now. */
function renamedIn(name: string, { to: { variables = [] }, renames }: QueryChange) {
  const isTaken = (one: string) => renames.some(({ to }) => to === one);
  const back = renames.find(({ from, to }) => to === name && !isTaken(from))?.from;
  const later = renames.find(({ from }) => from === name)?.to;
  return [back, later].find((one) => one !== undefined && variables.includes(one));
}

/** What a name the query does not select is read as: undefined for one that stays. */
function pickNamesInstead({
  name,
  text: { replaced },
  change,
}: {
  name: string;
  text: JudgeText;
  change: QueryChange;
}): readonly string[] | undefined {
  const { level, variables = [] } = change.to;
  const renamed = renamedIn(name, change);
  if (renamed) return [renamed];
  const origins = Object.entries(replaced?.names ?? {}).filter(([, now]) => now.includes(name));
  const [origin] = origins;
  const isOnlyOrigin =
    origins.length === 1 &&
    origin?.[1].length === 1 &&
    !promptVariablesOf(replaced?.before ?? "").includes(name);
  if (isOnlyOrigin && variables.includes(origin[0])) return [origin[0]];
  const own = change.renames.find((one) => one.to === name)?.from ?? name;
  const byView = LEVEL_VARIABLES[level].filter((one) => variables.includes(one));
  const isOtherView = OTHER_LEVEL_VARIABLES[level].includes(own);
  return isOtherView && byView.length > 0 ? byView : undefined;
}

/** The other view's default the text is, reworded for the query before and otherwise untouched. */
function detectDefaultBehind(text: string, { from, resultType }: QueryChange): string | undefined {
  const other = defaultPromptsOf(from.level === "trace" ? "conversation" : "trace")[resultType];
  const became = LEVEL_VARIABLES[from.level].filter((name) => from.variables?.includes(name));
  const names = Object.fromEntries(promptVariablesOf(other).map((name) => [name, became]));
  return became.length > 0 && withNames(other, names) === text ? other : undefined;
}

/** The default an untouched default prompt becomes; undefined when it is not one or stays. */
function pickDefaultInstead({
  text,
  isLost,
  change: { to, resultType, followsDefaults },
}: {
  text: string;
  isLost: boolean;
  change: QueryChange;
}): string | undefined {
  const own = detectDefaultPrompts(text)?.[resultType];
  if (own === undefined) return undefined;
  const isAnswered = (one: string) =>
    promptVariablesOf(one).every((name) => to.variables?.includes(name));
  const byView = defaultPromptsOf(to.level)[resultType];
  if (isLost && isAnswered(byView)) return byView;
  return followsDefaults ? ([own, byView].find(isAnswered) ?? own) : undefined;
}

/** The names of a text the query does not select, and may be replaced. */
function lostIn({ text, isAll, change }: { text: string; isAll: boolean; change: QueryChange }) {
  const { from, to, renames } = change;
  const wasRead = (name: string) =>
    isAll || from.variables?.includes(name) || renames.some((one) => one.to === name);
  return promptVariablesOf(text).filter((name) => !to.variables?.includes(name) && wasRead(name));
}

/** The words behind a text not edited since they were replaced, when they are to be shown again. */
function pickWordsBack({ text, replaced }: JudgeText, change: QueryChange): string | undefined {
  const unedited = replaced?.after === text ? replaced : undefined;
  const before = unedited?.before ?? detectDefaultBehind(text, change);
  if (before === undefined) return undefined;
  const isRename = unedited?.isRename === true;
  const missing = lostIn({ text: before, isAll: true, change });
  const isAnswered = !isRename && missing.every((name) => renamedIn(name, change));
  const isAll = isRename || change.from.level !== change.to.level;
  return isAnswered || lostIn({ text, isAll, change }).length > 0 ? before : undefined;
}

/**
 * The text once another query is accepted. One not edited since its last replacement comes back as
 * it was when the query selects that again. Of any other only the names the query lost are
 * replaced: those this change took away or that were renamed, and all of them on a new view.
 */
export function textOverQuery(text: JudgeText, change: QueryChange): JudgeText {
  const back = pickWordsBack(text, change);
  const before = back ?? text.text;
  const isAll = back !== undefined || change.from.level !== change.to.level;
  const lost = lostIn({ text: before, isAll, change }).flatMap((name) => {
    const held = back === undefined ? text : { text: before };
    const became = pickNamesInstead({ name, text: held, change });
    return became ? [{ name, became }] : [];
  });
  const names = Object.fromEntries(lost.map(({ name, became }) => [name, became]));
  const byDefault = pickDefaultInstead({ text: before, isLost: lost.length > 0, change });
  const after = byDefault ?? withNames(before, names);
  if (after === text.text) return text;
  if (after === before) return { text: after };
  if (byDefault) return { text: after, replaced: { before, after, names: {}, isRename: false } };
  const read = promptVariablesOf(before);
  const isRename = lost.every(
    ({ name, became: [now = ""] }) => now === renamedIn(name, change) && !read.includes(now),
  );
  return { text: after, replaced: { before, after, names, isRename } };
}

/** The text after a rename in the query, which every one of its words follows. */
export function textAfterRename({ text, replaced }: JudgeText, rename: VariableRename): JudgeText {
  const renamed = (prompt: string) => promptWithRename({ prompt, rename });
  if (!replaced) return { text: renamed(text) };
  const names = Object.fromEntries(
    Object.entries(replaced.names).map(([name, became]) => [
      name,
      became.map((one) => (one === rename.from ? rename.to : one)),
    ]),
  );
  const [before, after] = [renamed(replaced.before), renamed(replaced.after)];
  return { text: renamed(text), replaced: { ...replaced, before, after, names } };
}
