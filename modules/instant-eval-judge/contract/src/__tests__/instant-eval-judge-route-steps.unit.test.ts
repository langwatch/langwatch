/**
 * A route entry written as steps: what the table accepts, what it reads the entry as, and that an
 * entry with a primary and an escalation still parses as before.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */
import { describe, expect, it } from "vitest";

import {
  instantEvalJudgeEntryBackends,
  instantEvalJudgeRouteTableSchema,
  instantEvalJudgeStepsOf,
} from "../instant-eval-judge-route.ts";

const STEPS = [
  { backend: "one-a", threshold: 0.3 },
  { backend: "two-b", threshold: 0.58, expectedShare: 0.2 },
  { backend: "three-c", expectedShare: 0.05 },
];

function tableWith(entry: Record<string, unknown>, backends: Record<string, unknown> = {}) {
  const slots = (slot: unknown) => ({ all: slot, arithmetic: slot });
  const regex = { search: "regex", llm_judge: "regex", scenario_judge: "regex" };
  return {
    version: 1,
    defaultMode: { search: "instant", llm_judge: "instant", scenario_judge: "instant" },
    buckets: [{ name: "all", maxTokens: null }],
    arithmetic: { maxTokens: 0, source: regex },
    backends: {
      "one-a": { kind: "systemone", model: "azure/model-one", timeoutMs: 1_000, retries: 1 },
      "two-b": { kind: "decisions", model: "azure/model-two", timeoutMs: 1_500, retries: 1 },
      "three-c": { kind: "openai_responses", model: "model-three", yesNoAsSearch: true },
      "four-d": { kind: "anthropic_messages", model: "model-four" },
      ...backends,
    },
    routes: {
      search: slots({ instant: entry }),
      llm_judge: slots({ instant: { primary: "one-a" } }),
      scenario_judge: slots({ instant: { primary: "one-a" } }),
    },
  };
}

const entryOf = (entry: Record<string, unknown>) =>
  instantEvalJudgeRouteTableSchema.parse(tableWith(entry)).routes.search.all!.instant!;

const problemsOf = (entry: Record<string, unknown>, backends?: Record<string, unknown>) => {
  const parsed = instantEvalJudgeRouteTableSchema.safeParse(tableWith(entry, backends));
  return parsed.success ? "" : parsed.error.issues.map(({ message }) => message).join("\n");
};

describe("a route entry of steps", () => {
  /** @scenario "A route entry may list its models as steps, and older tables still parse" */
  it("reads its first two steps as the primary and the escalation", () => {
    const entry = entryOf({ steps: STEPS });

    expect(entry).toEqual({ primary: "one-a", escalateTo: "two-b", threshold: 0.3, steps: STEPS });
    expect(instantEvalJudgeStepsOf(entry)).toEqual(STEPS);
    expect(instantEvalJudgeEntryBackends(entry)).toEqual(["one-a", "two-b", "three-c"]);
  });

  /** @scenario "A route entry may list its models as steps, and older tables still parse" */
  it("reads an entry with a primary and an escalation as it did, as two steps", () => {
    const older = { primary: "one-a", escalateTo: "two-b", threshold: 0.6 };

    expect(entryOf(older)).toEqual(older);
    expect(instantEvalJudgeStepsOf(entryOf(older))).toEqual([
      { backend: "one-a", threshold: 0.6 },
      { backend: "two-b" },
    ]);
    expect(instantEvalJudgeStepsOf(entryOf({ primary: "one-a" }))).toEqual([{ backend: "one-a" }]);
  });

  /** @scenario "A route entry may list its models as steps, and older tables still parse" */
  it("reads a parsed table again to the same table", () => {
    const table = instantEvalJudgeRouteTableSchema.parse(tableWith({ steps: STEPS }));
    expect(instantEvalJudgeRouteTableSchema.parse(table)).toEqual(table);
  });

  /** @scenario "A list of steps that cannot be asked as written is refused" */
  it.each([
    ["one step", { steps: [{ backend: "one-a" }] }],
    [
      "four steps",
      {
        steps: [
          ...STEPS.slice(0, 2),
          { backend: "three-c", threshold: 0.5 },
          { backend: "four-d" },
        ],
      },
    ],
    ["a middle step with no threshold", { steps: [STEPS[0], { backend: "two-b" }, STEPS[2]] }],
    ["a last step with a threshold", { steps: [STEPS[0], STEPS[1]] }],
    ["a backend named twice", { steps: [STEPS[0], STEPS[1], { backend: "one-a" }] }],
    ["an unknown backend", { steps: [STEPS[0], { backend: "nowhere" }] }],
    ["another primary", { primary: "four-d", steps: STEPS }],
    ["a pair", { pairWith: "two-b", steps: STEPS }],
    ["no primary and no steps", {}],
  ])("refuses %s", (_name, entry) => {
    expect(problemsOf(entry)).not.toBe("");
  });

  /** @scenario "A list of steps that cannot be asked as written is refused" */
  it("refuses a step whose fallback is another step", () => {
    const model = { kind: "decisions", model: "azure/model-two", fallbacks: ["three-c"] };
    expect(problemsOf({ steps: STEPS }, { "two-b": model })).toContain(
      "falls back to another step",
    );
  });

  /** @scenario "A list of steps that cannot be asked as written is refused" */
  it("refuses a System One backend with no model, and options its kind does not take", () => {
    expect(problemsOf({ steps: STEPS }, { "one-a": { kind: "systemone" } })).not.toBe("");
    expect(problemsOf({ steps: STEPS }, { jev: { kind: "jev", retries: 1 } })).toContain("retries");
    const search = { kind: "decisions", model: "azure/model-two", yesNoAsSearch: true };
    expect(problemsOf({ steps: STEPS }, { "two-b": search })).toContain("yesNoAsSearch");
  });
});
