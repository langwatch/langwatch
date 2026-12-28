import type { Named } from "@langwatch/module";
import { z } from "zod";

/** Process configuration for the confirmed-persist daily ceiling. */
export interface AutomationPersistCapConfig {
  free: number;
  paid: number;
  enterprise: number;
}

/** Provider-neutral plan data needed to select a persist ceiling. */
export interface AutomationPlan {
  type: string;
  free: boolean;
  maxTriggerPersistDispatchesPerDay?: number;
  /** Plan tier's daily ceiling; overrides the free/paid/enterprise fallback. */
  automationDailyDispatchCeiling?: number;
}

/** Complete plan capability supplied by billing composition. */
export interface AutomationPlanProvider {
  getActivePlan(input: { organizationId: string }): Promise<AutomationPlan>;
}

export interface AutomationPersistCapDecision {
  allowed: boolean;
  /** Confirmed dispatches counted for this trigger today, cap included. */
  count: number;
  cap: number;
  /** Confirmed matches dropped today. Zero until the cap is passed. */
  skipped: number;
}

const automationPersistCapCountSchemaDefinition = z.object({
  count: z.number(),
  skipped: z.number(),
});
export interface AutomationPersistCapCountSchema extends Named<
  typeof automationPersistCapCountSchemaDefinition
> {}
export const automationPersistCapCountSchema: AutomationPersistCapCountSchema =
  automationPersistCapCountSchemaDefinition;
export type AutomationPersistCapCount = z.infer<typeof automationPersistCapCountSchema>;

/**
 * Matches a per-row notify action lists a day per trigger (actions.md 2.4). Past it a digest says
 * only how many more matched, with a link, and no sent row is written for them.
 */
export const TRIGGER_NOTIFY_DAILY_CEILING = 2_000;
