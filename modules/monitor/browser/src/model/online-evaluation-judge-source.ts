/**
 * The judge as the member last typed or saved it. The judge shown is worked out from it and the
 * accepted query each time, so a query put back or an edit undone gives the words back. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-conversation-level.feature
 */
import {
  defaultPromptsHolding,
  type JudgeDraft,
  type JudgeMessage,
} from "./online-evaluation-judge.ts";
import {
  wordsOver,
  type QuerySelection,
  type WrittenText,
} from "./online-evaluation-prompt-over-query.ts";
import type { EditorLevel } from "./online-evaluation-query-words.ts";
import type { VariableRename } from "./online-evaluation-variable-rename.ts";

/** A text, and the others it has been, latest first: an edit undone or redone gives one back. */
type SourceText = Readonly<{
  own: WrittenText;
  others: readonly WrittenText[];
  /** The last key press made it, so the next one can replace it instead of keeping it. */
  isTyped: boolean;
}>;

export type JudgeSource = Readonly<{
  /** Everything but the words, which the texts below hold. */
  judge: JudgeDraft;
  /** A new evaluator's untouched prompt is today's default; a saved one's stays as saved. */
  followsDefaults: boolean;
  prompt: SourceText;
  messages: readonly SourceText[];
}>;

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
  const over = { level, variables: undefined };
  const opened = (text: string): SourceText => ({
    own: { text, over, names: {} },
    others: [],
    isTyped: false,
  });
  return {
    judge,
    followsDefaults,
    prompt: opened(judge.prompt),
    messages: judge.messages.map((message) => opened(message.content)),
  };
}

/** The source with every text it holds changed; the same source when none is. */
function withTexts({
  source,
  change,
}: {
  source: JudgeSource;
  change: (text: WrittenText) => WrittenText;
}): JudgeSource {
  const changed = (one: SourceText): SourceText => {
    const own = change(one.own);
    const others = one.others.map(change);
    const isSame = own === one.own && others.every((text, index) => text === one.others[index]);
    return isSame ? one : { ...one, own, others };
  };
  const prompt = changed(source.prompt);
  const messages = source.messages.map(changed);
  const isSame =
    prompt === source.prompt && messages.every((one, index) => one === source.messages[index]);
  return isSame ? source : { ...source, prompt, messages };
}

/** A variable renamed in the query: every text goes on reading it, under its new name. */
export function sourceWithRename({
  source,
  rename: { from, to },
  level,
}: {
  source: JudgeSource;
  rename: VariableRename;
  /** The view the renamed variable is in. */
  level: EditorLevel;
}): JudgeSource {
  return withTexts({
    source,
    change: (one) => {
      const { [from]: known, ...names } = one.names;
      const written = known?.written ?? from;
      return { ...one, names: written === to ? names : { ...names, [to]: { written, level } } };
    },
  });
}

/**
 * The source once a query is accepted. A saved query's first parse says what its judge was written
 * over. A rename ends when its own view selects the old name again without the new one, unless
 * another variable has been given the old name.
 */
export function sourceOverQuery({
  source,
  selection,
}: {
  source: JudgeSource;
  selection: QuerySelection;
}): JudgeSource {
  const { level, variables } = selection;
  if (variables === undefined) return source;
  return withTexts({
    source,
    change: (one) => {
      const isUnread = one.over.variables === undefined && one.over.level === level;
      const names = Object.entries(one.names).filter(
        ([now, renamed]) =>
          renamed.level !== level ||
          variables.includes(now) ||
          one.names[renamed.written] !== undefined ||
          !variables.includes(renamed.written),
      );
      const isKept = names.length === Object.keys(one.names).length;
      if (!isUnread && isKept) return one;
      return {
        ...one,
        over: isUnread ? selection : one.over,
        names: isKept ? one.names : Object.fromEntries(names),
      };
    },
  });
}

/**
 * The message each edited one was, by its place: first those unchanged from the start and from the
 * end, then those moved, then the ones left, in order, when as many are left on both sides.
 */
