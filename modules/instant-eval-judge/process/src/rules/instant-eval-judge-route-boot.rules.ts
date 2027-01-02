/**
 * What a configured route table names that this install cannot bill or call: a reachable backend
 * with no price, or no key or channel for what it calls. Each is logged and switched off, never a
 * refused start, so a route config mistake costs that leg, not the app (ADR-190 decision 15).
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  INSTANT_EVAL_JUDGE_MODES,
  INSTANT_EVAL_PRICING,
  instantEvalJudgeEnabledFallbacksOf,
  instantEvalJudgeEntryBackends,
  instantEvalJudgeRouteSlotsOf,
  isInstantEvalGeminiDecisionsModel,
  isInstantEvalJudgeEntryEnabled,
  type InstantEvalJudgeJob,
  type InstantEvalJudgeMode,
  type InstantEvalJudgeRouteEntry,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteTable,
  type InstantEvalPricing,
} from "@langwatch/instant-eval-judge-contract";

import { instantEvalJudgeScenarioDecisionBackendsOf } from "./instant-eval-judge-route.rules.ts";

type RouteBackend = InstantEvalJudgeRouteTable["backends"][string];

/** Why a backend is switched off at start; the code an alert keys on. */
export type InstantEvalJudgeRouteProblem =
  | "route_backend_unpriced"
  | "route_backend_not_held"
  | "route_needs_gateway";

export interface InstantEvalJudgeRouteIssue {
  readonly backend: string;
  readonly problem: InstantEvalJudgeRouteProblem;
  readonly message: string;
}

/** Each reachable backend that has no price or, when `isHeld` is given, nothing to call it with. */
export function instantEvalJudgeRouteIssuesOf({
  table,
  pricing,
  isHeld,
}: {
  table: InstantEvalJudgeRouteTable;
  pricing: InstantEvalJudgeRoutePricing;
  /** Whether this install holds what the backend calls; absent, keys are not checked. */
  isHeld?: (backend: RouteBackend) => boolean;
}): InstantEvalJudgeRouteIssue[] {
  const issues: InstantEvalJudgeRouteIssue[] = [];
  for (const name of routedBackendNamesOf(table)) {
    const backend = table.backends[name];
    if (!backend) continue;
    if (!pricing.backends[name]) {
      const message = `backend ${name}: no price in the route pricing`;
      issues.push({ backend: name, problem: "route_backend_unpriced", message });
    }
    if (isHeld && !isHeld(backend)) issues.push(notHeldIssueOf({ name, backend }));
  }
  return issues;
}

function notHeldIssueOf({
  name,
  backend,
}: {
  name: string;
  backend: RouteBackend;
}): InstantEvalJudgeRouteIssue {
  const isGemini = backend.kind === "decisions" && isInstantEvalGeminiDecisionsModel(backend.model);
  if (isGemini || backend.kind === "systemone") {
    const what = isGemini ? "a Gemini decisions model" : "a systemone backend";
    return {
      backend: name,
      problem: "route_needs_gateway",
      message: `backend ${name}: ${what} needs the gateway; set INSTANT_EVAL_GATEWAY_BASE_URL and INSTANT_EVAL_GATEWAY_API_KEY`,
    };
  }
  return {
    backend: name,
    problem: "route_backend_not_held",
    message: `backend ${name}: no ${backend.kind} key or channel on this install`,
  };
}

/** The table with these backends switched off, so no route, fallback or send reaches them. */
export function instantEvalJudgeRouteTableWithout({
  table,
  backends,
}: {
  table: InstantEvalJudgeRouteTable;
  backends: readonly string[];
}): InstantEvalJudgeRouteTable {
  if (backends.length === 0) return table;
  const off = new Set(backends);
  return {
    ...table,
    backends: Object.fromEntries(
      Object.entries(table.backends).map(([name, backend]) => [
        name,
        off.has(name) ? { ...backend, enabled: false } : backend,
      ]),
    ),
  };
}

