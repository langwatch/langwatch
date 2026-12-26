/**
 * A judge's text in the member's own words, and the words it is shown with over what the accepted
 * query selects. A text whose variables are all selected is shown as written. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-conversation-level.feature
 */
import { promptVariablesOf } from "@langwatch/evaluator-contract";

import {
  defaultPromptsHolding,
  defaultPromptsOf,
  type JudgeDraft,
} from "./online-evaluation-judge.ts";
import { standsAfterEdit, type VariableStand } from "./online-evaluation-prompt-edit.ts";
import type { EditorLevel } from "./online-evaluation-query-words.ts";
import { promptWithRename, type VariableRename } from "./online-evaluation-variable-rename.ts";

/** What the last query that parsed gives the judge. */
export type QuerySelection = Readonly<{
  /** The view the query's own FROM reads. */
  level: EditorLevel;
  /** The names the judge is given; undefined until a saved query has parsed. */
  variables: readonly string[] | undefined;
}>;

/** What a default prompt depends on besides the query. */
export type DefaultsRule = Readonly<{
  resultType: JudgeDraft["resultType"];
  /** A new evaluator's untouched prompt is today's default; a saved one's stays as saved. */
  followsDefaults: boolean;
}>;

type Typed = Readonly<{
  text: string;
  over: QuerySelection;
  /** Where the variables shown before the first key press stand. */
  stands: readonly VariableStand[];
}>;

export type OwnText = Readonly<{
  /** The member's own words, each variable by the name it had before any rename. */
  own: string;
  /** Each variable renamed since: from the name written to the one now, and the view it is in. */
  renames: readonly (VariableRename & Readonly<{ level: EditorLevel }>)[];
  /** The names written before their view's query selected them; undefined until it has parsed. */
  ahead: readonly Readonly<{ level: EditorLevel; name: string }>[] | undefined;
  /** The text as typed over a query; it goes into the own words once the query is another. */
  typed: Typed | undefined;
}>;

/** A text, and what its shown words depend on. */
type Shown = Readonly<{ text: OwnText; selection: QuerySelection; defaults: DefaultsRule }>;

/** A piece of the own words, and what it is shown as. */
type Part = Readonly<{
  own: string;
  shown: string;
  isVariable: boolean;
  /** Shown as another view's variables, for the query does not select its own. */
  isReplaced: boolean;
}>;

/** The variables a level starts with, which a prompt can read under the other level's name. */
const LEVEL_VARIABLES: Readonly<Record<EditorLevel, readonly string[]>> = {
  trace: ["input", "output"],
  conversation: ["conversation"],
};
const MOVED_VARIABLES = Object.values(LEVEL_VARIABLES).flat();

const isSameSelection = (one: QuerySelection, other: QuerySelection) =>
  JSON.stringify([one.level, one.variables]) === JSON.stringify([other.level, other.variables]);

/** The rename that gave a variable its name in a view; a view's own names are not another's. */
function renameTo({
  renames,
  name,
  level,
}: {
  renames: OwnText["renames"];
  name: string;
  level: EditorLevel;
}) {
  const named = renames.filter(({ to }) => to === name);
  const isShared = !MOVED_VARIABLES.includes(name);
  return named.find((one) => one.level === level) ?? (isShared ? named[0] : undefined);
}

/** The selected variables by the names the text knows them under. */
function knownIn({ renames, level, variables = [] }: Pick<OwnText, "renames"> & QuerySelection) {
  return variables.map((name) => renameTo({ renames, name, level })?.from ?? name);
}

/** The renames of the selected variables. */
function renamesIn({ renames, level, variables = [] }: Pick<OwnText, "renames"> & QuerySelection) {
  return variables.flatMap((name) => renameTo({ renames, name, level }) ?? []);
}

/** A text split so that every second piece is a variable. */
const piecesOf = (text: string) => text.split(/(\{\{[^{}]*\}\})/);

/** The first of `renames` the text reads, applied. */
function withFirstRename({ text, renames }: { text: string; renames: readonly VariableRename[] }) {
  const renamed = renames.map((rename) => promptWithRename({ prompt: text, rename }));
  return renamed.find((one) => one !== text) ?? text;
}