function placesBefore({
  shown,
  next,
}: {
  shown: readonly JudgeMessage[];
  next: readonly JudgeMessage[];
}): (number | undefined)[] {
  const isSame = (at: number, to: number) =>
    shown[at] !== undefined &&
    shown[at].role === next[to]?.role &&
    shown[at].content === next[to]?.content;
  const places = next.map((): number | undefined => undefined);
  const shorter = Math.min(shown.length, next.length);
  let start = 0;
  while (start < shorter && isSame(start, start)) places[start] = start++;
  const shift = shown.length - next.length;
  let end = next.length - 1;
  while (end >= start && end + shift >= start && isSame(end + shift, end)) {
    places[end] = end + shift;
    end--;
  }
  const leftOf = () => shown.map((_, at) => at).filter((at) => !places.includes(at));
  next.forEach((_, to) => {
    places[to] ??= leftOf().find((at) => isSame(at, to));
  });
  const left = leftOf();
  const changed = next.map((_, to) => to).filter((to) => places[to] === undefined);
  if (left.length === changed.length) changed.forEach((to, index) => (places[to] = left[index]));
  return places;
}

/**
 * The source after an edit of the judge shown. A changed text is the new source, with the ones it
 * has been beside it: a text typed back to what one of them shows is that one again.
 */
export function sourceAfterEdit({
  source,
  next,
  selection,
}: {
  source: JudgeSource;
  next: JudgeDraft;
  selection: QuerySelection;
}): JudgeSource {
  const shown = judgeOverSelection({ source, selection });
  const { resultType } = next;
  const { followsDefaults } = source;
  const words = (written: WrittenText) =>
    wordsOver({ written, selection, resultType, followsDefaults });
  // A default belongs to its result type, so another type's never comes back.
  const heldBy = ({ own, others }: SourceText): readonly WrittenText[] =>
    resultType === source.judge.resultType
      ? [own, ...others]
      : [own, ...others].filter((one) => defaultPromptsHolding(one.text) === undefined);
  const givenBack = ({ from, text }: { from: SourceText; text: string }) => {
    const held = heldBy(from);
    const at = held.findIndex((one) => words(one) === text);
    const back = held[at];
    const others = held.filter((one) => one !== back);
    return back && { own: back, others, isTyped: from.isTyped && at === 0 };
  };
  // Typing it again would give it whole, so a run of key presses keeps only what it started from.
  const isRetyped = (one: WrittenText) =>
    words(one) === one.text &&
    Object.keys(one.names).length === 0 &&
    JSON.stringify(one.over) === JSON.stringify(selection);
  const typed = ({ from, text }: { from: SourceText | undefined; text: string }): SourceText => {
    const held = from ? heldBy(from) : [];
    const isRun = from?.isTyped && isRetyped(from.own);
    const others = isRun ? held.filter((one) => one !== from.own) : held;
    return { own: { text, over: selection, names: {} }, others, isTyped: true };
  };

  const places = placesBefore({ shown: shown.messages, next: next.messages });
  const edited = next.messages.map(({ content: text }, index) => {
    const from = source.messages[places[index] ?? -1];
    return from && (givenBack({ from, text }) ?? typed({ from, text }));
  });
  // The message the single prompt is read from: the system message, or the only one.
  const ofPrompt = next.messages.findIndex(
    ({ role, content }) =>
      content === next.prompt && (role === "system" || next.messages.length === 1),
  );
  const prompt =
    edited[ofPrompt] ??
    givenBack({ from: source.prompt, text: next.prompt }) ??
    typed({ from: source.prompt, text: next.prompt });
  const messages = next.messages.map(
    ({ content: text }, index) =>
      edited[index] ?? (text === next.prompt ? prompt : typed({ from: undefined, text })),
  );
  return { ...source, judge: next, prompt, messages };
}

/** The judge as shown: its source over what the accepted query selects. */
export function judgeOverSelection({
  source: { judge, followsDefaults, ...source },
  selection,
}: {
  source: JudgeSource;
  selection: QuerySelection;
}): JudgeDraft {
  const { resultType } = judge;
  const words = (written: WrittenText) =>
    wordsOver({ written, selection, resultType, followsDefaults });
  const prompt = words(source.prompt.own);
  const texts = source.messages.map(({ own }) => words(own));
  const isSame =
    prompt === judge.prompt && judge.messages.every(({ content }, at) => content === texts[at]);
  if (isSame) return judge;
  const messages = judge.messages.map((one, at) => ({ ...one, content: texts[at] ?? one.content }));
  return { ...judge, prompt, messages };
}
