/**
 * What stops a configured route table from booting: a backend it can reach with no price, no
 * key on this install, or no model. Checked once at boot, so a deploy mistake fails fast
 * instead of billing a leg at zero or skipping every escalation.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  INSTANT_EVAL_JUDGE_MODES,
  instantEvalJudgeEnabledFallbacksOf,
  instantEvalJudgeEntryBackends,
  instantEvalJudgeRouteSlotsOf,
  isInstantEvalGeminiDecisionsModel,
  isInstantEvalJudgeEntryEnabled,
  type InstantEvalJudgeBackendKind,
  type InstantEvalJudgeRouteEntry,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteTable,
} from "@langwatch/instant-eval-judge-contract";

import { instantEvalJudgeScenarioDecisionBackendsOf } from "./instant-eval-judge-route.rules.ts";

export function instantEvalJudgeRouteBootIssues({
  table,
  pricing,
  isHeld,
  isGatewayOn,
}: {
  table: InstantEvalJudgeRouteTable;
  pricing: InstantEvalJudgeRoutePricing;
  /** Whether this install holds a channel and key for a kind; absent, keys are not checked. */
  isHeld?: (kind: InstantEvalJudgeBackendKind) => boolean;
  /** Whether the gateway is on; off refuses a Gemini decisions backend, which has no direct key. */
  isGatewayOn?: boolean;
}): string[] {
  const issues: string[] = [];
  // The turn decision's backend is called outside every slot, so it is checked beside them.
  for (const name of new Set([
    ...reachableBackendsOf(table),
    ...instantEvalJudgeScenarioDecisionBackendsOf(table),
  ])) {
    const backend = table.backends[name];
    if (!backend) continue;
    if (!pricing.backends[name]) issues.push(`backend ${name}: no price in the route pricing`);
    if (isHeld && !isHeld(backend.kind)) {
      issues.push(`backend ${name}: no ${backend.kind} key or channel on this install`);
    }
    if (
      isGatewayOn === false &&
      backend.kind === "decisions" &&
      isInstantEvalGeminiDecisionsModel(backend.model)
    ) {
      issues.push(
        `backend ${name}: a Gemini decisions model needs the gateway; set INSTANT_EVAL_GATEWAY_BASE_URL and INSTANT_EVAL_GATEWAY_API_KEY`,
      );
    }
  }
  return issues;
}

/** Each enabled backend a usable entry of the jobs (all, unless named) may call, with fallbacks. */
function reachableBackendsOf(table: InstantEvalJudgeRouteTable): Set<string> {
  const reachable = new Set<string>();
  // Score and category slots too: an LLM only a score route names must be billable as well.
  const entries = instantEvalJudgeRouteSlotsOf(table).flatMap((slot) =>
    INSTANT_EVAL_JUDGE_MODES.flatMap((mode) => slot[mode] ?? []),
  );
  for (const entry of entries) {
    for (const name of usableEntryBackendsOf({ table, entry })) reachable.add(name);
  }
  return reachable;
}

/** An entry's backends and their enabled fallbacks; none when the entry has one switched off. */
function usableEntryBackendsOf({
  table,
  entry,
}: {
  table: InstantEvalJudgeRouteTable;
  entry: InstantEvalJudgeRouteEntry;
}): string[] {
  if (!isInstantEvalJudgeEntryEnabled({ entry, table })) return [];
  const backends = instantEvalJudgeEntryBackends(entry);
  const fallbacks = backends.flatMap((backend) =>
    instantEvalJudgeEnabledFallbacksOf({ backend, table }),
  );
  return [...backends, ...fallbacks];
}
