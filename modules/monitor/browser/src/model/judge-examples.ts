/**
 * A judge's examples in its editor: which are used, what can be added and what a save changes.
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import {
  type EvaluatorEngine,
  isJudgeEngine,
  JUDGE_EXAMPLES_MAX,
  type JudgeExample,
  type JudgeExamplesChange,
  judgeExamplesOf,
} from "@langwatch/evaluator-contract";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import {
  answerableExamplesOf,
  type JudgeDraft,
  type JudgeWrite,
} from "@langwatch/monitor-contract/draft";

import { exampleRowsOf, type ReviewExampleRow } from "./online-evaluation-review.ts";

/** Said where a correction is added, as an example shows what was judged. */
export const EXAMPLE_COPY_NOTE =
  "Copies the judged text into the evaluator, where everyone who can open it can read it.";

/** What a correction says of an example; its text is what was judged and never changes. */
const answerOf = ({ expected, note }: JudgeExample) => JSON.stringify([expected, note]);

const byId = (examples: readonly JudgeExample[]) =>
  new Map(examples.map((example) => [example.annotationId, example]));

const idsOf = (examples: readonly JudgeExample[]) =>
  new Set(examples.map(({ annotationId }) => annotationId));

/** `notUsed` says why the judge gets no such example; empty for one it does get. */
export type JudgeExampleRow = ReviewExampleRow & Readonly<{ notUsed: string }>;

const ANSWER_FIELDS = { pass_fail: "passed", category: "label", score: "score" } as const;

function notUsedWordsOf({
  judge: { resultType, scoreMin, scoreMax },
  example: { expected },
}: {
  judge: JudgeDraft;
  example: JudgeExample;
}): string {
  if (expected[ANSWER_FIELDS[resultType]] === undefined) return "Not used with this result type";
  if (resultType === "score") return `Not used: the judge scores from ${scoreMin} to ${scoreMax}`;
  return "Not used: its answer is not in the list";
}

/** Every example the draft holds; one its result type cannot answer stays listed until saved. */
export function draftExampleRowsOf(judge: JudgeDraft): JudgeExampleRow[] {
  const used = idsOf(answerableExamplesOf({ judge, examples: judge.examples }));
  return judge.examples.flatMap((example) =>
    exampleRowsOf([example]).map((row) => ({
      ...row,
      notUsed: used.has(row.annotationId) ? "" : notUsedWordsOf({ judge, example }),
    })),
  );
}

/** The corrections the draft can still take: not held yet, with an answer it can give. */
export function addableCorrectionsOf({
  judge,
  corrections,
}: {
  judge: JudgeDraft;
  corrections: readonly JudgeExample[];
}): JudgeExample[] {
  const held = idsOf(judge.examples);
  return answerableExamplesOf({ judge, examples: corrections }).filter(
    ({ annotationId }) => !held.has(annotationId),
  );
}

export function roomForExamplesOf(judge: JudgeDraft): number {
  return Math.max(0, JUDGE_EXAMPLES_MAX - judge.examples.length);
}

export function withExamples({
  judge,
  added,
}: {
  judge: JudgeDraft;
  added: readonly JudgeExample[];
}): JudgeDraft {
  return { ...judge, examples: [...judge.examples, ...added] };
}

export function withoutExample({
  judge,
  annotationId,
}: {
  judge: JudgeDraft;
  annotationId: string;
}): JudgeDraft {
  return {
    ...judge,
    examples: judge.examples.filter((example) => example.annotationId !== annotationId),
  };
}

/** What was written, with each example's answer and note as the save stored them. */
export function withStoredExamples({
  write,
  stored,
}: {
  write: JudgeWrite;
  /** The evaluator the save answered. */
  stored: HoldsExamples;
}): JudgeWrite {
  const { engine } = write;
  if (!engine || !isJudgeEngine(engine) || !engine.examples) return write;
  const kept = byId(judgeExamplesOf(stored?.engine));
  const examples = engine.examples.map((example) => {
    const { expected, note } = kept.get(example.annotationId) ?? example;
    return { ...example, expected, note };
  });
  return { ...write, engine: { ...engine, examples } };
}

/** The examples a member added or took out, kept while they look at one version and another. */
export type ExampleEdits = Readonly<{ added: ReadonlySet<string>; removed: ReadonlySet<string> }>;

export const NO_EXAMPLE_EDITS: ExampleEdits = { added: new Set(), removed: new Set() };

/** The examples edited, moved onto those of another version with what was added and removed. */
export function rebasedExamplesOf({
  held,
  from,
  to,
  edits,
}: {
  held: readonly JudgeExample[];
  /** The examples the edit started from, and those it goes on from. */
  from: readonly JudgeExample[];
  to: readonly JudgeExample[];
  /** What was changed before the version left now. */
  edits: ExampleEdits;
}): Readonly<{ examples: JudgeExample[]; edits: ExampleEdits }> {
  const started = byId(from);
  const has = idsOf(held);
  const gone = [...edits.removed, ...started.keys()].filter((id) => !has.has(id));
  const removed = new Set(gone);
  const edited = held.filter((example) => {
    const before = started.get(example.annotationId);
    const isChanged = !before || answerOf(before) !== answerOf(example);
    return isChanged || edits.added.has(example.annotationId);
  });
  const added = idsOf(edited);
  const left = to.filter(({ annotationId: id }) => !added.has(id) && !removed.has(id));
  return { examples: [...left, ...edited], edits: { added, removed } };
}

