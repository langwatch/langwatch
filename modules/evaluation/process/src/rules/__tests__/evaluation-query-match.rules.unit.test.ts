/**
 * @vitest-environment node
 * What a stored trace-level match plan asks of the arriving trace. ADR-239.
 */
import { MONITOR_MATCH_PLAN_VERSION, type MonitorMatchPlan } from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import { arrivingTracePlan, QUERY_MATCH_SKIP } from "../evaluation-query-match.rules.ts";

type PlanCondition = MonitorMatchPlan["conditions"][number];
type PlanVariable = MonitorMatchPlan["variables"][number];

const condition = (filter: string | null, reads: PlanCondition["reads"] = []): PlanCondition => ({
  kind: "attribute",
  text: "",
  reads,
  runsOn: "arriving_trace",
  dependsOn: null,
  filter,
});

function plan(overrides: Partial<MonitorMatchPlan> = {}): MonitorMatchPlan {
  return {
    version: MONITOR_MATCH_PLAN_VERSION,
    mode: "streaming",
    conditions: [],
    end: null,
    reads: [],
    dependsOn: [],
    variables: [],
    ...overrides,
  };
}

const variable = (name: string, source: PlanVariable["source"]): PlanVariable => ({
  name,
  appFunction: null,
  text: "",
  source,
});

describe("arrivingTracePlan", () => {
  it("ANDs every condition's filter, each in its own group, and drops empty ones", () => {
    const result = arrivingTracePlan(
      plan({
        conditions: [condition('traceName:"a"'), condition(""), condition("cost:>1")],
      }),
    );

    expect(result).toMatchObject({ kind: "streaming", filter: '(traceName:"a") AND (cost:>1)' });
  });

  it("matches every trace when no condition says anything", () => {
    expect(arrivingTracePlan(plan())).toMatchObject({ kind: "streaming", filter: "" });
  });

  it("reads spans and results only when the plan reads them", () => {
    expect(arrivingTracePlan(plan({ reads: ["trace", "spans"] }))).toMatchObject({
      readsSpans: true,
      readsEvaluations: false,
    });
    expect(arrivingTracePlan(plan({ reads: ["evaluations"] }))).toMatchObject({
      readsSpans: false,
      readsEvaluations: true,
    });
  });

  it("maps each variable to the evaluator's mapping source", () => {
    const result = arrivingTracePlan(
      plan({
        variables: [
          variable("question", "trace_input"),
          variable("answer", "trace_output"),
          variable("id", "trace_id"),
          variable("thread", "conversation_id"),
          variable("transcript", "trace_digest"),
        ],
      }),
    );

    expect(result).toMatchObject({
      mappings: {
        mapping: {
          question: { source: "input" },
          answer: { source: "output" },
          id: { source: "trace_id" },
          thread: { source: "thread_id" },
          transcript: { source: "formatted_trace" },
        },
        expansions: [],
      },
    });
  });

  it("keeps the monitor's own mappings when there is no variable", () => {
    expect(arrivingTracePlan(plan())).toMatchObject({ mappings: null });
  });

  it("skips a micro-batch plan", () => {
    expect(arrivingTracePlan(plan({ mode: "microbatch" }))).toEqual({
      kind: "skip",
      reason: QUERY_MATCH_SKIP.microbatch,
    });
  });

  it.each<[string, Partial<MonitorMatchPlan>]>([
    ["a version 1 plan", { version: 1 }],
    ["a condition without a filter", { conditions: [condition(null)] }],
    ["a variable without a source", { variables: [variable("messages", null)] }],
    ["a conversation-end plan", { mode: "conversation_end" }],
  ])("skips %s until the monitor is saved again", (_name, overrides) => {
    expect(arrivingTracePlan(plan(overrides))).toEqual({
      kind: "skip",
      reason: QUERY_MATCH_SKIP.stale,
    });
  });
});
