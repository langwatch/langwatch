/** @see modules/evaluation/specs/online-evaluation-daily-checks.feature */
import {
  LANGWATCH_DECISION_MODEL_ID,
  LANGWATCH_EVALS_MODEL_ID,
  LANGWATCH_JUDGE_MODEL_ID,
} from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import {
  CHANNEL_WEB,
  planOf,
} from "../../../../__tests__/support/evaluation-query-match.fixtures.ts";
import { rejudgeEligibilityOf } from "../../../../rules/evaluation-daily-check.rules.ts";
import {
  conversationMonitor,
  queryEngineMonitor,
} from "../../../backfill/services/__tests__/evaluation-backfill.fixtures.ts";
import {
  categoryMonitor,
  DAY_MS,
  DUE,
  EXAMPLE,
  judgeMonitor,
  KEY,
  MONITOR,
  NOW,
  passedItems,
  PROJECT,
  setUpChecks,
  SMALL,
  STRONG,
  TODAY,
  VERSION,
} from "./evaluation-daily-check.fixtures.ts";

const INSTANT = LANGWATCH_DECISION_MODEL_ID;
const YESTERDAY = Date.parse("2026-12-25T00:00:00.000Z");

describe("judging results again", () => {
  /** @scenario "Judging again is off until a member switches it on" */
  it("calls no model while the switch is off", async () => {
    const { daily, calls, lastCheck } = setUpChecks();

    await daily.run(DUE);

    expect(calls).toEqual([]);
    expect(await lastCheck("rejudge")).toBeUndefined();
    expect(await lastCheck("thumbs")).toMatchObject({ day: TODAY });
  });

  /** @scenario "A stronger model judges yesterday's results again" */
  it("judges yesterday's results with only the model changed, and keeps whether they agree", async () => {
    const { state, daily, calls, sampled, checks, switchOn, lastCheck } = setUpChecks({
      sample: passedItems(30),
    });
    await switchOn();
    const agrees = state.answer;
    state.answer = async (call) => ({ ...(await agrees(call)), passed: call !== 2 }) as never;

    await daily.run(DUE);

    expect(sampled).toEqual([
      expect.objectContaining({
        tenantId: PROJECT,
        monitorId: MONITOR,
        startMs: YESTERDAY,
        endMs: YESTERDAY + DAY_MS,
        limit: 20,
        version: VERSION,
      }),
    ]);
    expect(calls).toHaveLength(20);
    expect(calls[0]?.settings).toEqual({ model: STRONG, prompt: "Is it kind?" });
    expect(checks.results.slice(0, 3).map(({ agreement }) => agreement)).toEqual([
      "agrees",
      "differs",
      "agrees",
    ]);
    expect(await lastCheck("rejudge")).toMatchObject({ compared: 20, agreed: 19, note: null });
  });

  /** @scenario "A stronger model judges yesterday's results again" */
  it("asks with the judge's own examples and failing answers", async () => {
    const taught = { failOn: ["true"], examples: [EXAMPLE] };
    const { evaluator } = judgeMonitor();
    const { daily, calls, checks, switchOn } = setUpChecks({
      sample: passedItems(1),
      monitor: judgeMonitor({
        evaluator: {
          ...evaluator,
          engine: { kind: "llm_judge", resultType: "pass_fail", ...taught },
        },
      }),
    });
    await switchOn();

    await daily.run(DUE);

    expect(calls[0]?.monitor?.engine).toEqual({
      kind: "llm_judge",
      resultType: "pass_fail",
      ...taught,
    });
    // The model answered yes, which this judge fails; the stored result passed.
    expect(checks.results[0]).toMatchObject({ passed: false, agreement: "differs" });
  });

  /** @scenario "A stronger model judges yesterday's results again" */
  it.each([
    { judge: "an LLM judge", model: SMALL, sent: { stableVariables: ["system_prompt"] } },
    { judge: "a decision judge", model: LANGWATCH_DECISION_MODEL_ID, sent: undefined },
  ])("sends the query's system prompts as the run of $judge does", async ({ model, sent }) => {
    const text = "Attributes['app.system_prompt']";
    const { daily, calls, switchOn } = setUpChecks({
      sample: passedItems(1),
      monitor: judgeMonitor(
        {
          matchPlan: planOf([CHANNEL_WEB], [{ text, alias: "system_prompt", appFunction: null }]),
        },
        { model },
      ),
    });
    await switchOn();

    await daily.run(DUE);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.monitor?.promptCache).toEqual(sent);
  });

  /** @scenario "A category is judged again by its label" */
  it("compares the category a judge named", async () => {
    const sample = passedItems(2).map((item) => ({ ...item, label: "kind" }));
    const { state, daily, calls, checks, switchOn, lastCheck } = setUpChecks({
      sample,
      monitor: categoryMonitor(),
    });
    await switchOn();
    state.answer = async (call) => ({
      status: "processed",
      label: call === 1 ? "kind" : "rude",
      details: "By its tone.",
    });

    await daily.run(DUE);

    expect(calls[0]?.monitor?.engine).toMatchObject({ resultType: "category", failOn: ["rude"] });
    expect(checks.results.map(({ label, agreement }) => [label, agreement])).toEqual([
      ["kind", "agrees"],
      ["rude", "differs"],
    ]);
    expect(await lastCheck("rejudge")).toMatchObject({ compared: 2, agreed: 1 });
  });

  /** @scenario "Switching judging again off stops a check that is running" */
  it("makes no second call once a member switched it off", async () => {
    const { state, daily, calls, checks, switchOn, lastCheck } = setUpChecks();
    await switchOn();
    const answer = state.answer;
    state.answer = async (call) => {
      await checks.switchRejudgeOff(KEY);
      return answer(call);
    };

    await daily.run(DUE);

    expect(calls).toHaveLength(1);
    expect(await lastCheck("rejudge")).toMatchObject({ compared: 1, agreed: 1, note: null });
  });

  /** @scenario "Switching judging again off stops a check that is running" */
  it("makes no call when it was switched off while the budget was read", async () => {
    const { state, daily, calls, checks, switchOn } = setUpChecks();
    await switchOn();
    state.budget = async () => {
      await checks.switchRejudgeOff(KEY);
      return { decision: "allow" };
    };

    await daily.run(DUE);

    expect(calls).toEqual([]);
  });

  it("judges each result once, on one run a day", async () => {
    const { daily, calls, checks, switchOn } = setUpChecks();
    await switchOn();
    await daily.run(DUE);
    await daily.run(DUE);
    expect(calls).toHaveLength(3);

    await daily.run({ ...DUE, day: "2026-12-27" });
    expect(calls).toHaveLength(3);
    expect(checks.results).toHaveLength(3);
  });

  /** @scenario "A result judged again changes nothing a customer reads" */
  it("keeps the other answer in its own table and writes nothing else", async () => {
    // The services hold no write to the runs, events or costs: the check table is all they change.
    const { state, daily, checks, switchOn } = setUpChecks({ sample: passedItems(1) });
    await switchOn();
    state.answer = async () => ({ status: "processed", passed: false, details: "It is not." });

    await daily.run(DUE);

    expect(checks.results).toEqual([
      {
        ...KEY,
        evaluationId: "evaluation-1",
        traceId: "trace-1",
        evaluatorVersion: VERSION,
        model: STRONG,
        day: TODAY,
        agreement: "differs",
        passed: false,
        label: null,
        error: null,
        costUsd: null,
        createdAtMs: NOW,
      },
    ]);
  });

  /** @scenario "Judging again counts toward the evaluation's own daily cap" */
  it("names the evaluation on its spend, and asks its cap before each call", async () => {
    const { daily, calls, asked, switchOn } = setUpChecks({
      monitor: judgeMonitor({ dailyCapUsd: 2 }),
    });
    await switchOn();

    await daily.run(DUE);

    expect(asked).toHaveLength(3);
    expect(asked[0]).toEqual({
      projectId: PROJECT,
      onlineEvaluationId: MONITOR,
      dailyCapUsd: 2,
      model: STRONG,
      isFresh: true,
    });
    for (const { onlineEvaluation } of calls) {
      expect(onlineEvaluation).toMatchObject({ id: MONITOR });
      expect(onlineEvaluation).not.toHaveProperty("backfillId");
    }
  });

  /** @scenario "Judging again stops at the daily cap or a spent budget" */
  it("makes no third call once the cap is reached", async () => {
    const { state, daily, calls, switchOn, lastCheck } = setUpChecks();
    await switchOn();
    const allowed = state.budget;
    state.budget = async (call) =>
      call <= 2 ? allowed(call) : ({ decision: "stop", reason: "daily_cap" } as never);

    await daily.run(DUE);

    expect(calls).toHaveLength(2);
    expect(await lastCheck("rejudge")).toMatchObject({ compared: 2, note: "budget" });
  });

  /** @scenario "Judging again stops where the budgets cannot be read" */
  it("makes no call while the budgets cannot be read", async () => {
    const { state, daily, calls, switchOn, lastCheck } = setUpChecks();
    await switchOn();
    state.budget = async () => ({ decision: "unreadable" }) as never;

    await daily.run(DUE);

    expect(calls).toEqual([]);
    expect(await lastCheck("rejudge")).toMatchObject({ compared: 0, note: "budget" });
  });

  /** @scenario "Judging again gives up on a model that does not answer" */
  it("stops after three failures in a row and still checks the thumbs", async () => {
    const { state, daily, calls, checks, switchOn, lastCheck } = setUpChecks({
      sample: passedItems(10),
    });
    await switchOn();
    state.answer = async (call) => {
      if (call % 2 === 0) throw new Error("The model did not answer");
      return { status: "error", details: "Not found", error_type: "NotFound", traceback: [] };
    };

    await daily.run(DUE);

    expect(calls).toHaveLength(3);
    expect(checks.results.map(({ agreement, error }) => [agreement, error])).toEqual([
      ["not_compared", "Not found"],
      ["not_compared", "The model did not answer"],
      ["not_compared", "Not found"],
    ]);
    expect(await lastCheck("rejudge")).toMatchObject({ compared: 0, note: "errors" });
    expect(await lastCheck("thumbs")).toMatchObject({ day: TODAY });
  });

  /** @scenario "Without a stronger model nothing is judged again" */
  it("calls nothing when no default model costs more than the judge's", async () => {
    const { state, daily, calls, switchOn, lastCheck } = setUpChecks();
    await switchOn();
    state.judgeDefault = SMALL;

    await daily.run(DUE);

    expect(calls).toEqual([]);
    expect(await lastCheck("rejudge")).toMatchObject({ note: "no_model" });
  });

  /** @scenario "A trace deleted while it was judged again keeps no answer" */
  it("keeps no answer on a trace deleted during the call", async () => {
    const { state, daily, calls, erased, checks, switchOn } = setUpChecks({
      sample: passedItems(1),
    });
    await switchOn();
    const answer = state.answer;
    state.answer = async (call) => {
      erased.deleteForever({ projectId: PROJECT, traceId: "trace-1" });
      return answer(call);
    };

    await daily.run(DUE);

    expect(calls).toHaveLength(1);
    expect(checks.results).toEqual([]);
  });

  /** @scenario "An answer is kept only on a trace known not to be deleted" */
  it("keeps no answer while it cannot tell whether the trace was deleted", async () => {
    const { state, daily, calls, erased, checks, switchOn, lastCheck } = setUpChecks({
      sample: passedItems(5),
    });
    await switchOn();
    const answer = state.answer;
    state.answer = async (call) => {
      erased.deleteForever({ projectId: PROJECT, traceId: `trace-${call}` });
      state.erasedLookupFails = true;
      return answer(call);
    };

    await daily.run(DUE);

    expect(checks.results).toEqual([]);
    expect(calls).toHaveLength(3);
    expect(await lastCheck("rejudge")).toMatchObject({ compared: 0, agreed: 0, note: "errors" });
  });

  /** @scenario "An answer is kept only on a trace known not to be deleted" */
  it("deletes an answer whose trace was deleted during the save", async () => {
    const { daily, erased, checks, switchOn, lastCheck } = setUpChecks({ sample: passedItems(2) });
    await switchOn();
    const save = checks.saveAuditResult.bind(checks);
    checks.saveAuditResult = async (result) => {
      await save(result);
      if (result.traceId === "trace-1") {
        erased.deleteForever({ projectId: PROJECT, traceId: "trace-1" });
      }
    };

    await daily.run(DUE);

    expect(checks.results.map(({ traceId }) => traceId)).toEqual(["trace-2"]);
    expect(await lastCheck("rejudge")).toMatchObject({ compared: 1, agreed: 1 });
  });
});

