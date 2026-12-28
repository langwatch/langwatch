/**
 * Asks monitor's PII price question before a guardrail starts PII detection.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import { useLent } from "@langwatch/browser-host/lent";
import { PiiPriceQuestionToken } from "@langwatch/monitor-client";
import { Suspense, useState } from "react";

import type { EditableGuardrail } from "../model/guardrail-choices.ts";
import { useStartsPiiDetection } from "./use-starts-pii-detection.ts";

export function useGuardrailPiiPriceAsk({
  projectId,
  guardrail,
}: {
  projectId: string;
  guardrail: EditableGuardrail | null;
}) {
  const Question = useLent(PiiPriceQuestionToken);
  const startsPiiDetection = useStartsPiiDetection({ projectId, guardrail });
  const [isReading, setIsReading] = useState(false);
  const [pending, setPending] = useState<(() => void) | null>(null);
  return {
    /** Runs the save, once monitor lets one that starts PII detection go ahead. */
    ask: async ({
      choice,
      run,
    }: {
      choice: { evaluatorId: string; label: string | null };
      run: () => void;
    }) => {
      if (!Question) return run();
      setIsReading(true);
      const startsPii = await startsPiiDetection(choice);
      setIsReading(false);
      if (startsPii) setPending(() => run);
      else run();
    },
    /** Reading what the evaluator runs now, before a question or the save. */
    isReading,
    question:
      Question && pending ? (
        <Suspense fallback={null}>
          <Question
            projectId={projectId}
            onConfirm={() => {
              setPending(null);
              pending();
            }}
            onClose={() => setPending(null)}
          />
        </Suspense>
      ) : null,
  };
}
