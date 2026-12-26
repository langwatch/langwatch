/** The words the guardrail screens use, and what a saved form sends. */
import {
  type GatewayGuardrailDirection,
  type GatewayGuardrailEvaluator,
  type GatewayGuardrailFailureMode,
  type GatewayGuardrailRefusal,
  readGatewayGuardrailRefusal,
  type GatewayGuardrailResource,
  type GatewayGuardrailVariables,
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
> & {
  /** As the wire carries it. */
  updatedAt: string;
  piiPriceConfirmedAt?: string | null;
};

/** What a filled-in form sends. */
export type GuardrailWrite = Omit<
  EditableGuardrail,
  "id" | "variables" | "updatedAt" | "piiPriceConfirmedAt"
> & {
  variables: GatewayGuardrailVariables;
  /** A yes to the price of PII detection, sent with the choice that starts it. */
  confirmsPiiPrice?: true;
};

type GuardrailCheckChoice = Pick<
  GuardrailWrite,
  "evaluatorId" | "evaluatorLabel" | "variables" | "direction"
>;

/** Whether the form runs what the guardrail already runs, which a save then leaves unchecked. */
export function isSameGuardrailCheck({
  guardrail,
  choice,
}: {
  guardrail: EditableGuardrail;
  choice: GuardrailCheckChoice;
}): boolean {
  const saved = guardrail.variables ?? {};
  const names = Object.keys(choice.variables);
  return (
    choice.evaluatorId === guardrail.evaluatorId &&
    choice.evaluatorLabel === guardrail.evaluatorLabel &&
    choice.direction === guardrail.direction &&
    names.length === Object.keys(saved).length &&
    names.every((name) => choice.variables[name] === saved[name])
  );
}

/** Whether the version chosen is what the guardrail runs already, and the price it still needs. */
export function guardrailPiiPriceOf({
  guardrail,
  confirmedAt,
  version,
  choice,
}: {
  /** The guardrail being edited; null for a new one. */
  guardrail: EditableGuardrail | null;
  confirmedAt: unknown;
  version: GatewayGuardrailEvaluator | undefined;
  choice: { evaluatorId: string; label: string | null };
}): "asked_on_save" | "unconfirmed" | null {
  if (!version?.detectsPii || confirmedAt) return null;
  const isRunning =
    guardrail?.evaluatorId === choice.evaluatorId && guardrail.evaluatorLabel === choice.label;
  return isRunning ? "unconfirmed" : "asked_on_save";
}

/** What an edit sends: only what changed, and what the check runs as one choice. */
export function changesOfGuardrail({
  guardrail,
  write,
}: {
  guardrail: EditableGuardrail;
  write: GuardrailWrite;
}): Partial<GuardrailWrite> {
  const { name, description, failureMode, ...choice } = write;
  return {
    ...(name === guardrail.name ? {} : { name }),
    ...(description === guardrail.description ? {} : { description }),
    ...(failureMode === guardrail.failureMode ? {} : { failureMode }),
    ...(isSameGuardrailCheck({ guardrail, choice }) ? {} : choice),
  };
}

export const GUARDRAIL_MOMENT: Record<GatewayGuardrailDirection, { label: string; help: string }> =
  {
    PRE: {
      label: "Before the model call",
      help: "Checks the request before it reaches the model. The check has 12 seconds, or 15 for PII detection.",
    },
    POST: {
      label: "After the model call",
      help: "Checks the reply before the caller gets it. The check has 12 seconds, or 15 for PII detection. Streamed replies are not checked here.",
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

/** Guardrails are project-scoped: only a key reaching exactly one project has one to edit. */
export function guardrailProjectIdOf(
  scopes: readonly { scopeType: string; scopeId: string }[],
): string | null {
  const projects = scopes.filter(({ scopeType }) => scopeType === "PROJECT");
  return projects.length === 1 ? projects[0]!.scopeId : null;
}

/** Every guardrail a key has attached, whenever it runs. */
export function attachedGuardrailIds(attachments: readonly GuardrailAttachment[]): Set<string> {
  return new Set(attachments.flatMap(({ guardrailIds }) => guardrailIds));
}

/** A key's attachments after some were switched, without those the project no longer has. */
export function withGuardrailsSwitched({
  attachments,
  guardrails,
  switched,
}: {
  attachments: readonly GuardrailAttachment[];
  guardrails: readonly { id: string; direction: GatewayGuardrailDirection }[];
  /** Only the guardrails that were changed, and whether each is now on. */
  switched: ReadonlyMap<string, boolean>;
}): GuardrailAttachment[] {
  const attached = attachedGuardrailIds(attachments);
  const on = guardrails.filter(({ id }) => switched.get(id) ?? attached.has(id));
  return (["PRE", "POST", "STREAM_CHUNK"] as const)
    .map((direction) => ({
      direction: WIRE_DIRECTION[direction],
      guardrailIds: on.filter((row) => row.direction === direction).map(({ id }) => id),
    }))
    .filter(({ guardrailIds }) => guardrailIds.length > 0);
}
