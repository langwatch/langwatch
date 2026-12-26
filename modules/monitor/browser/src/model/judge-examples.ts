/**
 * A judge's examples in its editor: which are used, what can be added and what a save changes.
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import type { EvaluationReviews } from "@langwatch/evaluation-contract";
import {
  JUDGE_EXAMPLES_MAX,
  type JudgeExample,
  type JudgeExamplesChange,
  judgeExamplesOf,
} from "@langwatch/evaluator-contract";
import {
  answerableExamplesOf,
  type JudgeDraft,
  type JudgeWrite,
} from "@langwatch/monitor-contract/draft";

import { exampleRowsOf, type ReviewExampleRow } from "./online-evaluation-review.ts";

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
  corrections: EvaluationReviews["examples"];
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

/** What a save changes of the examples, so one another person added in the meantime stays. */
export function examplesChangeOf({
  from,
  to,
}: {
  /** What was written last; absent for a new evaluator. */
  from: JudgeWrite | undefined;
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

/** "1 example added, 2 removed"; empty when none changes. */
export function examplesChangeWordsOf({ add, remove }: JudgeExamplesChange): string {
  const noun = (count: number) => (count === 1 ? "1 example" : `${count} examples`);
  if (add.length === 0) return remove.length === 0 ? "" : `${noun(remove.length)} removed`;
  const added = `${noun(add.length)} added`;
  return remove.length === 0 ? added : `${added}, ${remove.length} removed`;
}
