/**
 * The judge in the member's own words. The judge shown is worked out from it and the accepted
 * query each time, so no edit and no query change loses the words behind it. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-conversation-level.feature
 */
import { diffArrays } from "diff";

import { withMessages, type JudgeDraft, type JudgeMessage } from "./online-evaluation-judge.ts";
import {
  shownWordsOf,
  textAfterEdit,
  textAfterRename,
  textOverQuery,
  textsJoined,
  type OwnText,
  type QuerySelection,
} from "./online-evaluation-prompt-over-query.ts";
import type { EditorLevel } from "./online-evaluation-query-words.ts";
import type { VariableRename } from "./online-evaluation-variable-rename.ts";

export type JudgeSource = Readonly<{
  /** Everything but the words, which the texts below hold. */
  judge: JudgeDraft;
  /** A new evaluator's untouched prompt is today's default; a saved one's stays as saved. */
  followsDefaults: boolean;
  /** The view the judge was opened in. */
  level: EditorLevel;
  /** One for each message, or the prompt alone when there are none. */
  texts: readonly OwnText[];
}>;

/** The messages a judge holds; its prompt alone counts as the system message it would become. */
function messagesOf({ messages, prompt }: JudgeDraft): readonly JudgeMessage[] {
  return messages.length > 0 ? messages : [{ role: "system", content: prompt }];
}

const defaultsOf = ({ judge, followsDefaults }: JudgeSource) => ({
  resultType: judge.resultType,
  followsDefaults,
});

/** The judge as it opens; what its query gives it is known once that has parsed. */
export function judgeSourceOf({
  judge,
  level,
  followsDefaults = false,
}: {
  judge: JudgeDraft;
  level: EditorLevel;
  followsDefaults?: boolean;
}): JudgeSource {
  const texts = messagesOf(judge).map(({ content }) => ({
    own: content,
    renames: [],
    ahead: undefined,
    typed: undefined,
  }));
  return { judge, followsDefaults, level, texts };
}

/** A variable renamed in the query: every text goes on reading it, under its new name. */
export function sourceWithRename({
  source,
  rename,
  level,
}: {
  source: JudgeSource;
  rename: VariableRename;
  /** The view the renamed variable is in. */
  level: EditorLevel;
}): JudgeSource {
  const defaults = defaultsOf(source);
  const texts = source.texts.map((text) => textAfterRename({ text, rename, level, defaults }));
  return { ...source, texts };
}

/** The source once a query is accepted; the same source when no text changes. */
export function sourceOverQuery({
  source,
  selection,
}: {
  source: JudgeSource;
  selection: QuerySelection;
}): JudgeSource {
  if (selection.variables === undefined) return source;
  const isFirstRead = selection.level === source.level;
  const defaults = defaultsOf(source);
  const texts = source.texts.map((text) =>
    textOverQuery({ text, selection, isFirstRead, defaults }),
  );
  return texts.every((text, at) => text === source.texts[at]) ? source : { ...source, texts };
}

/**
 * The message each edited one was, by its place: first those unchanged and in order, then those
 * moved, then the ones left, in order, when as many are left on both sides.
 */
function placesBefore({
  shown,
  next,
}: {
  shown: readonly JudgeMessage[];
  next: readonly JudgeMessage[];
}): (number | undefined)[] {
  const keys = (messages: readonly JudgeMessage[]) =>
    messages.map(({ role, content }) => JSON.stringify([role, content]));
  const [before, after] = [keys(shown), keys(next)];
  const places: (number | undefined)[] = [];
  let at = 0;
  for (const { count, added, removed } of diffArrays(before, after)) {
    if (!removed) for (let one = 0; one < count; one++) places.push(added ? undefined : at + one);
    if (!added) at += count;
  }
  const leftOf = () => before.map((_, place) => place).filter((place) => !places.includes(place));
  after.forEach((key, to) => {
    places[to] ??= leftOf().find((place) => before[place] === key);
  });
  const left = leftOf();
  const changed = after.map((_, to) => to).filter((to) => places[to] === undefined);
  if (left.length === changed.length) changed.forEach((to, index) => (places[to] = left[index]));
  return places;
}

/** The source after an edit of the judge shown. */
export function sourceAfterEdit({
  source,
  next,
  selection,
}: {
  source: JudgeSource;
  next: JudgeDraft;
  selection: QuerySelection;
}): JudgeSource {
  const shown = messagesOf(judgeOverSelection({ source, selection }));
  const edited = messagesOf(next);
  const places = placesBefore({ shown, next: edited });
  const defaults = defaultsOf(source);
  const isAnotherType = next.resultType !== source.judge.resultType;
  // The single prompt of messages without a system message is all of them, and replaces them.
  const joined = edited.length === 1 && textsJoined({ texts: source.texts, defaults });
  const texts = edited.map(({ content: words }, index) => {
    const place = places[index];
    const from = (place === undefined ? joined : source.texts[place]) || undefined;
    const isKept = from && !(isAnotherType && shown[place ?? -1]?.content !== words);
    // A new message, or another result type's default, has none of the member's words yet.
    const text = isKept
      ? from
      : { renames: [], ahead: undefined, ...source.texts[0], own: "", typed: undefined };
    return textAfterEdit({ text, words, selection, defaults });
  });
  return { ...source, judge: next, texts };
}

/** The judge as shown: its own words over what the accepted query selects. */
export function judgeOverSelection({
  source,
  selection,
}: {
  source: JudgeSource;
  selection: QuerySelection;
}): JudgeDraft {
  const { judge } = source;
  const defaults = defaultsOf(source);
  const words = source.texts.map((text) => shownWordsOf({ text, selection, defaults }));
  if (messagesOf(judge).every(({ content }, at) => content === words[at])) return judge;
  if (judge.messages.length === 0) return { ...judge, prompt: words[0] ?? judge.prompt };
  const messages = judge.messages.map((one, at) => ({ ...one, content: words[at] ?? one.content }));
  return withMessages({ judge, messages });
}
