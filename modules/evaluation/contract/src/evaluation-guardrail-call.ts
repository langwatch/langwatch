import { type PrincipalRef, principalRefSchema } from "@langwatch/authorization";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";
import { HandledError, remediation } from "@langwatch/handled-error";
import type { Named } from "@langwatch/module";
import { z } from "zod";

/** Any JSON object. `thread_id` is named because reading a stored conversation asks for more. */
const evaluateBodySchemaDefinition = z.looseObject({ thread_id: z.unknown().optional() });
export interface EvaluateBodySchema extends Named<typeof evaluateBodySchemaDefinition> {}
export const evaluateBodySchema: EvaluateBodySchema = evaluateBodySchemaDefinition;

/** Who a call's key stands for, null for a legacy key. */
const guardrailCallCredentialSchemaDefinition = z.object({
  principal: principalRefSchema.nullable(),
});
export interface GuardrailCallCredentialSchema extends Named<
  typeof guardrailCallCredentialSchemaDefinition
> {}
export const guardrailCallCredentialSchema: GuardrailCallCredentialSchema =
  guardrailCallCredentialSchemaDefinition;

/** The variable a guardrail call's `thread_id` fills with the stored conversation. */
export const GUARDRAIL_CONVERSATION_VARIABLE = "conversation";

/** What an engine that cannot judge one request on its own reads instead. */
export type StoredResultsEngine = "deterministic" | "agent" | "topic_clustering" | "batch";

const READS: Readonly<Record<StoredResultsEngine, string>> = {
  deterministic: "A Deterministic evaluation reads stored traces with a query",
  agent: "An agent judge looks up stored traces before it answers and runs as an online evaluation",
  topic_clustering: "Topic clustering reads a whole window of stored traces",
  batch: "A batch evaluation judges a whole window of stored traces",
};

/** The evaluation reads stored traces, so it cannot answer for a request that is happening now. */
export class EngineNotRealtimeError extends HandledError {
  declare readonly code: "engine_not_realtime";

  constructor({ engine }: { engine: StoredResultsEngine }) {
    super(
      "engine_not_realtime",
      `${READS[engine]}, so it cannot run on a live request. Use an LLM judge, a decision, code or a specialised evaluator as the guardrail.`,
      {
        httpStatus: 422,
        fault: "customer",
        retryable: false,
        meta: { engine },
        ...remediation("engine_not_realtime"),
      },
    );
    this.name = "EngineNotRealtimeError";
  }
}

/** One stored conversation, read for a guardrail call that names its thread. */
export type GuardrailConversationInput = Readonly<{
  projectId: string;
  threadId: string;
  /** The evaluator's settings: its model and max tokens bound the transcript. */
  settings: Record<string, unknown>;
  /** Who the call's key stands for, null for a legacy key: the judge reads what it may read. */
  principal: PrincipalRef | null;
  /** Which form the evaluator reads: content hidden from the other one does not matter. */
  reads: "transcript" | "turns";
}>;

/** The conversation as a judge reads it, and as the evaluators that take turns read it. */
export type GuardrailConversation = Readonly<{
  /** Empty when the thread has no stored traces yet. */
  transcript: string;
  turns: readonly Readonly<{ input?: string; output?: string }>[];
}>;

/** The conversation, or that the form read holds content the key may not see: it is not judged. */
export type GuardrailConversationReading =
  | (GuardrailConversation & Readonly<{ kind: "read" }>)
  | Readonly<{ kind: "hidden" }>;

/**
 * Whether a finished evaluator said nothing at all. A label alone is an answer: a category that
 * counts as a fail has set `passed` by now, so one that did not has no failing categories set.
 */
export function hasNoVerdict(result: SingleEvaluationResult): boolean {
  return (
    result.status === "processed" &&
    typeof result.passed !== "boolean" &&
    !Number.isFinite(result.score) &&
    !result.label?.trim()
  );
}