/** The other view's variables a text reads and the query does not select, but any written ahead. */
function lostIn({ text, selection }: { text: OwnText; selection: QuerySelection }) {
  const { level } = selection;
  const known = knownIn({ renames: text.renames, ...selection });
  return promptVariablesOf(text.own).filter(
    (name) =>
      MOVED_VARIABLES.includes(name) &&
      !LEVEL_VARIABLES[level].includes(name) &&
      !known.includes(name) &&
      !text.ahead?.some((one) => one.level === level && one.name === name),
  );
}

/** The default an untouched default prompt is shown as; undefined when it is shown as it is. */
function defaultOver({
  text,
  selection,
  defaults: { resultType, followsDefaults },
}: Shown): string | undefined {
  const own = defaultPromptsHolding(text.own)?.[resultType];
  if (own === undefined) return undefined;
  const known = knownIn({ renames: text.renames, ...selection });
  const isAnswered = (one: string) => promptVariablesOf(one).every((name) => known.includes(name));
  const byView = defaultPromptsOf(selection.level)[resultType];
  if (lostIn({ text, selection }).length > 0 && isAnswered(byView)) return byView;
  if (!followsDefaults) return undefined;
  return [own, byView].find(isAnswered) ?? own;
}

/**
 * The own words piece by piece, as shown over a query. A variable of the other view the query does
 * not select reads as the view's own ones; two joined by "and" that read the same become one.
 */
function partsOver({ text, selection, defaults }: Shown): readonly Part[] {
  const { own } = text;
  const { level, variables } = selection;
  const whole = { own, shown: own, isVariable: false, isReplaced: false };
  if (variables === undefined) return [whole];
  const renames = renamesIn({ renames: text.renames, ...selection });
  const named = (one: string) => withFirstRename({ text: one, renames });
  const known = knownIn({ renames: text.renames, ...selection });
  const byDefault = defaultOver({ text, selection, defaults });
  if (byDefault !== undefined && byDefault !== own) {
    return [{ ...whole, shown: piecesOf(byDefault).map(named).join("") }];
  }
  const instead = LEVEL_VARIABLES[level]
    .filter((name) => known.includes(name))
    .map((name) => named(`{{${name}}}`))
    .join(" and ");
  const lost = instead === "" ? [] : lostIn({ text, selection });
  const parts: Part[] = [];
  piecesOf(own).forEach((piece, index) => {
    const isReplaced = promptVariablesOf(piece).some((name) => lost.includes(name));
    const part = {
      own: piece,
      shown: isReplaced ? instead : named(piece),
      isVariable: index % 2 === 1,
      isReplaced,
    };
    const [before, joint] = parts.slice(-2);
    const isAgain = before?.shown === part.shown && (before.isReplaced || isReplaced);
    if (!isAgain || !joint || !/^\s+and\s+$/.test(joint.own)) parts.push(part);
    else parts.splice(-2, 2, { ...before, own: before.own + joint.own + piece, isReplaced: true });
  });
  return parts;
}

/**
 * The text with what was typed in its own words: a variable the edits left whole keeps the ones
 * behind it, and one typed in is the member's own.
 */
function settled({ text, defaults }: { text: OwnText; defaults: DefaultsRule }): OwnText {
  const { renames, typed } = text;
  if (typed === undefined) return text;
  const backwards = renamesIn({ renames, ...typed.over }).map(({ from, to }) => ({
    from: to,
    to: from,
  }));
  const added: string[] = [];
  let own = "";
  let at = 0;
  const addUpTo = (end?: number) => {
    const pieces = piecesOf(typed.text.slice(at, end));
    added.push(
      pieces.map((piece) => withFirstRename({ text: piece, renames: backwards })).join(""),
    );
    own += added.at(-1);
  };
  const parts = partsOver({ text, selection: typed.over, defaults });
  parts
    .filter((part) => part.isVariable)
    .forEach((part, index) => {
      const stand = typed.stands[index];
      if (stand?.text !== typed.text || stand.at < at) return;
      addUpTo(stand.at);
      own += part.own;
      at = stand.at + part.shown.length;
    });
  addUpTo();
  const ahead = aheadIn({ own: added.join(" "), renames, ...typed.over });
  return { renames, own, ahead: text.ahead && [...text.ahead, ...ahead], typed: undefined };
}

