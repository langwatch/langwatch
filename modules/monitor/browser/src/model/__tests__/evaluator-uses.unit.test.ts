/**
 * Where an evaluator runs, as its page reads the project's online evaluations and guardrails.
 * @see modules/monitor/specs/evaluator-editor.feature
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { deriveMonitorMatchPlan } from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import {
  agentJudgeWordsOf,
  evaluatorUsesOf,
  sharedQueriesOf,
  startsPiiIn,
} from "../evaluator-uses.ts";
import type { SavedMonitor } from "../online-evaluation-edit.ts";

function planOf(...selections: { text: string; alias: string | null }[]) {
  return deriveMonitorMatchPlan({
    level: "trace",
    conditions: [],
    selections: [{ text: "TraceId", alias: null }, ...selections].map((selection) => ({
      ...selection,
      appFunction: null,
    })),
    endRule: null,
    endConditions: [],
  });
}

function monitorOf(overrides: Partial<SavedMonitor>): SavedMonitor {
  return {
    id: "monitor_1",
    name: "Polite answers",
    checkType: "langevals/llm_boolean",
    query: "SELECT TraceId, CapturedOutput AS output FROM traces",
    level: "trace",
    executionMode: "ON_MESSAGE",
    evaluatorId: "evaluator_1",
    evaluator: {
      id: "evaluator_1",
      type: "evaluator",
      config: {
        evaluatorType: "langevals/llm_boolean",
        settings: { model: "openai/gpt-5", prompt: "Is {{output}} polite?" },
      },
    },
    preconditions: [],
    mappings: null,
    matchPlan: planOf({ text: "CapturedOutput AS output", alias: "output" }),
    sample: 1,
    dailyCapUsd: null,
    evaluatorLabel: null,
    ...overrides,
  } as SavedMonitor;
}

const offered = (...monitors: SavedMonitor[]) =>
  sharedQueriesOf({ monitors, evaluatorId: "evaluator_1" }).map(({ monitor }) => monitor.id);

describe("given online evaluations and guardrails that run the evaluator", () => {
  /** @scenario "Only a query that gives the judge its variables is offered" */
  it("offers the query of an online evaluation that selects variables", () => {
    expect(offered(monitorOf({}))).toEqual(["monitor_1"]);
  });

  /** @scenario "Only a query that gives the judge its variables is offered" */
  it("offers no guardrail, none without a query or a variable, and none of another evaluator", () => {
    expect(
      offered(
        monitorOf({ executionMode: "AS_GUARDRAIL" }),
        monitorOf({ query: null, matchPlan: null }),
        monitorOf({ query: "SELECT TraceId FROM traces", matchPlan: planOf() }),
        monitorOf({ evaluatorId: "evaluator_2" }),
      ),
    ).toEqual([]);
  });
});

describe("given a shared judge that becomes an agent judge", () => {
  const wordsFor = (overrides: Partial<SavedMonitor>) =>
    evaluatorUsesOf({
      monitors: [monitorOf(overrides)],
      evaluatorId: "evaluator_1",
      labels: [],
      latest: 1,
    }).map(agentJudgeWordsOf);

  /** @scenario "Saving a shared judge as an agent judge says what it does to those that run it" */
  it("warns of a guardrail and of every match without a cap, and of nothing else", () => {
    expect(wordsFor({ executionMode: "AS_GUARDRAIL" })).toEqual([
      "An agent judge cannot check live requests, so this guardrail stops working",
    ]);
    expect(wordsFor({})).toEqual([expect.stringContaining("up to 8 model calls a match")]);
    expect(wordsFor({ sample: 0.1 })).toEqual([undefined]);
    expect(wordsFor({ dailyCapUsd: 5 })).toEqual([undefined]);
  });
});

describe("given a judge that detects PII, about to be saved", () => {
  const LLM_JUDGE = {
    evaluatorType: "langevals/llm_boolean",
    settings: { model: "openai/gpt-5", prompt: "Is {{output}} polite?" },
  };
  const PII = { evaluatorType: "presidio/pii_detection", settings: {} };
  const versionOf = (version: number, config: unknown) => ({
    id: `version_${version}`,
    version,
    type: "evaluator",
    config,
  });
  const starting = (overrides: Partial<Parameters<typeof startsPiiIn>[0]>) =>
    startsPiiIn({
      monitors: [monitorOf({ enabled: true })],
      evaluatorId: "evaluator_1",
      isPii: true,
      wasPii: false,
      movedLabels: [],
      versions: [versionOf(1, LLM_JUDGE)],
      labels: [],
      ...overrides,
    });
  const labelled = {
    monitors: [monitorOf({ enabled: true, evaluatorLabel: "production" })],
    labels: [{ label: "production", version: 1 }],
  };

  /** @scenario "The evaluator page asks the price before a version starts PII detection" */
  it.each([
    { what: "one that follows the latest version", change: {} },
    {
      what: "one whose label moves to it, also when the latest detected PII already",
      change: {
        ...labelled,
        movedLabels: ["production"],
        versions: [versionOf(2, PII), versionOf(1, LLM_JUDGE)],
        wasPii: true,
      },
    },
    { what: "one whose label points at no version", change: { ...labelled, labels: [] } },
    { what: "one whose versions could not be read", change: { versions: [] } },
  ])("starts in $what", ({ change }) => {
    expect(starting(change)).toEqual(["monitor_1"]);
  });

  /** @scenario "The evaluator page asks no price where no evaluation starts PII detection" */
  it.each([
    { what: "one that is off", change: { monitors: [monitorOf({ enabled: false })] } },
    {
      what: "one of another evaluator",
      change: { monitors: [monitorOf({ enabled: true, evaluatorId: "evaluator_2" })] },
    },
    { what: "one whose label stays", change: labelled },
    { what: "one that runs PII detection today", change: { versions: [versionOf(1, PII)] } },
    { what: "any for another judge", change: { isPii: false } },
  ])("does not start in $what", ({ change }) => {
    expect(starting(change)).toEqual([]);
  });
});
