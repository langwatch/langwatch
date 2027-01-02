import type {
  EvaluationResult,
  EvaluationResultError,
  EvaluationResultSkipped,
} from "@langwatch/evaluator-contract";
import type { Named } from "@langwatch/module";
import { z } from "zod";

import { evaluatorFailureKindSchema, type EvaluatorFailureKind } from "./evaluator-failure.ts";

const evaluatorParamsSchemaDefinition = z.object({
  evaluator: z
    .string()
    .describe(
      "Which evaluator to run. Either a built-in id (`ragas/faithfulness`), the slug of a monitor configured in this project, or `evaluators/{slug|id}` for a saved evaluator. `GET /api/evaluations/list` returns the built-in ids.",
    ),
});
export interface EvaluatorParamsSchema extends Named<typeof evaluatorParamsSchemaDefinition> {}
export const evaluatorParamsSchema: EvaluatorParamsSchema = evaluatorParamsSchemaDefinition;

const namespacedEvaluatorParamsSchemaDefinition = z.object({
  evaluator: z.string().describe("First segment of the evaluator id, such as `ragas`"),
  subpath: z.string().describe("Second segment of the evaluator id, such as `faithfulness`"),
});
export interface NamespacedEvaluatorParamsSchema extends Named<
  typeof namespacedEvaluatorParamsSchemaDefinition
> {}
export const namespacedEvaluatorParamsSchema: NamespacedEvaluatorParamsSchema =
  namespacedEvaluatorParamsSchemaDefinition;

const batchEvaluationInputSchemaDefinition = z.object({
  evaluation: z
    .string()
    .describe("Which evaluator to run, addressed the same way the evaluate endpoints address it"),
  experimentSlug: z
    .string()
    .optional()
    .describe(
      "Groups the results under an experiment. Omit it and a batch id is generated instead.",
    ),
  batchId: z
    .string()
    .optional()
    .describe("Older name for experimentSlug, used when that is absent"),
  datasetSlug: z.string().describe("The saved dataset to evaluate"),
  data: z
    .looseObject({})
    .optional()
    .nullable()
    .describe("Extra fields merged into every row before evaluating"),
  settings: z
    .looseObject({})
    .optional()
    .nullable()
    .describe("Per-call overrides of the evaluator's settings"),
});
export interface BatchEvaluationInputSchema extends Named<
  typeof batchEvaluationInputSchemaDefinition
> {}
export const batchEvaluationInputSchema: BatchEvaluationInputSchema =
  batchEvaluationInputSchemaDefinition;

export type BatchEvaluationRESTParams = z.infer<typeof batchEvaluationInputSchema>;

/**
 * The body an evaluate door parses.
 * Schema declared here, not imported from @langwatch/evaluator-browser, per value-import boundary.
 */
const evaluationInputSchemaDefinition = z.object({
  trace_id: z
    .string()
    .optional()
    .nullable()
    .describe("Attaches the result to a trace you already sent"),
  evaluation_id: z
    .string()
    .optional()
    .nullable()
    .describe("Supply your own id to make the call idempotent"),
  evaluator_id: z.string().optional().nullable(),
  name: z
    .string()
    .optional()
    .nullable()
    .describe("Overrides the name the result is recorded under"),
  data: z
    .looseObject({})
    .describe(
      "What the evaluator scores. Which fields are required depends on the evaluator; its own entry under Built-in Evaluators lists them.",
    ),
  settings: z
    .looseObject({})
    .optional()
    .nullable()
    .describe(
      "Per-call overrides of the evaluator's settings. Anything omitted falls back to the saved evaluator or monitor, then to the evaluator's own defaults.",
    ),
  as_guardrail: z
    .boolean()
    .optional()
    .nullable()
    .default(false)
    .describe(
      "Evaluate as a guardrail: a skipped or failed evaluation answers `passed` rather than an error, so a caller can gate on one field. A failed PII detection answers `passed: false`, and so does a guardrail that judged nothing in a project with `release_guardrails_block_unjudged` on. Three still answer `passed: true` there: one that is switched off, PII detection that is not paid for or has no PII model, and a moderation check whose keys were never set up. Read `status` when you need a completed check. The /api/guardrails path sets this for you.",
    ),
  thread_id: z
    .string()
    .optional()
    .describe(
      "Guardrails only, and only in a project with `release_guardrails_block_unjudged` on: the conversation this request belongs to. Its stored traces are read into the `conversation` variable, unless you send that variable yourself. Needs the traces:view permission.",
    ),
});
export interface EvaluationInputSchema extends Named<typeof evaluationInputSchemaDefinition> {}
export const evaluationInputSchema: EvaluationInputSchema = evaluationInputSchemaDefinition;