/** The variables a text reads ahead of the query. */
function aheadIn({ own, ...given }: Pick<OwnText, "own" | "renames"> & QuerySelection) {
  const known = knownIn(given);
  const unselected = promptVariablesOf(own).filter((name) => !known.includes(name));
  return unselected.map((name) => ({ level: given.level, name }));
}

/** Where each variable starts in the shown words. */
function startsOf(parts: readonly Part[]): number[] {
  let at = 0;
  return parts.flatMap(({ shown, isVariable }) => {
    const start = at;
    at += shown.length;
    return isVariable ? [start] : [];
  });
}

/** The words a text is shown with over the accepted query. */
export function shownWordsOf({ text, selection, defaults }: Shown): string {
  if (text.typed && isSameSelection(text.typed.over, selection)) return text.typed.text;
  const parts = partsOver({ text: settled({ text, defaults }), selection, defaults });
  return parts.map(({ shown }) => shown).join("");
}

/** The text after its shown words were edited: exactly what was typed, until the query changes. */
export function textAfterEdit({
  words,
  ...shown
}: Shown & {
  /** The text as edited. */
  words: string;
}): OwnText {
  const { text, selection, defaults } = shown;
  if (words === shownWordsOf(shown)) return text;
  const run = text.typed && isSameSelection(text.typed.over, selection) ? text.typed : undefined;
  const own = run ? { ...text, typed: undefined } : settled({ text, defaults });
  const before = shownWordsOf({ ...shown, text: own });
  if (words === before) return own;
  const parts = partsOver({ ...shown, text: own });
  const stands = standsAfterEdit({
    variables: parts.filter((part) => part.isVariable).map((part) => part.shown),
    stands: run?.stands ?? startsOf(parts).map((at) => ({ text: before, at })),
    after: words,
  });
  return { ...own, typed: { text: words, over: selection, stands } };
}

/** The text after a rename in the query: it goes on reading the variable, under its new name. */
export function textAfterRename({
  text: held,
  rename: { from, to },
  level,
  defaults,
}: {
  text: OwnText;
  rename: VariableRename;
  level: EditorLevel;
  defaults: DefaultsRule;
}): OwnText {
  const text = settled({ text: held, defaults });
  const known = renameTo({ renames: text.renames, name: from, level });
  const renames = text.renames.filter((one) => one.to !== from || one.level !== level);
  const written = known?.from ?? from;
  const read = promptVariablesOf(text.own);
  const isFreed = renames.some((one) => one.level === level && one.from === to);
  // Given a name the text already reads as its own, the variable is the one it reads.
  const isRead = written === to || (read.includes(to) && !read.includes(written) && !isFreed);
  return isRead
    ? { ...text, renames }
    : { ...text, renames: [...renames, { from: written, to, level }] };
}

/**
 * The text once a query is accepted. A rename ends when its own view selects the old name again
 * without the new one, unless another variable has been given the old name.
 */
export function textOverQuery({
  text: held,
  selection,
  isFirstRead,
  defaults,
}: Shown & {
  /** Whether this is the first query read over the view the text was opened in. */
  isFirstRead: boolean;
}): OwnText {
  const { level, variables = [] } = selection;
  const isGiven = (name: string) =>
    held.renames.some((one) => one.level === level && one.to === name);
  const renames = held.renames.filter(
    (one) =>
      one.level !== level ||
      variables.includes(one.to) ||
      isGiven(one.from) ||
      !variables.includes(one.from),
  );
  const isOpening = isFirstRead && held.ahead === undefined;
  if (renames.length === held.renames.length && !isOpening) return held;
  const text = { ...settled({ text: held, defaults }), renames };
  return isOpening ? { ...text, ahead: aheadIn({ ...text, ...selection }) } : text;
}

/** Several messages' texts as the one text they read as together. */
export function textsJoined({
  texts,
  defaults,
}: {
  texts: readonly OwnText[];
  defaults: DefaultsRule;
}): OwnText {
  const all = texts.map((text) => settled({ text, defaults }));
  return {
    own: all.map(({ own }) => own).join("\n\n"),
    renames: all.flatMap(({ renames }) => renames),
    ahead: all.flatMap(({ ahead = [] }) => ahead),
    typed: undefined,
  };
}
