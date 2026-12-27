/** The examples of the judge being edited, with the corrections it can still take. */
import { JUDGE_EXAMPLES_MAX } from "@langwatch/evaluator-contract";
import type { JudgeDraft } from "@langwatch/monitor-contract/draft";

import { useEvaluatorCorrections } from "../../behavior/use-evaluator-corrections.ts";
import {
  addableCorrectionsOf,
  draftExampleRowsOf,
  roomForExamplesOf,
  withExamples,
  withoutExample,
} from "../../model/judge-examples.ts";
import { exampleRowsOf } from "../../model/online-evaluation-review.ts";
import { JudgeExamples } from "../blocks/judge-examples.tsx";

export function JudgeExamplesField({
  projectId,
  evaluatorId,
  judge,
  onChange,
}: {
  projectId: string;
  /** The saved evaluator a save writes to; absent for a new one, which has no corrections. */
  evaluatorId: string | undefined;
  judge: JudgeDraft;
  onChange: (judge: JudgeDraft) => void;
}) {
  const { corrections, hasMore, retry } = useEvaluatorCorrections({ projectId, evaluatorId });
  const addable = addableCorrectionsOf({ judge, corrections });
  if (judge.examples.length === 0 && addable.length === 0 && !retry && !hasMore) return null;
  return (
    <JudgeExamples
      examples={draftExampleRowsOf(judge)}
      max={JUDGE_EXAMPLES_MAX}
      corrections={exampleRowsOf(addable)}
      hasMore={hasMore}
      retry={retry}
      room={roomForExamplesOf(judge)}
      onAdd={(ids) =>
        onChange(
          withExamples({
            judge,
            added: addable.filter(({ annotationId }) => ids.includes(annotationId)),
          }),
        )
      }
      onRemove={(annotationId) => onChange(withoutExample({ judge, annotationId }))}
    />
  );
}
