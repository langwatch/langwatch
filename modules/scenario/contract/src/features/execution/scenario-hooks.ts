/**
 * What a run records of its hooks (ADR-180) and of what hooks and call blocks changed (ADR-237).
 * @see dev/docs/adr/180-scenario-run-hooks.md
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */

import type { Named } from "@langwatch/module";
import { z } from "zod";

/** A hook's default budget, when the scenario sets none. */
export const DEFAULT_HOOK_TIMEOUT_MS = 60_000;

/**
 * How one hook ended. `skipped` is on purpose (the run kept its data); `not_run` is an accident,
 * such as the agent being offline when teardown was due.
 */
export const SCENARIO_HOOK_STATUSES = ["ok", "failed", "timed_out", "skipped", "not_run"] as const;
export type ScenarioHookStatus = (typeof SCENARIO_HOOK_STATUSES)[number];

const hookObjectSchema = z.record(z.string(), z.unknown());

/** Plain sentences, one per change; their limits are checked before anything is recorded. */
const hookChangesSchema = z.array(z.string());

const scenarioHookResultSchemaDefinition = z.object({
  status: z.enum(SCENARIO_HOOK_STATUSES),
  durationMs: z.number().nonnegative(),
  /** The trace the hook call ran under, when one was active. */
  traceId: z.string().optional(),
  /** Setup's state, or the state teardown was given. */
  state: hookObjectSchema.optional(),
  /** What teardown returned. */
  returned: hookObjectSchema.optional(),
  /** What the hook said it changed; absent when it reported no changes. */
  changes: hookChangesSchema.optional(),
  /** The state or the returned object was over the cap, so the record keeps no copy of it. */
  stateTooLarge: z.boolean().optional(),
  returnedTooLarge: z.boolean().optional(),
  /** The changes broke a limit, so the record keeps none of them. */
  changesTooLarge: z.boolean().optional(),
  error: z.string().optional(),
  /** The connector was refused before any block ran, so this hook had no test data to touch. */
  refused: z.boolean().optional(),
});
export interface ScenarioHookResultSchema extends Named<
  typeof scenarioHookResultSchemaDefinition
> {}
export const scenarioHookResultSchema: ScenarioHookResultSchema =
  scenarioHookResultSchemaDefinition;
export type ScenarioHookResult = z.infer<typeof scenarioHookResultSchema>;

/** What a Scenario Connector call block said it changed on one turn, zero-based. */
const scenarioCallChangesSchemaDefinition = z.object({
  turn: z.number().int().nonnegative(),
  changes: hookChangesSchema,
  /** The turn's changes broke a limit, so the record keeps none of them and `changes` is empty. */
  changesTooLarge: z.boolean().optional(),
});
export interface ScenarioCallChangesSchema extends Named<
  typeof scenarioCallChangesSchemaDefinition
> {}
export const scenarioCallChangesSchema: ScenarioCallChangesSchema =
  scenarioCallChangesSchemaDefinition;
export type ScenarioCallChanges = z.infer<typeof scenarioCallChangesSchema>;

/** The hooks a run called; a hook the agent did not declare is absent. */
const scenarioRunHooksSchemaDefinition = z.object({
  setup: scenarioHookResultSchema.optional(),
  teardown: scenarioHookResultSchema.optional(),
  /** The turns whose call block reported changes, in turn order. */
  calls: z.array(scenarioCallChangesSchema).optional(),
  /** The calls' changes were over the cap, so the turns past it were dropped. */
  callsTooLarge: z.boolean().optional(),
  /** A red team run: its attacker may roll a turn back, so no call maps to a reply by position. */
  turnsRollBack: z.boolean().optional(),
});
export interface ScenarioRunHooksSchema extends Named<typeof scenarioRunHooksSchemaDefinition> {}
export const scenarioRunHooksSchema: ScenarioRunHooksSchema = scenarioRunHooksSchemaDefinition;
export type ScenarioRunHooks = z.infer<typeof scenarioRunHooksSchema>;

/**
 * A run whose setup did not answer (failed, timed out, or its agent was offline) is not scored:
 * it has no verdict and no pass rate counts it. Teardown never changes the score.
 */
export function isRunNotScored(hooks: ScenarioRunHooks | null | undefined): boolean {
  const setup = hooks?.setup;
  return setup !== undefined && setup.status !== "ok";
}
