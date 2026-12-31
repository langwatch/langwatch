/**
 * @vitest-environment node
 * An online evaluation asks the gateway's budgets before its judge call. ADR-275.
 * @see modules/evaluation/specs/online-evaluation-budgets.feature
 */
import type { EvaluationExecutionResult } from "@langwatch/evaluation-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { nowEpochMs } from "@langwatch/time";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import { spendDayOf } from "../rules/online-evaluation-budget.rules.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./support/evaluation-execution.fixtures.ts";
import {
  budgetHarness,
  budgetSpent,
  dailyCapSpent,
} from "./support/online-evaluation-budget.fixtures.ts";

const PROJECT = "project-evaluation-test";
const MONITOR = "monitor-test";
const JUDGED: EvaluationExecutionResult = {
  status: "processed",
  score: 1,
  passed: true,
  cost: { amount: 0.1, currency: "USD" },
};

const cappedMonitor = (updatedAt?: Date) =>
  buildMonitor({
    executionMode: "ON_MESSAGE",
    dailyCapUsd: 1,
    ...(updatedAt ? { updatedAt } : {}),
  });

const OWN_DECISIONS = "openai/decisions:gpt-6-luna";

/** The real execution path over a gateway answering as told. */
function harness({
  selfHostedModel,
  ownDecisionModel,
  ...input
}: NonNullable<Parameters<typeof budgetHarness>[0]> & {
  selfHostedModel?: string;
  ownDecisionModel?: string;
} = {}) {
  const budget = budgetHarness(input);
  const deps = buildExecutionDeps({
    monitor: cappedMonitor(),
    executionResult: JUDGED,
    ...(selfHostedModel === undefined ? {} : { selfHostedModel }),
    ...(ownDecisionModel === undefined ? {} : { ownDecisionModel }),
  });
  const intent = EvaluationExecutionIntentService.create({ ...deps, budgets: budget.budgets });
  let sequence = 0;
  return {
    ...budget,
    deps,
    judge: deps.evaluations.executeForTrace,
    evaluate: (overrides: { isGuardrail?: boolean } = {}) => {
      sequence += 1;
      return intent.handle(
        buildExecuteCommand({ evaluationId: `evaluation-budget-${sequence}`, ...overrides }),
      );
    },
  };
}

const skippedAs = (reason: string, details: unknown) => [
  expect.objectContaining({
    type: "lw.evaluation.reported",
    data: expect.objectContaining({ status: "skipped", reason, details }),
  }),
];

const judged = expect.objectContaining({ data: expect.objectContaining({ status: "processed" }) });

