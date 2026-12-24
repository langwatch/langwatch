/**
 * What a guardrail's evaluator reads of the call in flight, from the variables the guardrail maps.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import { passesEvaluatorDataThrough } from "@langwatch/evaluation-contract";
import type {
  GatewayGuardrailDirection,
  GatewayGuardrailVariables,
} from "@langwatch/gateway-contract";

type CallText = Readonly<{ input: string; output: string }>;

/** Whether the gateway sends the request with a check after the model call. */
export function guardrailReadsRequest({
  direction,
  usesMonitor,
  variables,
}: {
  direction: GatewayGuardrailDirection;
  usesMonitor: boolean;
  variables: GatewayGuardrailVariables | null;
}): boolean {
  if (usesMonitor || direction !== "POST") return false;
  return Object.values(variables ?? {}).includes("input");
}

/**
 * A program reads its variables by the names it declares, so they travel as mappings; a built-in
 * evaluator has only input and output, so each is filled here and one left unmapped stays empty.
 */
export function guardrailEvaluatorDataOf({
  checkType,
  variables,
  call,
}: {
  checkType: string;
  variables: GatewayGuardrailVariables | null;
  call: CallText;
}): { data: CallText; mappings: { mapping: Record<string, { source: string }> } | null } {
  const mapped = variables ?? {};
  if (passesEvaluatorDataThrough(checkType)) {
    return {
      data: call,
      mappings: {
        mapping: Object.fromEntries(
          Object.entries(mapped).map(([name, source]) => [name, { source }]),
        ),
      },
    };
  }
  return {
    data: {
      input: mapped.input ? call[mapped.input] : "",
      output: mapped.output ? call[mapped.output] : "",
    },
    mappings: null,
  };
}
