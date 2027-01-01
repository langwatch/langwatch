/**
 * @vitest-environment node
 * A judge that reads a variable its query does not select: an error naming it, no judge called.
 * @see modules/evaluation/specs/online-evaluation-missing-variables.feature
 */
import { LANGUAGE_DETECTION, PII_DETECTION_EVALUATOR } from "@langwatch/evaluator-contract";
import { describe, expect, it, vi } from "vitest";

import { matchedVariablesOf } from "../rules/evaluation-microbatch.rules.ts";
import { judgeVariablesCheckOf } from "../rules/evaluation-missing-variables.rules.ts";
import { buildMonitor } from "./support/evaluation-execution.fixtures.ts";
import {
  CHANNEL_WEB,
  LABELLED_REFUND,
  matchHarness,
  planOf,
  prepare,
  queryMonitor,
} from "./support/evaluation-query-match.fixtures.ts";
import { budgetHarness, dailyCapSpent } from "./support/online-evaluation-budget.fixtures.ts";

const QUESTION = { text: "CapturedInput AS question", alias: "question", appFunction: null };
const INPUT = { text: "CapturedInput AS input", alias: "input", appFunction: null };
const OUTPUT = { text: "CapturedOutput AS output", alias: "output", appFunction: null };

const llmJudge = (prompt: string) => ({
  type: "evaluator",
  config: { evaluatorType: "langevals/llm_boolean", settings: { model: "openai/gpt-5", prompt } },
});
const agentJudge = (prompt: string) => ({
  type: "evaluator",
  config: {
    evaluatorType: "langwatch/agent_judge",
    settings: { model: "openai/gpt-6-luna", prompt },
  },
});
const decisionJudge = (prompt: string) => ({
  type: "evaluator",
  config: {
    evaluatorType: "langevals/llm_boolean",
    settings: { model: "openai/decisions:gpt-6-luna", prompt },
  },
});
const languageCheck = (settings: Record<string, unknown> = {}) => ({
  type: "evaluator",
  config: { evaluatorType: LANGUAGE_DETECTION, settings },
});
const PII = { type: "evaluator", config: { evaluatorType: PII_DETECTION_EVALUATOR, settings: {} } };

/** A run the micro-batch matched, on a query selecting these variables. */
function matchedRun(input: {
  evaluator: Record<string, unknown>;
  selections?: (typeof QUESTION)[];
  variables?: Record<string, unknown> | null;
}) {
  const monitor = queryMonitor({
    plan: planOf([LABELLED_REFUND], input.selections ?? [QUESTION]),
    evaluator: input.evaluator,
  });
  const variables = input.variables === undefined ? { question: "refund?" } : input.variables;
  return {
    monitor,
    harness: matchHarness({ withMicrobatch: true }),
    overrides: { microbatch: { variables } },
  };
}

const erroredWith = (error: string) => [
  expect.objectContaining({
    type: "lw.evaluation.reported",
    data: expect.objectContaining({ status: "error", error }),
  }),
];
const OUTPUT_MISSING = erroredWith(
  "The prompt reads {{output}}, which the query does not select. Add it in What to evaluate.",
);