describe("an online evaluation with a daily cap of 1.00 USD", () => {
  describe("when the gateway says it may run", () => {
    /** @scenario "An online evaluation with room is judged" */
    it.each([
      [{ model: "openai/gpt-5-mini" }, "openai/gpt-5-mini"],
      [{ embeddings_model: "openai/text-embedding-3-small" }, "openai/text-embedding-3-small"],
      [{}, undefined],
    ])(
      "judges it, having asked for its id, its cap and the model %j names",
      async (parameters, model) => {
        const run = harness();
        run.deps.monitors.getById.mockResolvedValue({ ...cappedMonitor(), parameters });

        const events = await run.evaluate();

        expect(events).toContainEqual(judged);
        expect(run.channel.checked).toEqual([
          { projectId: PROJECT, onlineEvaluationId: MONITOR, dailyCapUsd: 1, model },
        ]);
        expect(run.stops).toEqual([]);
      },
    );
  });

  describe("when its daily cap is spent", () => {
    const NOON = Math.floor(nowEpochMs() / 86_400_000) * 86_400_000 + 43_200_000;

    afterEach(() => vi.useRealTimers());

    /** @scenario "A run past the daily cap is skipped as daily_cap_reached" */
    it("skips the run without calling the judge and says when it evaluates again", async () => {
      const run = harness({ answer: dailyCapSpent() });

      const events = await run.evaluate();

      expect(run.judge).not.toHaveBeenCalled();
      expect(events).toEqual(
        skippedAs("daily_cap_reached", expect.stringContaining("evaluates again from 00:00 UTC")),
      );
    });

    /** @scenario "A stopped evaluation records one stop" */
    it("records one stop however many runs are skipped", async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: NOON });
      const run = harness({ answer: dailyCapSpent() });
      const day = spendDayOf(nowEpochMs());

      await run.evaluate();
      await run.evaluate();

      expect(run.stops).toEqual([
        expect.objectContaining({
          projectId: PROJECT,
          monitorId: MONITOR,
          day: day.day,
          capUsd: 1,
          spentUsd: 1.02,
          monitorRevision: 0,
          resumesAt: day.endsAt,
        }),
      ]);
      expect(run.stops[0]).not.toHaveProperty("budget");
    });

    /** @scenario "A stop whose mark was cleared by a late resume is recorded again" */
    it("records the stop again a minute later while the evaluation carries no mark", async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: NOON });
      const run = harness({ answer: dailyCapSpent() });
      await run.evaluate();
      vi.setSystemTime(NOON + 60_000);

      await run.evaluate();

      expect(run.stops.map((stop) => stop.occurredAt)).toEqual([NOON, NOON + 60_000]);
    });

    /** @scenario "A stop is not recorded again while the evaluation reads as stopped" */
    it("records nothing while the evaluation carries the cap's mark", async () => {
      const run = harness({ answer: dailyCapSpent() });
      const cappedUntil = new Date(spendDayOf(nowEpochMs()).endsAt);
      run.deps.monitors.getById.mockResolvedValue({ ...cappedMonitor(), cappedUntil });

      await run.evaluate();

      expect(run.stops).toEqual([]);
    });

    /** @scenario "The cap probe that finds the day spent records the evaluation as capped" */
    it("records the stop when a batch window asks before its first page", async () => {
      const run = harness({ answer: dailyCapSpent() });

      const answer = await run.budgets.check({
        data: { tenantId: PROJECT, isGuardrail: false },
        monitor: cappedMonitor(),
      });

      expect(answer).toMatchObject({ kind: "stopped" });
      expect(run.stops).toEqual([
        expect.objectContaining({ monitorId: MONITOR, day: spendDayOf(nowEpochMs()).day }),
      ]);
    });

    /** @scenario "A stop that could not be recorded is recorded by the next stopped run" */
    it("records the stop on the next skipped run when the first record failed", async () => {
      const run = harness({ answer: dailyCapSpent(), failedRecords: 1 });

      const first = await run.evaluate();
      expect(run.stops).toEqual([]);
      await run.evaluate();

      expect(first).toEqual(skippedAs("daily_cap_reached", expect.any(String)));
      expect(run.stops).toHaveLength(1);
    });

    /** @scenario "Setting the cap again records the stop again" */
    it("records the stop again for a new revision of the evaluation", async () => {
      const run = harness({ answer: dailyCapSpent() });
      await run.evaluate();
      run.deps.monitors.getById.mockResolvedValue(cappedMonitor(new Date(60_000)));

      await run.evaluate();

      expect(run.stops.map((stop) => stop.monitorRevision)).toEqual([0, 60_000]);
    });
  });

  describe("when the cap is reached while calls are running", () => {
    /** @scenario "Calls already running when the cap is reached are judged and charged" */
    it("finishes them and skips the next run", async () => {
      const run = harness();
      const answers: (() => void)[] = [];
      run.judge.mockImplementation(
        () => new Promise((resolve) => answers.push(() => resolve(JUDGED))),
      );
      const running = [run.evaluate(), run.evaluate()];
      await vi.waitFor(() => expect(answers).toHaveLength(2));
      run.gateway.answer = dailyCapSpent();

      const third = await run.evaluate();
      answers.forEach((answer) => answer());
      const [first, second] = await Promise.all(running);

      expect(third).toEqual(skippedAs("daily_cap_reached", expect.any(String)));
      expect(first).toContainEqual(judged);
      expect(second).toContainEqual(judged);
      expect(run.deps.costRecorder.recordCost).toHaveBeenCalledTimes(2);
    });
  });
});