/** The table with every hosted classifier backend off: what a search bar sentence is routed on. */
export function instantEvalJudgeSmartSearchTableOf(
  table: InstantEvalJudgeRouteTable,
): InstantEvalJudgeRouteTable {
  const hosted = Object.entries(table.backends).filter(([, backend]) => backend.kind === "jev");
  return instantEvalJudgeRouteTableWithout({ table, backends: hosted.map(([name]) => name) });
}

/** Every backend a route can call; the turn decision's sit outside every slot. */
export function routedBackendNamesOf(table: InstantEvalJudgeRouteTable): Set<string> {
  return new Set([
    ...reachableBackendsOf(table),
    ...instantEvalJudgeScenarioDecisionBackendsOf(table),
  ]);
}

/** The jobs a judged query or an evaluation routes; a scenario judgement holds no query budget. */
const QUERY_HOLD_JOBS: readonly InstantEvalJudgeJob[] = ["search", "llm_judge"];

/**
 * An unrouted judged query's hold (ADR-190 decision 7): the classifier's rate where one answers
 * it. With none, the dearest base input rate a search or LLM-judge route can reach (a scenario
 * route's backends are left out), never below the classifier's. A routed one has its ceiling.
 */
export function instantEvalJudgeQueryHoldPricingOf({
  table,
  pricing,
  classifierPricing = INSTANT_EVAL_PRICING,
  hasHostedClassifier,
}: {
  table: InstantEvalJudgeRouteTable;
  pricing: InstantEvalJudgeRoutePricing;
  classifierPricing?: InstantEvalPricing;
  /** Whether the hosted classifier answers a query that sends no route. */
  hasHostedClassifier: boolean;
}): InstantEvalPricing {
  if (hasHostedClassifier) return classifierPricing;
  const rates = [...reachableBackendsOf(table, QUERY_HOLD_JOBS)].map(
    (name) => pricing.backends[name]?.usdPerMillionInputTokens ?? 0,
  );
  const usdPerMillionInputTokens = Math.max(classifierPricing.usdPerMillionInputTokens, ...rates);
  return { ...classifierPricing, usdPerMillionInputTokens };
}

/** Each enabled backend a usable entry of the jobs (all, unless named) may call, with fallbacks. */
function reachableBackendsOf(
  table: InstantEvalJudgeRouteTable,
  jobs?: readonly InstantEvalJudgeJob[],
): Set<string> {
  const reachable = new Set<string>();
  // Score and category slots too: an LLM only a score route names must be billable as well.
  const entries = instantEvalJudgeRouteSlotsOf(table, jobs).flatMap((slot) =>
    INSTANT_EVAL_JUDGE_MODES.flatMap((mode) => {
      const entry = slot[mode];
      return entry ? [{ mode, entry }] : [];
    }),
  );
  for (const { mode, entry } of entries) {
    for (const name of usableEntryBackendsOf({ table, entry, mode })) reachable.add(name);
  }
  return reachable;
}

/**
 * An entry's backends and their enabled fallbacks. A higher mode with one switched off is never
 * picked, so it reaches none; instant always answers, so its enabled backends and fallbacks stay.
 */
function usableEntryBackendsOf({
  table,
  entry,
  mode,
}: {
  table: InstantEvalJudgeRouteTable;
  entry: InstantEvalJudgeRouteEntry;
  mode: InstantEvalJudgeMode;
}): string[] {
  const isEnabled = isInstantEvalJudgeEntryEnabled({ entry, table });
  if (!isEnabled && mode !== "instant") return [];
  const backends = instantEvalJudgeEntryBackends(entry);
  const fallbacks = backends.flatMap((backend) =>
    instantEvalJudgeEnabledFallbacksOf({ backend, table }),
  );
  const called = isEnabled
    ? backends
    : backends.filter((name) => table.backends[name]?.enabled === true);
  return [...called, ...fallbacks];
}