describe("a judge that reads a variable its query does not select", () => {
  /** @scenario "A prompt variable the query does not select is an error naming it" */
  it.each([
    ["LLM judge", llmJudge("Does {{output}} answer {{question}}?")],
    ["decision model", decisionJudge("Does {{output}} answer {{question}}?")],
    ["agent judge", agentJudge("Does {{output}} answer {{question}}?")],
  ])(
    "records the %s's run as an error, with no judge and no budget check",
    async (_name, evaluator) => {
      const { budgets } = budgetHarness({ answer: dailyCapSpent() });
      const check = vi.spyOn(budgets, "check");
      const { deps, events } = await prepare({
        ...matchedRun({ evaluator }),
        budgets,
      });

      expect(events).toEqual(OUTPUT_MISSING);
      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(check).not.toHaveBeenCalled();
    },
  );

  describe("when the evaluator is a language check the upgrade has not moved", () => {
    const DUTCH = { check_for: "output_matches_language", expected_language: "NL" };

    /** @scenario "The budget and the variables of an unmoved online evaluation are its judge's" */
    it("records an error naming a field its question reads", async () => {
      const { deps, events } = await prepare(matchedRun({ evaluator: languageCheck(DUTCH) }));

      expect(events).toEqual(OUTPUT_MISSING);
      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
    });

    it("runs on the output alone when its question names the language", async () => {
      const run = matchedRun({
        evaluator: languageCheck(DUTCH),
        selections: [OUTPUT],
        variables: { output: "Uw bestelling komt morgen aan." },
      });

      const { deps } = await prepare(run);

      expect(deps.evaluations.executeForTrace).toHaveBeenCalledOnce();
    });
  });

  /** @scenario "A moved check needs only the texts it needed before" */
  it.each([[[INPUT]], [[OUTPUT]]])(
    "runs a competitor check on a query that selects %j alone",
    async (selections) => {
      const evaluator = {
        type: "evaluator",
        config: { evaluatorType: "langevals/competitor_llm", settings: {} },
      };
      const variables = { [selections[0]!.alias]: "Is Globex better?" };
      const { deps } = await prepare(matchedRun({ evaluator, selections, variables }));

      expect(deps.evaluations.executeForTrace).toHaveBeenCalledOnce();
    },
  );

  /** @scenario "A trace judged on arrival checks the prompt's variables too" */
  it("records an error on a trace the plan matches as it arrives", async () => {
    const { deps, events } = await prepare({
      monitor: queryMonitor({
        plan: planOf([CHANNEL_WEB], [QUESTION]),
        evaluator: llmJudge("Is {{output}} polite?"),
      }),
      harness: matchHarness(),
    });

    expect(events).toEqual(OUTPUT_MISSING);
    expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
  });

  /** @scenario "A batch item checks the prompt's variables too" */
  it("records an error on a batch window's item", async () => {
    const { deps, events } = await prepare({
      monitor: buildMonitor({
        query: "SELECT TraceId, CapturedInput AS question FROM traces",
        matchPlan: planOf([], [QUESTION]),
        level: "batch",
        schedule: { cron: "0 0 * * *", timezone: "UTC" },
        evaluator: llmJudge("Is {{output}} polite?"),
      }),
      harness: matchHarness({ withMicrobatch: true }),
      overrides: {
        batch: {
          periodStartMs: Date.parse("2026-12-17T00:00:00.000Z"),
          periodEndMs: Date.parse("2026-12-18T00:00:00.000Z"),
        },
        microbatch: { variables: { question: "refund?" } },
      },
    });

    expect(events).toEqual(OUTPUT_MISSING);
    expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
  });

  describe("when the evaluator is PII detection", () => {
    /** @scenario "PII detection over neither input nor output is an error, not a pass" */
    it("records an error when the query selects neither input nor output", async () => {
      const { deps, events } = await prepare(matchedRun({ evaluator: PII }));

      expect(events).toEqual(
        erroredWith(
          "PII detection reads input or output, and the query selects neither. Add input or output in What to evaluate.",
        ),
      );
      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
    });

    /** @scenario "PII detection over neither input nor output is an error, not a pass" */
    it("checks a query that selects one of them, even when it is empty", async () => {
      const { deps } = await prepare(
        matchedRun({ evaluator: PII, selections: [INPUT], variables: { input: "" } }),
      );

      expect(deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
    });
  });

  /** @scenario "A selected variable that is empty on this trace is not an error" */
  it.each([[{ question: "" }], [{ question: null }]])(
    "judges a trace whose selected variables came back as %j",
    async (variables) => {
      const { deps } = await prepare(
        matchedRun({ evaluator: llmJudge("Is {{question}} polite?"), variables }),
      );

      expect(deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
    },
  );

  /** @scenario "A queued match is checked against the variables it carries" */
  it("records an error when the query selected the variable only after the match", async () => {
    const { deps, events } = await prepare(
      matchedRun({
        evaluator: llmJudge("Is {{output}} polite?"),
        selections: [QUESTION, OUTPUT],
        variables: { question: "refund?" },
      }),
    );

    expect(events).toEqual(OUTPUT_MISSING);
    expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
  });

  /** @scenario "A queued match is checked against the variables it carries" */
  it("carries a selected variable that is absent on the trace as null", () => {
    const plan = planOf([LABELLED_REFUND], [QUESTION, OUTPUT]);

    expect(matchedVariablesOf({ row: { question: "refund?" }, plan })).toEqual({
      variables: { question: "refund?", output: null },
    });
  });

  /** @scenario "Variables the query does not provide count when the run provides them" */
  it("judges a prompt that reads the upstream result the run carries", async () => {
    const run = matchedRun({ evaluator: llmJudge("{{upstream_result}}: {{upstream_details}}?") });
    const { deps } = await prepare({
      ...run,
      overrides: {
        ...run.overrides,
        dependency: {
          evaluatorId: "monitor-a",
          evaluationId: "evaluation-upstream",
          label: "unresolved",
          passed: null,
          score: null,
          details: "The customer asked twice",
        },
      },
    });

    expect(deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
  });

  /** @scenario "Variables the query does not provide count when the run provides them" */
  it("leaves system_instructions to the trace for an LLM judge", () => {
    const check = judgeVariablesCheckOf({
      engine: { kind: "llm_judge", resultType: "pass_fail" },
      settings: { prompt: "{{system_instructions}} {{input}} {{output}}" },
      selectedVariables: ["question"],
    });

    expect(check).toMatchObject({
      kind: "missing",
      error: {
        error_type: "QueryVariableMissing",
        details: expect.stringMatching(/^The prompt reads {{input}}, {{output}}, .*Add them in/),
      },
    });
  });

  describe("when the evaluator's own mappings build the data", () => {
    const evaluator = llmJudge("Is {{output}} polite?");

    /** @scenario "An evaluation judged from its own mappings is not checked" */
    it("judges an evaluation with no query", async () => {
      const { deps } = await prepare({
        monitor: buildMonitor({ evaluator }),
        harness: matchHarness(),
      });

      expect(deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
    });

    /** @scenario "An evaluation judged from its own mappings is not checked" */
    it.each([
      ["on arrival", queryMonitor({ plan: planOf([CHANNEL_WEB]), evaluator }), {}],
      [
        "from the micro-batch",
        queryMonitor({ plan: planOf([LABELLED_REFUND]), evaluator }),
        { microbatch: { variables: null } },
      ],
    ])("judges a query that selects no variables %s", async (_name, monitor, overrides) => {
      const harness = matchHarness({ withMicrobatch: true });
      const { deps } = await prepare({ monitor, harness, overrides });

      expect(deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
    });

    /** @scenario "An evaluation judged from its own mappings is not checked" */
    it("judges an evaluation with a query while the flag is off", async () => {
      const { deps } = await prepare({
        monitor: buildMonitor({
          query: "SELECT TraceId, CapturedInput AS question FROM traces",
          matchPlan: planOf([CHANNEL_WEB], [QUESTION]),
          evaluator,
        }),
        harness: matchHarness({ flag: false }),
      });

      expect(deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
    });
  });
});