describe("an online evaluation under a blocking budget that is spent", () => {
  /** @scenario "A run past a budget is skipped as budget_exceeded" */
  it("skips the run, naming the budget and when it resets", async () => {
    const run = harness({ answer: budgetSpent({ resumesAt: Date.UTC(2027, 0, 1) }) });

    const events = await run.evaluate();

    expect(run.judge).not.toHaveBeenCalled();
    expect(events).toEqual(
      skippedAs(
        "budget_exceeded",
        'Skipped: the budget "Company AI" is spent. It evaluates again when the budget resets on 2027-01-01 00:00 UTC, or sooner if the budget is raised.',
      ),
    );
  });

  /** @scenario "A stop by a budget names the budget" */
  it("records the budget and its limit, marked no longer than today", async () => {
    const run = harness({ answer: budgetSpent({ resumesAt: null }) });

    await run.evaluate();

    expect(run.stops).toEqual([
      expect.objectContaining({
        budget: { id: "budget-1", name: "Company AI" },
        capUsd: 100,
        resumesAt: spendDayOf(nowEpochMs()).endsAt,
      }),
    ]);
  });

  describe("when it is an hourly budget", () => {
    const TODAY = Math.floor(nowEpochMs() / 86_400_000) * 86_400_000;
    const at = (hours: number) => TODAY + hours * 3_600_000;

    afterEach(() => vi.useRealTimers());

    /** @scenario "A budget spent twice in one day marks the evaluation twice" */
    it("records each hour it stops the evaluation in", async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: at(10.5) });
      const run = harness({ answer: budgetSpent({ resumesAt: at(11) }) });
      await run.evaluate();
      run.deps.monitors.getById.mockResolvedValue({
        ...cappedMonitor(),
        cappedUntil: new Date(at(11)),
      });
      vi.setSystemTime(at(11.5));
      run.gateway.answer = budgetSpent({ resumesAt: at(12) });

      await run.evaluate();

      expect(run.stops.map((stop) => stop.resumesAt)).toEqual([at(11), at(12)]);
    });

    /** @scenario "A stop is not recorded again while the evaluation reads as stopped" */
    it("records nothing while the evaluation carries the mark", async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: at(10.5) });
      const run = harness({ answer: budgetSpent({ resumesAt: at(11) }) });
      run.deps.monitors.getById.mockResolvedValue({
        ...cappedMonitor(),
        cappedUntil: new Date(at(11)),
      });

      await run.evaluate();

      expect(run.stops).toEqual([]);
    });
  });

  /** @scenario "A raised budget starts the evaluation again by itself" */
  it("judges the next trace once the gateway says it may run", async () => {
    const run = harness({ answer: budgetSpent() });
    await run.evaluate();
    run.gateway.answer = { decision: "allow" };

    const events = await run.evaluate();

    expect(events).toContainEqual(judged);
  });

  describe("when it is marked stopped and the budget was raised", () => {
    const cappedUntil = new Date(spendDayOf(nowEpochMs()).endsAt);

    afterEach(() => vi.useRealTimers());

    const markedHarness = () => {
      const run = harness();
      run.deps.monitors.getById.mockResolvedValue({ ...cappedMonitor(), cappedUntil });
      vi.useFakeTimers({ toFake: ["Date"], now: cappedUntil.getTime() - 60_000 });
      return run;
    };

    /** @scenario "An evaluation let through again stops reading as stopped" */
    it("records that it runs again on the first run let through, in a process that saw no stop", async () => {
      const run = markedHarness();

      await run.evaluate();

      expect(run.resumed).toEqual([
        expect.objectContaining({
          projectId: PROJECT,
          monitorId: MONITOR,
          monitorRevision: 0,
          cappedUntil: cappedUntil.getTime(),
        }),
      ]);
      expect(run.channel.checked.map(({ isFresh }) => isFresh ?? false)).toEqual([false, true]);
    });

    /** @scenario "A reading from before the stop does not end it" */
    it("skips the run when a reading taken now says the budget is spent", async () => {
      const run = markedHarness();
      run.gateway.fresh = budgetSpent();

      const events = await run.evaluate();

      expect(events).toEqual(skippedAs("budget_exceeded", expect.any(String)));
      expect(run.resumed).toEqual([]);
    });

    /** @scenario "A stop is ended only when the budgets of every model have room now" */
    it.each(["openai/embeds", "anthropic/names"])(
      "stays stopped when a reading taken now says the budget of %s is spent",
      async (freshModel) => {
        const run = markedHarness();
        run.gateway.fresh = budgetSpent();
        run.gateway.freshModel = freshModel;
        const monitor = { ...cappedMonitor(), cappedUntil };

        const answer = await run.budgets.check({
          data: { tenantId: PROJECT },
          monitor,
          model: "openai/embeds",
          otherModels: ["anthropic/names"],
        });

        expect(answer.kind).toBe("stopped");
        expect(run.resumed).toEqual([]);
      },
    );

    /** @scenario "A check that leaves out the judge's model ends no stop" */
    it("records nothing for a check before a batch page", async () => {
      const run = markedHarness();
      const monitor = { ...cappedMonitor(), cappedUntil };

      await run.budgets.check({ data: { tenantId: PROJECT }, monitor, asksEveryBudget: false });

      expect(run.resumed).toEqual([]);
    });
  });

  /** @scenario "A check that calls no model is never stopped" */
  it("runs a format check without asking", async () => {
    const run = harness({ answer: budgetSpent() });
    const checkType = "langevals/valid_format";
    run.deps.monitors.getById.mockResolvedValue({ ...cappedMonitor(), checkType });

    await run.evaluate();

    expect(run.judge).toHaveBeenCalledTimes(1);
    expect(run.channel.checked).toEqual([]);
  });

  /** @scenario "An online evaluation naming a retired evaluator counts toward the caps and budgets" */
  /** @scenario "The budget and the variables of an unmoved online evaluation are its judge's" */
  it.each([
    { install: { ownDecisionModel: OWN_DECISIONS }, model: OWN_DECISIONS },
    { install: { selfHostedModel: "openai/gpt-5-mini" }, model: "openai/gpt-5-mini" },
  ])("stops a retired evaluator a spent budget of $model covers", async ({ install, model }) => {
    const run = harness({ answer: budgetSpent(), ...install });
    const checkType = "lingua/language_detection";
    run.deps.monitors.getById.mockResolvedValue({ ...cappedMonitor(), checkType });

    await run.evaluate();

    expect(run.judge).not.toHaveBeenCalled();
    expect(run.channel.checked).toEqual([expect.objectContaining({ model })]);
  });

  /** @scenario "A judge saved without a model is stopped by the budgets of the project's model" */
  it("asks for the project's model where an LLM judge names none", async () => {
    const run = harness({ answer: budgetSpent(), selfHostedModel: "openai/gpt-5-mini" });
    const checkType = "langevals/llm_boolean";
    const parameters = { prompt: "Is the answer polite?" };
    run.deps.monitors.getById.mockResolvedValue({ ...cappedMonitor(), checkType, parameters });

    await run.evaluate();

    expect(run.judge).not.toHaveBeenCalled();
    expect(run.channel.checked).toEqual([expect.objectContaining({ model: "openai/gpt-5-mini" })]);
  });

  it("says which saved judge asks, so a moved one is known", async () => {
    const run = harness({ answer: budgetSpent(), selfHostedModel: "openai/gpt-5-mini" });
    const asked = vi.spyOn(run.deps.retiredJudges, "askedModelOf");
    const monitor = { ...cappedMonitor(), checkType: "langevals/llm_boolean" };
    const parameters = { prompt: "Is the answer polite?" };
    run.deps.monitors.getById.mockResolvedValue({
      ...monitor,
      parameters,
      evaluatorId: "evaluator-moved",
    });

    await run.evaluate();

    expect(asked).toHaveBeenCalledWith(expect.objectContaining({ evaluatorId: "evaluator-moved" }));
  });

  /** @scenario "A guardrail is charged but never stopped" */
  it("judges a guardrail without asking", async () => {
    const run = harness({ answer: budgetSpent() });

    await run.evaluate({ isGuardrail: true });

    expect(run.judge).toHaveBeenCalledTimes(1);
    expect(run.channel.checked).toEqual([]);
  });
});

describe("an online evaluation the budgets cannot stop", () => {
  /** @scenario "Without the flag no limit is enforced" */
  it("is judged without asking when the editor flag is off", async () => {
    const run = harness({ answer: dailyCapSpent(), flag: false });

    await run.evaluate();

    expect(run.judge).toHaveBeenCalledTimes(1);
    expect(run.channel.checked).toEqual([]);
  });

  /** @scenario "A gateway that cannot answer lets the run through" */
  it("is judged when the gateway cannot be asked, and logs it", async () => {
    const { logger, lines } = createTestLogger();
    const run = harness({ answer: new Error("the gateway module is down"), logger });

    await run.evaluate();

    expect(run.judge).toHaveBeenCalledTimes(1);
    expect(lines.findLine("warn", "budgets could not be asked")).toMatchObject({
      monitorId: MONITOR,
    });
  });
});