/** What is edited after a save: without the examples it dropped, and answered as it stored them. */
export function withSavedExamples({
  judge,
  saved,
  write,
}: {
  judge: JudgeDraft;
  /** The draft as it was saved, and what the save stored for it. */
  saved: JudgeDraft;
  write: JudgeWrite;
}): JudgeDraft {
  const wrote = byId(judgeExamplesOf(write.engine));
  const sent = byId(saved.examples);
  const examples = judge.examples.flatMap((example) => {
    const before = sent.get(example.annotationId);
    const stored = wrote.get(example.annotationId);
    if (!before) return [example];
    if (!stored) return [];
    // One edited since the save started keeps that edit.
    const held = answerOf(example);
    const isEdited = held !== answerOf(before);
    if (isEdited || held === answerOf(stored)) return [example];
    return [{ ...example, expected: stored.expected, note: stored.note }];
  });
  const isSame =
    examples.length === judge.examples.length &&
    examples.every((example, index) => example === judge.examples[index]);
  return isSame ? judge : { ...judge, examples };
}

type HoldsExamples = Readonly<{ engine?: EvaluatorEngine | null | undefined }> | undefined;

/** Examples both hold, under another answer or note. */
export function updatedExamplesOf({ from, to }: { from: HoldsExamples; to: JudgeWrite }): number {
  const shown = byId(judgeExamplesOf(to.engine));
  return judgeExamplesOf(from?.engine).filter((example) => {
    const other = shown.get(example.annotationId);
    return other !== undefined && answerOf(other) !== answerOf(example);
  }).length;
}

/** The corrections a refused save says are gone; empty for any other failure. */
export function goneCorrectionsOf(error: unknown): string[] {
  const handled = readHandledError(error);
  if (handled?.code !== "evaluator_example_correction_gone") return [];
  const { annotationIds } = handled.meta;
  return Array.isArray(annotationIds) ? annotationIds.filter((id) => typeof id === "string") : [];
}

/** Whether the version that runs, the label's or else the latest, holds examples. */
export function runsOnExamples({
  label,
  versions,
  labels,
}: {
  label: string | undefined;
  versions: readonly Readonly<{ version: number; engine?: EvaluatorEngine | null | undefined }>[];
  labels: readonly Readonly<{ label: string; version: number }>[];
}): boolean {
  const at = labels.find((row) => row.label === label)?.version;
  const version = at ?? Math.max(...versions.map((row) => row.version));
  return judgeExamplesOf(versions.find((row) => row.version === version)?.engine).length > 0;
}

/**
 * What a save changes of the examples, so one another person added in the meantime stays. One
 * taken out and added again under a newer correction is sent, as the save keeps it otherwise.
 */
export function examplesChangeOf({
  from,
  to,
  past,
}: {
  /** What was written last, or the version a save appends to; absent for a new evaluator. */
  from: HoldsExamples;
  to: JudgeWrite;
  /** Set when `from` is a later version than the one shown, whose newer corrections stand. */
  past?: Readonly<{
    /** The examples there were as the editor opened; any other came since, and stays. */
    known: ReadonlySet<string>;
  }>;
}): JudgeExamplesChange {
  const before = judgeExamplesOf(from?.engine);
  const after = judgeExamplesOf(to.engine);
  const had = byId(before);
  const has = idsOf(after);
  return {
    add: after.filter((example) => {
      const held = had.get(example.annotationId);
      return !held || (!past && answerOf(held) !== answerOf(example));
    }),
    remove: before.flatMap(({ annotationId }) =>
      has.has(annotationId) || (past && !past.known.has(annotationId)) ? [] : [annotationId],
    ),
  };
}

/** The change as a create or an update sends it: left out when no example changes. */
export function sentExamplesOf(change: JudgeExamplesChange): { examples?: JudgeExamplesChange } {
  return change.add.length + change.remove.length > 0 ? { examples: change } : {};
}

/** "1 example added, 1 updated, 2 removed, compared with v2"; empty when none changes. */
export function examplesChangeWordsOf({
  change: { add, remove },
  updated = 0,
  against,
}: {
  change: JudgeExamplesChange;
  /** Examples both versions hold under another correction: a later version keeps its own. */
  updated?: number;
  /** The version compared with, where the one shown is another. */
  against?: number | undefined;
}): string {
  const isPast = against !== undefined;
  const counts = [
    { count: add.length - (isPast ? 0 : updated), did: "added" },
    { count: isPast ? 0 : updated, did: "updated" },
    { count: remove.length, did: "removed" },
  ].filter(({ count }) => count > 0);
  const nounOf = (count: number) => (count === 1 ? "example" : "examples");
  const words = counts.map(({ count, did }, index) =>
    index === 0 ? `${count} ${nounOf(count)} ${did}` : `${count} ${did}`,
  );
  if (words.length > 0 && isPast) words.push(`compared with v${against}`);
  const keeps = updated === 1 ? "keeps its" : "keep their";
  const newer = `${updated} ${nounOf(updated)} ${keeps} newer correction from v${against}`;
  return [words.join(", "), isPast && updated > 0 ? newer : ""].filter(Boolean).join(". ");
}
