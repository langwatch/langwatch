/**
 * The judge shown, text by text, with what the last change of the query did to each. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-conversation-level.feature
 */
import { diffArrays } from "diff";

import { withMessages, type JudgeDraft, type JudgeMessage } from "./online-evaluation-judge.ts";
import {
  textAfterRename,
  textOverQuery,
  type JudgeText,
  type QuerySelection,
} from "./online-evaluation-prompt-over-query.ts";
import type { EditorLevel } from "./online-evaluation-query-words.ts";
import type { VariableRename } from "./online-evaluation-variable-rename.ts";

export type JudgeSource = Readonly<{
  /** Everything but the words, which the texts below hold. */
  judge: JudgeDraft;
  /** A new evaluator's untouched prompt is today's default; a saved one's stays as saved. */
  followsDefaults: boolean;
  /** The query the texts are shown over. */
  over: QuerySelection;
  /** The variables renamed so far, each by its first name and the one it has now. */
  renames: readonly VariableRename[];
  /** One for each message, or the prompt alone when there are none. */
  texts: readonly JudgeText[];
}>;

/** The messages a judge holds; its prompt alone counts as the system message it would become. */
function messagesOf({ messages, prompt }: JudgeDraft): readonly JudgeMessage[] {
  return messages.length > 0 ? messages : [{ role: "system", content: prompt }];
}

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
  const texts = messagesOf(judge).map(({ content }) => ({ text: content }));
  return { judge, followsDefaults, over: { level, variables: undefined }, renames: [], texts };
}

/** A variable renamed in the query: every text goes on reading it, under its new name. */
export function sourceWithRename({
  source,
  rename,
}: {
  source: JudgeSource;
  rename: VariableRename;
}): JudgeSource {
  const { from, to } = rename;
  const first = source.renames.find((one) => one.to === from)?.from ?? from;
  const others = source.renames.filter((one) => one.to !== from && one.from !== first);
  return {
    ...source,
    renames: first === to ? others : [...others, { from: first, to }],
    texts: source.texts.map((text) => textAfterRename(text, rename)),
  };
}

/** The source once a query is accepted; the same source when it selects what the last one did. */
export function sourceOverQuery({
  source,
  selection: to,
}: {
  source: JudgeSource;
  selection: QuerySelection;
}): JudgeSource {
  const { over: from, followsDefaults } = source;
  const isSame = from.level === to.level && String(from.variables) === String(to.variables);
  if (to.variables === undefined || isSame) return source;
  const { resultType } = source.judge;
  // A query that selects the old name beside the new one gives it to another variable.
  const renames = source.renames.filter(
    (one) => ![one.from, one.to].every((name) => to.variables?.includes(name)),
  );
  const change = { from, to, renames, resultType, followsDefaults };
  const texts = source.texts.map((text) => textOverQuery(text, change));
  return { ...source, over: to, renames, texts };
}

/**
 * The message each edited one was, by its place: all the same when only one was edited. Otherwise
 * those unchanged and in order, then those moved, then the ones left when as many are left.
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
  const edits = after.filter((key, place) => key !== before[place]).length;
  if (before.length === after.length && edits <= 1) return before.map((_, place) => place);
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

/** The source after an edit of the judge shown: exactly what was typed. */
export function sourceAfterEdit({
  source,
  next,
  selection,
}: {
  source: JudgeSource;
  next: JudgeDraft;
  selection: QuerySelection;
}): JudgeSource {
  const settled = sourceOverQuery({ source, selection });
  const edited = messagesOf(next);
  const shown = messagesOf(judgeOverSelection({ source: settled, selection }));
  const places = placesBefore({ shown, next: edited });
  const texts = edited.map(({ content }, index) => ({
    ...settled.texts[places[index] ?? -1],
    text: content,
  }));
  return { ...settled, judge: next, texts };
}

/** The judge as shown over what the accepted query selects. */
export function judgeOverSelection({
  source,
  selection,
}: {
  source: JudgeSource;
  selection: QuerySelection;
}): JudgeDraft {
  const { judge } = source;
  const { texts } = sourceOverQuery({ source, selection });
  if (messagesOf(judge).every(({ content }, at) => content === texts[at]?.text)) return judge;
  if (judge.messages.length === 0) return { ...judge, prompt: texts[0]?.text ?? judge.prompt };
  const messages = judge.messages.map((one, at) => ({
    ...one,
    content: texts[at]?.text ?? one.content,
  }));
  return withMessages({ judge, messages });
}