export type EvaluationRESTParams = z.infer<typeof evaluationInputSchema>;

/** The body a guardrail door documents: the variables may be top-level keys, or a thread alone. */
const guardrailInputSchemaDefinition = z.object({
  ...evaluationInputSchemaDefinition.shape,
  data: z
    .looseObject({})
    .optional()
    .describe(
      "The evaluator's variables. Required, unless the project has `release_guardrails_block_unjudged` on: they can then be top-level keys instead, and a call that sends `thread_id` may send none.",
    ),
});
export interface GuardrailInputSchema extends Named<typeof guardrailInputSchemaDefinition> {}
export const guardrailInputSchema: GuardrailInputSchema = guardrailInputSchemaDefinition;

/**
 * What an evaluate door answers with: the evaluator's own result minus the
 * traceback, plus the guardrail verdict when the call asked for one.
 */
export type EvaluationRESTResult = (
  | EvaluationResult
  | (EvaluationResultSkipped & { code?: string })
  | (Omit<EvaluationResultError, "traceback"> & {
      kind?: EvaluatorFailureKind;
      code?: string;
      hint?: string;
    })
) & {
  passed?: boolean | null;
};

/** Three shapes discriminated by status; error details are stripped at the boundary. */
const evaluateResponseSchemaDefinition = z.union([
  z.object({
    status: z.literal("processed"),
    score: z.number().optional(),
    passed: z.boolean().optional(),
    label: z.string().optional(),
    details: z.string().optional(),
    cost: z
      .object({ currency: z.string(), amount: z.number() })
      .optional()
      .describe("What running the evaluator cost"),
    raw_response: z.unknown().optional().describe("The evaluator's own output, unprocessed"),
  }),
  z.object({
    status: z.literal("skipped"),
    code: z
      .string()
      .optional()
      .describe(
        "On a guardrail that did not pass because its evaluator skipped: the reason, or `evaluator_skipped`",
      ),
    details: z.string().optional().describe("Why the evaluator declined to score this input"),
    cost: z
      .object({ currency: z.string(), amount: z.number() })
      .optional()
      .describe("What the attempt cost, when the evaluator spent money before declining to score"),
    passed: z
      .boolean()
      .optional()
      .describe(
        "In guardrail mode, true. In a project with `release_guardrails_block_unjudged` on false, since nothing was judged, except for a guardrail that is switched off, PII detection that is not paid for or has no PII model, and a moderation check whose keys were never set up",
      ),
  }),
  z.object({
    status: z.literal("error"),
    error_type: z
      .literal("EVALUATOR_ERROR")
      .describe("Constant: the evaluator's own type is not exposed"),
    kind: evaluatorFailureKindSchema
      .optional()
      .describe("Why the evaluator could not run, as a stable code"),
    code: z
      .string()
      .optional()
      .describe(
        "On a guardrail that did not pass because nothing was judged: the exact reason, such as `engine_not_realtime`, `evaluator_missing_field` or `evaluator_timeout`",
      ),
    meta: z
      .record(z.string(), z.unknown())
      .optional()
      .describe("What the code needs to be acted on, such as the missing field"),
    hint: z.string().optional().describe("What to do about it"),
    details: z
      .string()
      .describe(
        "The evaluator's message, with known provider key formats and the value after an api key, access key, secret, token or password label redacted",
      ),
    passed: z
      .boolean()
      .optional()
      .describe(
        "In guardrail mode, false for PII detection, a timeout and an evaluator this server cannot run, and for every evaluator in a project with `release_guardrails_block_unjudged` on; true otherwise, so a failure does not block",
      ),
  }),
]);
export interface EvaluateResponseSchema extends Named<typeof evaluateResponseSchemaDefinition> {}
export const evaluateResponseSchema: EvaluateResponseSchema = evaluateResponseSchemaDefinition;

