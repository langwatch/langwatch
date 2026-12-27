/**
 * A judge's examples in its editor: which are used, what can be added and what a save changes.
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import {
  type EvaluatorEngine,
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

/** What is edited after a save, without the examples that save dropped. */
export function withSavedExamples({
  judge,
  saved,
  write,
}: {
  judge: JudgeDraft;
  /** The draft as it was saved, and what the save wrote for it. */
  saved: JudgeDraft;
  write: JudgeWrite;
}): JudgeDraft {
  const wrote = idsOf(judgeExamplesOf(write.engine));
  const dropped = idsOf(saved.examples.filter(({ annotationId }) => !wrote.has(annotationId)));
  if (!judge.examples.some(({ annotationId }) => dropped.has(annotationId))) return judge;
  return {
    ...judge,
    examples: judge.examples.filter(({ annotationId }) => !dropped.has(annotationId)),
  };
}

type HoldsExamples = Readonly<{ engine?: EvaluatorEngine | null | undefined }> | undefined;

/** Examples of the version a save appends to whose correction changed since the one shown. */
export function updatedExamplesOf({ from, to }: { from: HoldsExamples; to: JudgeWrite }): number {
  const answerOf = ({ expected, note }: JudgeExample) => JSON.stringify([expected, note]);
  const shown = new Map(
    judgeExamplesOf(to.engine).map((example) => [example.annotationId, answerOf(example)]),
  );
  return judgeExamplesOf(from?.engine).filter((example) => {
    const answer = shown.get(example.annotationId);
    return answer !== undefined && answer !== answerOf(example);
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

/** What a save changes of the examples, so one another person added in the meantime stays. */
export function examplesChangeOf({
  from,
  to,
}: {
  /** What was written last, or the version a save appends to; absent for a new evaluator. */
  from: HoldsExamples;
  to: JudgeWrite;
}): JudgeExamplesChange {
  const before = judgeExamplesOf(from?.engine);
  const after = judgeExamplesOf(to.engine);
  const had = idsOf(before);
  const has = idsOf(after);
  return {
    add: after.filter(({ annotationId }) => !had.has(annotationId)),
    remove: before.flatMap(({ annotationId }) => (has.has(annotationId) ? [] : [annotationId])),
  };
}

/** The change as a create or an update sends it: left out when no example changes. */
export function sentExamplesOf(change: JudgeExamplesChange): { examples?: JudgeExamplesChange } {
  return change.add.length + change.remove.length > 0 ? { examples: change } : {};
}

/** "1 example added, 2 removed, compared with v2"; empty when none changes. */
export function examplesChangeWordsOf({
  change: { add, remove },
  updated = 0,
  against,
}: {
  change: JudgeExamplesChange;
  /** Examples the version compared with holds under a newer correction, which the save keeps. */
  updated?: number;
  /** The version compared with, where the one shown is another. */
  against?: number | undefined;
}): string {
  const counts = [
    { count: add.length, did: "added" },
    { count: remove.length, did: "removed" },
  ].filter(({ count }) => count > 0);
  const nounOf = (count: number) => (count === 1 ? "example" : "examples");
  const words = counts.map(({ count, did }, index) =>
    index === 0 ? `${count} ${nounOf(count)} ${did}` : `${count} ${did}`,
  );
  if (words.length > 0 && against !== undefined) words.push(`compared with v${against}`);
  const keeps = updated === 1 ? "keeps its" : "keep their";
  const newer = `${updated} ${nounOf(updated)} ${keeps} newer correction from v${against}`;
  return [words.join(", "), updated > 0 ? newer : ""].filter(Boolean).join(". ");
}