describe("the stronger model", () => {
  /** @scenario "The stronger model is the project's default Judge model, else its Default model" */
  it.each([
    { judgeDefault: STRONG, generalDefault: SMALL, found: [STRONG] },
    { judgeDefault: undefined, generalDefault: STRONG, found: [STRONG] },
    { judgeDefault: SMALL, generalDefault: STRONG, found: [STRONG] },
    { judgeDefault: "langwatch/langwatch-judge", generalDefault: STRONG, found: [STRONG] },
    { judgeDefault: "acme/unpriced", generalDefault: STRONG, found: [STRONG] },
    { judgeDefault: "acme/unpriced", generalDefault: undefined, found: [] },
    { judgeDefault: "acme/cheaper", generalDefault: undefined, own: INSTANT, found: [] },
    { judgeDefault: STRONG, generalDefault: undefined, own: INSTANT, found: [STRONG] },
  ])("$judgeDefault, then $generalDefault gives $found", async ({ found, own, ...defaults }) => {
    const { state, plan } = setUpChecks();
    Object.assign(state, defaults);

    const monitor = judgeMonitor({}, own ? { model: own } : {});
    expect(await plan.findStrongerModels(monitor)).toEqual(found);
  });

  /** @scenario "A new listed price of LangWatch's judges does not start judging again" */
  it.each([
    { own: LANGWATCH_EVALS_MODEL_ID, judgeDefault: SMALL, found: [] },
    { own: LANGWATCH_EVALS_MODEL_ID, judgeDefault: "acme/at-0.30", found: [] },
    { own: LANGWATCH_EVALS_MODEL_ID, judgeDefault: "acme/at-0.40", found: ["acme/at-0.40"] },
    { own: LANGWATCH_JUDGE_MODEL_ID, judgeDefault: SMALL, found: [] },
    { own: LANGWATCH_JUDGE_MODEL_ID, judgeDefault: "acme/at-0.30", found: ["acme/at-0.30"] },
  ])("$own judged again on $judgeDefault gives $found", async ({ own, judgeDefault, found }) => {
    const { state, plan } = setUpChecks();
    Object.assign(state, { judgeDefault, generalDefault: undefined });

    expect(await plan.findStrongerModels(judgeMonitor({}, { model: own }))).toEqual(found);
  });
});

describe("which judges are judged again", () => {
  /** @scenario "Only judges whose answers can be compared are judged again" */
  it("offers it on a judge that passes or fails one trace, and on no other", () => {
    const score = judgeMonitor({
      checkType: "langevals/llm_score",
      evaluator: {
        version: VERSION,
        config: { evaluatorType: "langevals/llm_score", settings: { model: SMALL } },
      },
    });
    const code = judgeMonitor({
      checkType: "langevals/exact_match",
      evaluator: { version: VERSION, config: { evaluatorType: "langevals/exact_match" } },
    });

    expect(rejudgeEligibilityOf(judgeMonitor()).kind).toBe("eligible");
    for (const monitor of [score, code, queryEngineMonitor(), conversationMonitor()]) {
      expect(rejudgeEligibilityOf(monitor).kind).toBe("not_offered");
    }
  });
});
