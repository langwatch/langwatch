/**
 * Asks monitor's PII price question before a guardrail starts PII detection.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import { useLent } from "@langwatch/browser-host/lent";
import { PiiPriceQuestionToken } from "@langwatch/monitor-client";
import { Suspense, useState } from "react";

export function useGuardrailPiiPriceAsk({ projectId }: { projectId: string }) {
  const Question = useLent(PiiPriceQuestionToken);
  const [pending, setPending] = useState<(() => void) | null>(null);
  return {
    /** Runs the save, once monitor lets one that starts PII detection go ahead. */
    ask: ({ startsPii, run }: { startsPii: boolean; run: () => void }) => {
      if (Question && startsPii) setPending(() => run);
      else run();
    },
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
