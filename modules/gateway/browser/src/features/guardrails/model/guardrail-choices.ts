/** The words the guardrail screens use, and what a saved form sends. */
import {
  type GatewayGuardrailDirection,
  type GatewayGuardrailEvaluator,
  type GatewayGuardrailFailureMode,
  type GatewayGuardrailRefusal,
  readGatewayGuardrailRefusal,
  type GatewayGuardrailResource,
  type GuardrailAttachment,
} from "@langwatch/gateway-contract";

/** What the guardrail form edits of a saved guardrail. */
export type EditableGuardrail = Pick<
  GatewayGuardrailResource,
  | "id"
  | "name"
  | "description"
  | "evaluatorId"
  | "evaluatorLabel"
  | "variables"
  | "direction"
  | "failureMode"
>;

export const GUARDRAIL_MOMENT: Record<GatewayGuardrailDirection, { label: string; help: string }> =
  {
    PRE: {
      label: "Before the model call",
      help: "Checks the request before it reaches the model. The check has 0.8 seconds, or 15 for PII detection.",
    },
    POST: {
      label: "After the model call",
      help: "Checks the reply before the caller gets it. The check has 5 seconds, or 15 for PII detection. Streamed replies are not checked here.",
    },
    STREAM_CHUNK: {
      label: "On each streamed chunk",
      help: "Checks each piece of a streamed reply. The check has 50 milliseconds, and a piece it cannot check in time goes through.",
    },
  };

export const GUARDRAIL_FAILURE: Record<
  GatewayGuardrailFailureMode,
  { label: string; help: string }
> = {
  FAIL_CLOSED: {
    label: "Stop the request",
    help: "The caller gets an error. When the evaluator was too slow, the error says to try again.",
  },
  FAIL_OPEN: {
    label: "Let the request through",
    help: "The request goes on as if the check had passed.",
  },
};

const REFUSAL: Record<GatewayGuardrailRefusal, string> = {
  llm_judge: "LLM judge",
  agent: "agent judge",
  deterministic: "deterministic",
  calls_language_model: "calls a language model",
  not_a_guardrail: "gives no pass or fail",
  no_stream_chunks: "does not check streamed chunks",
  unknown_engine: "unknown type",
};

/** One that can be picked: its latest version runs here, or a label may name one that does. */
export function canPickGuardrailEvaluator(evaluator: GatewayGuardrailEvaluator): boolean {
  return evaluator.refusal === null || evaluator.labels.length > 0;
}

export function guardrailEvaluatorOptionText(evaluator: GatewayGuardrailEvaluator): string {
  if (evaluator.refusal === null) return evaluator.name;
  const reason = REFUSAL[evaluator.refusal];
  return canPickGuardrailEvaluator(evaluator)
    ? `${evaluator.name} (latest version: ${reason})`
    : `${evaluator.name} (${reason})`;
}

/** Why the chosen version cannot run at this moment of the call, or null when it can. */
export function guardrailRefusalText({
  evaluator,
  direction,
}: {
  evaluator: GatewayGuardrailEvaluator;
  direction: GatewayGuardrailDirection;
}): string | null {
  const { refusal } = readGatewayGuardrailRefusal({ ...evaluator, direction });
  if (refusal === null) return null;
  if (refusal === "no_stream_chunks") {
    return "A decision model does not check streamed chunks. Choose when it runs, or choose a specialised model or code.";
  }
  return `This version does not run on the gateway: ${REFUSAL[refusal]}. Choose a decision model, a specialised model or code.`;
}

const WIRE_DIRECTION = { PRE: "pre", POST: "post", STREAM_CHUNK: "stream_chunk" } as const;

/** A key's attachments with one more guardrail; every one it had stays. */
export function withGuardrailAttached({
  attachments,
  guardrailId,
  direction,
}: {
  attachments: readonly GuardrailAttachment[];
  guardrailId: string;
  direction: GatewayGuardrailDirection;
}): GuardrailAttachment[] {
  const wire = WIRE_DIRECTION[direction];
  const others = attachments.filter((attachment) => attachment.direction !== wire);
  const ids = attachments
    .filter((attachment) => attachment.direction === wire)
    .flatMap((attachment) => attachment.guardrailIds);
  return [...others, { direction: wire, guardrailIds: [...new Set([...ids, guardrailId])] }];
}
