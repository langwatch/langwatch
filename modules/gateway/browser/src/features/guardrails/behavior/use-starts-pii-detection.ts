/**
 * Whether saving the guardrail form starts PII detection, by the evaluators as they are now: what
 * the form shows of them may be minutes old.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import { api } from "../../../behavior/gateway-api.ts";
import type { EditableGuardrail } from "../model/guardrail-choices.ts";

type EvaluatorChoice = { evaluatorId: string; label: string | null };

export function useStartsPiiDetection({
  projectId,
  guardrail,
}: {
  projectId: string;
  /** The guardrail being edited; null for a new one. */
  guardrail: EditableGuardrail | null;
}) {
  const utils = api.useUtils();
  /** Undefined when it could not be read. */
  const detectsPii = (choice: EvaluatorChoice): Promise<boolean | undefined> =>
    utils.gatewayGuardrails.evaluatorAtLabel.fetch({ projectId, ...choice }, { staleTime: 0 }).then(
      (evaluator) => evaluator.detectsPii,
      () => undefined,
    );

  return async ({ evaluatorId, label }: EvaluatorChoice): Promise<boolean> => {
    const savedId = guardrail?.evaluatorId ?? null;
    const savedLabel = guardrail?.evaluatorLabel ?? null;
    if (evaluatorId === savedId && label === savedLabel) return false;
    const [chosen, saved] = await Promise.all([
      detectsPii({ evaluatorId, label }),
      savedId === null ? false : detectsPii({ evaluatorId: savedId, label: savedLabel }),
    ]);
    // One that cannot be read may detect it: asking once too often is safe.
    return chosen !== false && saved !== true;
  };
}
