/**
 * Asks monitor's PII price question before a guardrail starts PII detection.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import { useLent } from "@langwatch/browser-host/lent";
import { type PiiPriceAnswer, PiiPriceQuestionToken } from "@langwatch/monitor-client";
import { Suspense, useState } from "react";

import { api } from "../../../behavior/gateway-api.ts";
import { useGuardrailSaveFailure } from "./use-save-guardrail.ts";

export function useGuardrailPiiPriceAsk({ projectId }: { projectId: string }) {
  const Question = useLent(PiiPriceQuestionToken);
  const [pending, setPending] = useState<((answer: PiiPriceAnswer) => void) | null>(null);
  return {
    /** Runs the save, once monitor lets one that starts PII detection go ahead. */
    ask: ({ startsPii, run }: { startsPii: boolean; run: (answer: PiiPriceAnswer) => void }) => {
      if (Question && startsPii) setPending(() => run);
      else run({});
    },
    question:
      Question && pending ? (
        <Suspense fallback={null}>
          <Question
            projectId={projectId}
            onConfirm={(answer) => {
              setPending(null);
              pending(answer);
            }}
            onClose={() => setPending(null)}
          />
        </Suspense>
      ) : null,
  };
}

/** Keeps the yes on one guardrail, without touching what an open form is about to save. */
export function useConfirmGuardrailPiiPrice({ projectId }: { projectId: string }) {
  const utils = api.useUtils();
  const showFailure = useGuardrailSaveFailure({ projectId });
  const mutation = api.gatewayGuardrails.confirmPiiPrice.useMutation({
    onSuccess: () => utils.gatewayGuardrails.list.invalidate({ projectId }),
    onError: (error) => showFailure({ error, fallbackTitle: "Couldn't confirm the price" }),
  });
  return (id: string) => mutation.mutate({ projectId, id });
}
