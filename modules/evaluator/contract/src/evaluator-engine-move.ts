/**
 * What the upgrade's move of evaluators onto LangWatch engines did to each one: moved, already
 * moved, or left with a reason. Ids and types only, never names (ADR-202).
 * @see modules/evaluator/specs/evaluator-move-to-engines.feature
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

import { evaluatorEngineKindSchema } from "./evaluator-engine.ts";

export const EVALUATOR_ENGINE_MOVE_LEFT_REASONS = [
  /** Written by a release before RAGAS checks ran on LangWatch; stored reports still hold it. */
  "ragas_port_pending",
  "billing_would_change",
  "no_exact_engine",
  "no_move_defined",
  /** The install cannot run the LangWatch PII model: no Enterprise licence or no model set up. */
  "pii_model_unavailable",
  /** Whether the project may run the PII model could not be read; the next pass asks again. */
  "pii_access_unreadable",
  /** A retired check with no settings of its own: the pass that reads its monitors moves it. */
  "settings_on_monitor",
  /** Its monitors set different questions or models, so no one judge is what they all run. */
  "monitor_settings_differ",
  /** The service it sent its texts to was never set up, so it judged nothing (ADR-288). */
  "never_judged",
  /** A retired check whose project has no model a judge can be saved on; it moves once it has. */
  "judge_model_unavailable",
] as const;
export const evaluatorEngineMoveLeftReasonSchema = z.enum(EVALUATOR_ENGINE_MOVE_LEFT_REASONS);
export type EvaluatorEngineMoveLeftReason = z.infer<typeof evaluatorEngineMoveLeftReasonSchema>;

/** Left reasons a later run may clear (a licence, a model, a setting): the tenant stays open. */
export const EVALUATOR_ENGINE_MOVE_WAITING_REASONS: ReadonlySet<EvaluatorEngineMoveLeftReason> =
  new Set([
    "pii_model_unavailable",
    "settings_on_monitor",
    "monitor_settings_differ",
    "judge_model_unavailable",
  ]);

/** Left reasons from a failed read: the tenant is held pending and the move retries on its own. */
export const EVALUATOR_ENGINE_MOVE_UNREADABLE_REASONS: ReadonlySet<EvaluatorEngineMoveLeftReason> =
  new Set(["pii_access_unreadable"]);

export const EVALUATOR_ENGINE_MOVE_OUTCOMES = ["moved", "already_moved", "left"] as const;
export type EvaluatorEngineMoveOutcome = (typeof EVALUATOR_ENGINE_MOVE_OUTCOMES)[number];

const evaluatorEngineMoveItemSchemaDefinition = z
  .object({
    projectId: z.string(),
    evaluatorId: z.string(),
    outcome: z.enum(EVALUATOR_ENGINE_MOVE_OUTCOMES),
    reason: evaluatorEngineMoveLeftReasonSchema.nullable(),
    before: z
      .object({
        evaluatorType: z.string(),
        engineKind: evaluatorEngineKindSchema.nullable(),
        version: z.number().int().positive().nullable(),
      })
      .strict(),
    /** Version null on a dry run, which writes none. */
    after: z
      .object({
        evaluatorType: z.string(),
        engineKind: evaluatorEngineKindSchema,
        version: z.number().int().positive().nullable(),
      })
      .strict()
      .nullable(),
    labelsMoved: z.array(z.string()),
    labelsLeft: z.array(z.object({ label: z.string(), version: z.number().int() }).strict()),
  })
  .strict();
export interface EvaluatorEngineMoveItemSchema extends Named<
  typeof evaluatorEngineMoveItemSchemaDefinition
> {}
export const evaluatorEngineMoveItemSchema: EvaluatorEngineMoveItemSchema =
  evaluatorEngineMoveItemSchemaDefinition;
export type EvaluatorEngineMoveItem = z.infer<typeof evaluatorEngineMoveItemSchema>;

const evaluatorEngineMoveReportSchemaDefinition = z
  .object({ items: z.array(evaluatorEngineMoveItemSchema) })
  .strict();
export interface EvaluatorEngineMoveReportSchema extends Named<
  typeof evaluatorEngineMoveReportSchemaDefinition
> {}
export const evaluatorEngineMoveReportSchema: EvaluatorEngineMoveReportSchema =
  evaluatorEngineMoveReportSchemaDefinition;
export type EvaluatorEngineMoveReport = z.infer<typeof evaluatorEngineMoveReportSchema>;

export type EvaluatorEngineMoveInput = Readonly<{
  projectId: string;
  /** Only these evaluators; absent, every candidate in the project. */
  evaluatorIds?: readonly string[];
  /** Only evaluators of a retired id (ADR-286). */
  onlyRetired?: boolean;
  /** By evaluator id, the parameters of its monitors, which a check with no settings runs with. */
  monitorParameters?: Readonly<Record<string, readonly unknown[]>>;
  dryRun: boolean;
}>;