/**
 * A refusal from the evaluate family. `error` is the sentence (long-standing
 * wire shape). A missing field also carries `kind` — the stable
 * `HandledError` code, kept as `kind` for back-compat — and `meta` naming the field.
 */
const evaluateErrorSchemaDefinition = z.object({
  error: z.string().describe("The failure, as a sentence"),
  kind: z.string().optional().describe("Stable failure code, on the failures that carry one"),
  meta: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("What the code needs to be acted on, such as the missing field"),
  retryable: z.boolean().optional().describe("True when the same call can simply be sent again"),
  passed: z.boolean().optional().describe("False on a guardrail call that was cut before it ran"),
});
export interface EvaluateErrorSchema extends Named<typeof evaluateErrorSchemaDefinition> {}
export const evaluateErrorSchema: EvaluateErrorSchema = evaluateErrorSchemaDefinition;

/** What a guardrail call's 504 adds to the timeout envelope (`evaluation_response_timeout`). */
export const guardrailTimeoutFields = {
  passed: z
    .literal(false)
    .optional()
    .describe("Guardrail calls only: false, as for any guardrail whose evaluator ran out of time"),
};

const evaluatorSettingsSchema = z.object({
  name: z.string().describe("Display name of the evaluator"),
  description: z.string(),
  category: z.string(),
  docsUrl: z.string().optional(),
  isGuardrail: z.boolean().describe("Whether this evaluator can gate a request as a guardrail"),
  requiredFields: z.array(z.string()).describe("`data` keys the evaluate call must supply"),
  optionalFields: z.array(z.string()),
  settings: z.record(z.string(), z.unknown()).describe("Each setting's default and description"),
  settings_json_schema: z
    .record(z.string(), z.unknown())
    .describe("JSON Schema for this evaluator's settings object"),
  envVars: z.array(z.string()).describe("Server-side variables the evaluator needs configured"),
  result: z.record(z.string(), z.unknown()).describe("What its score, passed and label mean"),
});

const evaluatorCatalogueResponseSchemaDefinition = z.object({
  evaluators: z
    .record(z.string(), evaluatorSettingsSchema)
    .describe("Keyed by evaluator id, the value you put in the evaluate path"),
});
export interface EvaluatorCatalogueResponseSchema extends Named<
  typeof evaluatorCatalogueResponseSchemaDefinition
> {}
export const evaluatorCatalogueResponseSchema: EvaluatorCatalogueResponseSchema =
  evaluatorCatalogueResponseSchemaDefinition;

/** Legacy error response predating ADR-045: sentences not codes, split between message/error. */
const legacySentenceErrorSchemaDefinition = z.object({
  message: z.string().optional().describe("Set when the request was rejected before validation"),
  error: z.string().optional().describe("Set when the body parsed and then failed validation"),
});
export interface LegacySentenceErrorSchema extends Named<
  typeof legacySentenceErrorSchemaDefinition
> {}
export const legacySentenceErrorSchema: LegacySentenceErrorSchema =
  legacySentenceErrorSchemaDefinition;

/** What an accepted write answers with when there is nothing to return. */
const acknowledgementSchemaDefinition = z.object({
  message: z.string().describe("Human-readable confirmation"),
});
export interface AcknowledgementSchema extends Named<typeof acknowledgementSchemaDefinition> {}
export const acknowledgementSchema: AcknowledgementSchema = acknowledgementSchemaDefinition;

export const AZURE_SAFETY_PROVIDER_KEY = "azure_safety";

export const AZURE_SAFETY_NOT_CONFIGURED_MESSAGE =
  "Azure Safety provider not configured. Configure it in Settings → Model Providers to run this evaluator.";

export function isAzureEvaluatorType(evaluatorType: string): boolean {
  return evaluatorType.startsWith("azure/");
}
