/**
 * Asks monitor's PII price question before a deploy label moves to PII detection.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { useLent } from "@langwatch/browser-host/lent";
import { PiiPriceQuestionToken } from "@langwatch/monitor-client";
import { useState } from "react";

type LabelMove = { labels: readonly string[]; answer: (goesAhead: boolean) => void };

export function useLabelPriceAsk({
  projectId,
  evaluatorId,
}: {
  projectId: string;
  evaluatorId: string;
}) {
  const Question = useLent(PiiPriceQuestionToken);
  const [move, setMove] = useState<LabelMove | null>(null);
  const answerWith = (goesAhead: boolean) => {
    setMove(null);
    move?.answer(goesAhead);
  };
  return {
    /** Whether the labels may be saved, once the member answered. */
    ask: ({ piiLabels }: { piiLabels: readonly string[] }): Promise<boolean> =>
      Question && piiLabels.length > 0
        ? new Promise((answer) => setMove({ labels: piiLabels, answer }))
        : Promise.resolve(true),
    /** Drops a move nobody answered yet, so its labels are not saved later. */
    cancel: () => answerWith(false),
    question:
      Question && move ? (
        <Question
          projectId={projectId}
          movedLabels={{ evaluatorId, labels: move.labels }}
          onConfirm={() => answerWith(true)}
          onClose={() => answerWith(false)}
        />
      ) : null,
  };
}
