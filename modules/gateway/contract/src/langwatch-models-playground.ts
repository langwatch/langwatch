/**
 * One Models Playground run: a model, a mode, a text, answered with its latency and exact cost.
 * Spec: modules/gateway/specs/langwatch-models-playground.feature
 * Why: dev/docs/adr/276-the-models-playground-runs-through-the-models-door.md
 */
import { PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { HandledError, remediation, remediationFor } from "@langwatch/handled-error";
import {
  LANGWATCH_DECISION_MODEL_ID,
  LANGWATCH_EVALS_MODEL_ID,
  LANGWATCH_JUDGE_MODEL_ID,
  LANGWATCH_PII_MODEL_ID,
} from "@langwatch/model-provider-contract";
import type { Named } from "@langwatch/module";
import { z } from "zod";

export const PLAYGROUND_MODES = ["judge", "decision", "pii"] as const;
export type PlaygroundMode = (typeof PLAYGROUND_MODES)[number];

/** The one table of what each LangWatch model may run on the Playground, first mode first. */
export const PLAYGROUND_MODES_BY_MODEL: Readonly<Record<string, readonly PlaygroundMode[]>> = {
  [LANGWATCH_DECISION_MODEL_ID]: ["decision"],
  [LANGWATCH_EVALS_MODEL_ID]: ["judge", "decision"],
  [LANGWATCH_JUDGE_MODEL_ID]: ["judge"],
  [LANGWATCH_PII_MODEL_ID]: ["pii"],
};

/** The modes a model offers; a model the table lacks offers none. */
export function playgroundModesOf({ model }: { model: string }): readonly PlaygroundMode[] {
  return Object.hasOwn(PLAYGROUND_MODES_BY_MODEL, model) ? PLAYGROUND_MODES_BY_MODEL[model]! : [];
}

/** The longest text a run takes: one PII model batch, the one limit every mode shares. */
export const PLAYGROUND_MAX_TEXT_CHARACTERS = PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS;
export const PLAYGROUND_MAX_QUESTION_CHARACTERS = 1_000;
export const PLAYGROUND_MAX_CRITERIA_CHARACTERS = 2_000;

const playgroundRunInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    model: z.string().min(1),
    mode: z.enum(PLAYGROUND_MODES),
    text: z.string().trim().min(1).max(PLAYGROUND_MAX_TEXT_CHARACTERS),
    /** Decision only: the yes or no question asked about the text. */
    question: z.string().trim().min(1).max(PLAYGROUND_MAX_QUESTION_CHARACTERS).optional(),
    /** Judge only: what to check the text against, sent to the judge as its criteria. */
    criteria: z.string().trim().min(1).max(PLAYGROUND_MAX_CRITERIA_CHARACTERS).optional(),
  })
  .refine((input) => playgroundModesOf({ model: input.model }).includes(input.mode), {
    message: "this model does not run that mode",
    path: ["mode"],
  })
  .refine((input) => input.mode !== "decision" || input.question !== undefined, {
    message: "a Decision run needs a question",
    path: ["question"],
  })
  .refine((input) => input.mode !== "judge" || input.criteria !== undefined, {
    message: "a Judge run needs what to check",
    path: ["criteria"],
  });
export interface PlaygroundRunInputSchema extends Named<
  typeof playgroundRunInputSchemaDefinition
> {}
export const playgroundRunInputSchema: PlaygroundRunInputSchema =
  playgroundRunInputSchemaDefinition;
export type PlaygroundRunInput = z.infer<typeof playgroundRunInputSchema>;

const playgroundEntitySchema = z.object({
  type: z.string(),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
});

const runFactsShape = {
  model: z.string(),
  latencyMs: z.number().nonnegative(),
  /** What this run cost, in USD, as the credits ledger draws it. */
  costUsd: z.number().nonnegative(),
};

const playgroundRunResultSchemaDefinition = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("judge"),
    ...runFactsShape,
    passed: z.boolean(),
    score: z.number(),
    reasoning: z.string(),
  }),
  z.object({
    mode: z.literal("decision"),
    ...runFactsShape,
    question: z.string(),
    answer: z.boolean(),
  }),
  z.object({
    mode: z.literal("pii"),
    ...runFactsShape,
    text: z.string(),
    entities: z.array(playgroundEntitySchema),
    characters: z.number().int().nonnegative(),
  }),
]);
export interface PlaygroundRunResultSchema extends Named<
  typeof playgroundRunResultSchemaDefinition
> {}
export const playgroundRunResultSchema: PlaygroundRunResultSchema =
  playgroundRunResultSchemaDefinition;
export type PlaygroundRunResult = z.infer<typeof playgroundRunResultSchema>;

/** A run refused while the Playground is off for the organisation: off Cloud or a flag off. */
export class LangwatchModelsPlaygroundNotEnabledError extends HandledError {
  declare readonly code: "models_playground_not_enabled";

  constructor() {
    super(
      "models_playground_not_enabled",
      "The Models Playground opens once LangWatch models and prepaid credits are on for this organisation. Nothing was charged",
      { httpStatus: 403, fault: "customer", ...remediation("models_playground_not_enabled") },
    );
    this.name = "LangwatchModelsPlaygroundNotEnabledError";
  }
}

/** `meta.reason` of a run whose model refused the text; the page then asks for another model. */
export const PLAYGROUND_TEXT_REFUSED = "model_refused";

/** A run the models door refused, carrying the door's own code and status (ADR-276 decision 5). */
export class LangwatchModelsRunRefusedError extends HandledError {
  constructor({
    code,
    status,
    message,
    meta,
  }: {
    code: string;
    status: number;
    message: string;
    meta?: Record<string, unknown>;
  }) {
    super(code, message, {
      httpStatus: status,
      fault: status >= 500 ? "provider" : "customer",
      ...(meta ? { meta } : {}),
      // The code's tips are for a model that stopped halfway; a refused text has its own copy.
      ...(meta?.reason === PLAYGROUND_TEXT_REFUSED ? {} : remediationFor(code)),
    });
    this.name = "LangwatchModelsRunRefusedError";
  }
}
