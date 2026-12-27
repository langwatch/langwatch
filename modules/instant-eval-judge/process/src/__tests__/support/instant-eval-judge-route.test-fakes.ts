import {
  instantEvalJudgeRouteTableSchema,
  type InstantEvalBooleanQuestion,
  type InstantEvalCategoryQuestion,
  type InstantEvalScoreQuestion,
  type InstantEvalJudgeRouteTable,
} from "@langwatch/instant-eval-judge-contract";

/**
 * A made-up route table shaped like a real one: invented backend names, bounds, thresholds and
 * picks, so a suite never carries a deployment's table.
 */
export function syntheticRouteTable(
  overrides: {
    backends?: Record<string, unknown>;
    inputViews?: unknown;
    kinds?: unknown;
    /** One slot for every search or llm_judge call, in place of the table's own. */
    search?: unknown;
    llmJudge?: unknown;
  } = {},
): InstantEvalJudgeRouteTable {
  const everySlot = (slot: unknown) => ({
    short: slot,
    medium: slot,
    long: slot,
    arithmetic: slot,
  });
  const escalating = {
    instant: { primary: "decision-a", pairWith: "decision-b" },
    balanced: { primary: "decision-a", escalateTo: "llm-b", threshold: 0.6 },
    accurate: { primary: "llm-b" },
  };
  return instantEvalJudgeRouteTableSchema.parse({
    version: 1,
    defaultMode: { search: "balanced", llm_judge: "balanced", scenario_judge: "instant" },
    buckets: [
      { name: "short", maxTokens: 1500 },
      { name: "medium", maxTokens: 6000 },
      { name: "long", maxTokens: null },
    ],
    arithmetic: {
      maxTokens: 6000,
      source: { search: "request_then_regex", llm_judge: "regex", scenario_judge: "request" },
    },
    inputViews: { default: "full", byCategory: { sentiment: "text", tool_args: "full" } },
    backends: {
      "decision-a": { kind: "decisions", model: "decision-model-a", fallbacks: ["decision-b"] },
      "decision-b": { kind: "jev" },
      "llm-a": { kind: "anthropic_messages", model: "llm-model-a" },
      "llm-b": { kind: "openai_responses", model: "llm-model-b" },
      ...overrides.backends,
    },
    routes: {
      search: overrides.search
        ? everySlot(overrides.search)
        : {
            short: escalating,
            medium: { instant: { primary: "decision-a", pairWith: "decision-b" } },
            long: { instant: { primary: "decision-a" }, balanced: { primary: "llm-a" } },
            arithmetic: { instant: { primary: "decision-a" }, balanced: { primary: "llm-b" } },
          },
      llm_judge: overrides.llmJudge
        ? everySlot(overrides.llmJudge)
        : {
            short: escalating,
            medium: escalating,
            long: {
              instant: { primary: "decision-a" },
              balanced: { primary: "decision-a", escalateTo: "llm-a", threshold: 0.6 },
            },
            arithmetic: { instant: { primary: "decision-a" }, balanced: { primary: "llm-a" } },
          },
      scenario_judge: {
        short: { instant: { primary: "decision-b" } },
        medium: { instant: { primary: "decision-a" } },
        long: { instant: { primary: "decision-b" } },
        arithmetic: { instant: { primary: "decision-b" } },
      },
    },
    ...(overrides.inputViews ? { inputViews: overrides.inputViews } : {}),
    ...(overrides.kinds ? { kinds: overrides.kinds } : {}),
  });
}

/**
 * Made-up score and category routes: a score escalates past a made-up sureness, a category pairs
 * on short llm_judge calls and escalates elsewhere, and every other slot takes the default.
 */
export const SYNTHETIC_KINDS = {
  score: {
    sureness: "spread",
    default: {
      instant: { primary: "decision-a" },
      balanced: { primary: "decision-a", escalateTo: "llm-a", threshold: 0.5 },
      accurate: { primary: "llm-a" },
    },
    routes: {
      search: { long: { instant: { primary: "decision-b" }, balanced: { primary: "llm-b" } } },
    },
  },
  category: {
    sureness: "margin",
    default: {
      instant: { primary: "decision-a" },
      balanced: { primary: "decision-a", escalateTo: "llm-b", threshold: 0.4 },
    },
    routes: {
      llm_judge: { short: { instant: { primary: "decision-a", pairWith: "decision-b" } } },
    },
  },
} as const;

export function rating(
  id: string,
  instructions: string,
  range = { min: 1, max: 5 },
): InstantEvalScoreQuestion {
  return { id, kind: "score", instructions, range };
}

export function choiceOf(
  id: string,
  instructions: string,
  names: readonly string[],
): InstantEvalCategoryQuestion {
  return {
    id,
    kind: "category",
    instructions,
    options: names.map((name) => ({ name, description: `the ${name} case` })),
  };
}

export function yesNo(id: string, instructions: string): InstantEvalBooleanQuestion {
  return { id, kind: "boolean", instructions };
}

/**
 * A made-up gated table: on every job the balanced entry asks a gate first, then the Decisions
 * model alone for an easy case or the LLM alone for the rest; instant is the LLM alone. The
 * threshold, names and timeouts are invented. `scenarioPrimary` names what scenario judging asks.
 */
export function gatedRouteTable(
  overrides: {
    backends?: Record<string, unknown>;
    scenarioPrimary?: string;
    inputViews?: unknown;
  } = {},
): InstantEvalJudgeRouteTable {
  const gated = {
    instant: { primary: "llm-b" },
    balanced: {
      primary: "decision-a",
      escalateTo: "llm-b",
      gate: { backend: "gate-a", question: "difficulty_v1", easyBelow: 1.5 },
    },
  };
  const slots = (slot: unknown) => ({ all: slot, arithmetic: slot });
  return instantEvalJudgeRouteTableSchema.parse({
    version: 1,
    defaultMode: { search: "balanced", llm_judge: "balanced", scenario_judge: "instant" },
    buckets: [{ name: "all", maxTokens: null }],
    arithmetic: {
      maxTokens: 0,
      source: { search: "request", llm_judge: "request", scenario_judge: "request" },
    },
    backends: {
      "gate-a": { kind: "jev", timeoutMs: 40 },
      "decision-a": { kind: "decisions", model: "decision-model-a" },
      "llm-a": { kind: "anthropic_messages", model: "llm-model-a" },
      "llm-b": { kind: "openai_responses", model: "llm-model-b", reasoningEffort: "high" },
      ...overrides.backends,
    },
    routes: {
      search: slots(gated),
      llm_judge: slots(gated),
      scenario_judge: slots({ instant: { primary: overrides.scenarioPrimary ?? "llm-b" } }),
    },
    ...(overrides.inputViews ? { inputViews: overrides.inputViews } : {}),
  });
}
