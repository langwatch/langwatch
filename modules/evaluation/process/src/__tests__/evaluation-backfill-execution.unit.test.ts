/**
 * A backfilled trace at the judge: what admits it, what it records and what it leaves alone.
 * @see modules/evaluation/specs/online-evaluation-backfill.feature
 */
import { dataPrivacyOverMemory } from "@langwatch/data-privacy-process/testing";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type { OnlineEvaluationBudgetCheck } from "@langwatch/gateway-contract";
import { describe, expect, it, vi } from "vitest";

import { MemoryProviderSpendChannel } from "../channels/memory/memory.provider-spend.channel.ts";
import { ExecuteEvaluationCommand } from "../eventing/evaluation-execution.intent.ts";
import { EvaluationBackfillProgressService } from "../features/backfill/services/evaluation-backfill-progress.service.ts";
import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import { EvaluationResultColumnsService } from "../features/execution/services/evaluation-result-columns.service.ts";
import type { OnlineEvaluationBudgetService } from "../features/execution/services/online-evaluation-budget.service.ts";
import { MemoryEvaluationBackfillRepository } from "../repositories/memory/memory.evaluation-backfill.repository.ts";
import {
  BACKFILL_MAX_ATTEMPTS,
  backfillEvaluationId,
  UNJUDGED_SKIP_REASONS,
} from "../rules/evaluation-backfill.rules.ts";
import type { CausedEvaluationResult } from "../rules/evaluation-failure-cause.rules.ts";
import { piiEvaluationResultOfAnswer } from "../rules/pii-evaluation-on-model.rules.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  type EvaluationExecutionFixtureOptions,
} from "./support/evaluation-execution.fixtures.ts";
import {
  CHANNEL_WEB,
  matchHarness,
  planOf,
  queryMonitor,
} from "./support/evaluation-query-match.fixtures.ts";

const PROJECT = "project-evaluation-test";
const BACKFILL = "backfill-1";
const TRACE_AT = 1_700_000_000_000;
const JUDGED = {
  status: "processed",
  score: 1,
  passed: true,
  cost: { currency: "USD", amount: 0.01 },
} as const;

function backfilled(
  overrides: Partial<ExecuteEvaluationCommandData> = {},
): ReturnType<typeof buildExecuteCommand> {
  return buildExecuteCommand({
    evaluationId: backfillEvaluationId({ backfillId: BACKFILL, traceId: "trace-evaluation-test" }),
    backfill: { id: BACKFILL, monitorRevision: 0 },
    microbatch: { variables: null, evaluator: null, parameters: {} },
    ...overrides,
  });
}

async function executionOver({
  budget = async () => ({ decision: "allow" }),
  limitUsd = 5,
  flagOn = true,
  isConfirmed = true,
  dailyCapUsd,
  ...options
}: {
  budget?: (input: { isFresh?: boolean }) => Promise<OnlineEvaluationBudgetCheck>;
  limitUsd?: number;
  flagOn?: boolean;
  dailyCapUsd?: number;
  /** Whether the organization holds a confirmed member (ADR-220). */
  isConfirmed?: boolean;
} & EvaluationExecutionFixtureOptions = {}) {
  const backfills = MemoryEvaluationBackfillRepository.create();
  await backfills.create({
    id: BACKFILL,
    projectId: PROJECT,
    monitorId: "monitor-test",
    evaluatorVersion: null,
    monitorRevisionMs: 0,
    fromMs: 0,
    toMs: TRACE_AT + 1,
    expected: 10,
    limitUsd,
    createdById: null,
    createdAtMs: TRACE_AT,
  });
  const base = buildExecutionDeps({
    executionResult: JUDGED,
    monitor: queryMonitor({
      plan: planOf([CHANNEL_WEB]),
      ...(dailyCapUsd === undefined ? {} : { dailyCapUsd }),
    }),
    ...options,
  });
  const monitorErrorRates = { observe: vi.fn(), runsLastHour: vi.fn(async () => 0) };
  const budgets = {
    check: vi.fn<OnlineEvaluationBudgetService["check"]>(async () => ({
      kind: "stopped",
      stop: { budget: { kind: "daily_cap" }, limitUsd: 1, spentUsd: 1, resumesAt: null },
    })),
  };
  const spend = MemoryProviderSpendChannel.create({ check: budget });
  const intent = EvaluationExecutionIntentService.create({
    ...base,
    confirmedOrganization: { allowsUnattendedSpend: async () => isConfirmed },
    queryMatch: matchHarness().queryMatch,
    monitorErrorRates,
    budgets,
    resultColumns: EvaluationResultColumnsService.create({
      flags: { isEnabled: async () => flagOn },
      projects: { findOrganizationId: async () => "organization-test" },
    }),
    backfills: EvaluationBackfillProgressService.create({
      backfills,
      budgets: spend,
    }),
  });
  const key = { projectId: PROJECT, id: BACKFILL };
  return {
    ...base,
    backfills,
    key,
    intent,
    monitorErrorRates,
    budgets,
    spend,
    judgeCalls: base.evaluations.executeForTrace,
    read: async () => (await backfills.find(key))[0],
  };
}

const SPENT = { outcome: "judged", costUsd: 5, nowMs: TRACE_AT } as const;

describe("a backfilled trace at the judge", () => {
  /** @scenario "A backfilled result carries the origin backfill" */
  it("records its result with the origin backfill, even with the flag off", async () => {
    const { intent } = await executionOver({ flagOn: false });

    const [event] = await intent.handle(backfilled());

    expect(event).toMatchObject({
      type: "lw.evaluation.reported",
      data: { status: "processed", origin: "backfill", costUsd: 0.01 },
    });
  });

  it("counts the trace and its cost toward the backfill", async () => {
    const { intent, read } = await executionOver();

    await intent.handle(backfilled());

    expect(await read()).toMatchObject({ judged: 1, spentUsd: 0.01, status: "running" });
  });

  /** @scenario "A backfilled trace is charged but leaves the daily cap alone" */
  it("is judged past a spent daily cap and records its cost without a day", async () => {
    const { intent, budgets, spend, judgeCalls, costRecorder } = await executionOver({
      dailyCapUsd: 1,
    });

    await intent.handle(backfilled());

    expect(judgeCalls).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        onlineEvaluation: expect.objectContaining({ backfillId: BACKFILL }),
      }),
    );
    expect(budgets.check).not.toHaveBeenCalled();
    expect(spend.checked).toEqual([expect.objectContaining({ dailyCapUsd: null })]);
    expect(costRecorder.created).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 0.01, capDay: undefined }),
    );
  });

  /** @scenario "A backfill stops at the amount the member confirmed" */
  it("is not judged once the confirmed amount is spent", async () => {
    const { intent, backfills, key, judgeCalls, read } = await executionOver();
    await backfills.settle({ ...key, ...SPENT });

    expect(await intent.handle(backfilled())).toEqual([]);

    expect(judgeCalls).not.toHaveBeenCalled();
    expect(await read()).toMatchObject({ status: "stopped", stopReason: "amount" });
  });

  it("stops the backfill as soon as a result spends the amount", async () => {
    const { intent, read } = await executionOver({ limitUsd: 0.01 });

    await intent.handle(backfilled());

    expect(await read()).toMatchObject({ status: "stopped", stopReason: "amount", judged: 1 });
  });

  /** @scenario "A paid judge call without a valid verdict counts toward the amount" */
  it("counts what a judge without a valid verdict cost, and stops at the amount", async () => {
    const { intent, judgeCalls, read } = await executionOver({
      limitUsd: 0.02,
      executionResult: {
        status: "error",
        error: "The judge returned no verdict",
        cost: { currency: "USD", amount: 0.01 },
      },
    });

    await intent.handle(backfilled({ evaluationId: "evaluation-1" }));
    expect(await read()).toMatchObject({ status: "running", failed: 1, spentUsd: 0.01 });
    await intent.handle(backfilled({ evaluationId: "evaluation-2" }));

    expect(await read()).toMatchObject({ status: "stopped", stopReason: "amount", failed: 2 });
    await intent.handle(backfilled({ evaluationId: "evaluation-3" }));
    expect(judgeCalls).toHaveBeenCalledTimes(2);
  });

  /** @scenario "A paid judge call that leaves no result counts toward the amount" */
  it("counts a judge call whose result cannot be recorded, before the trace is tried again", async () => {
    const { intent, judgeCalls, retries, read, traces } = await executionOver({ limitUsd: 0.02 });
    const lookup = vi.spyOn(traces, "findErasedTraceIds");
    judgeCalls.mockImplementationOnce(async () => {
      lookup.mockRejectedValueOnce(new Error("the database did not answer"));
      lookup.mockRejectedValueOnce(new Error("the database did not answer"));
      return JUDGED;
    });

    expect(await intent.handle(backfilled())).toEqual([]);
    expect(await read()).toMatchObject({ judged: 0, failed: 0, spentUsd: 0.01 });

    expect(retries.retryEvaluation).toHaveBeenCalledOnce();
    const [retry] = retries.retryEvaluation.mock.calls[0]!;
    await intent.handle(backfilled(retry.data));
    expect(await read()).toMatchObject({
      status: "stopped",
      stopReason: "amount",
      judged: 1,
      spentUsd: 0.02,
    });
  });

  /** @scenario "A paid judge call that leaves no result counts toward the amount" */
  it("counts a judge call once when its result is recorded as an error instead", async () => {
    const { intent, judgeCalls, retries, read, traces } = await executionOver();
    const lookup = vi.spyOn(traces, "findErasedTraceIds");
    judgeCalls.mockImplementationOnce(async () => {
      lookup.mockRejectedValueOnce(new Error("the database did not answer"));
      return JUDGED;
    });

    const [event] = await intent.handle(backfilled());

    expect(event).toMatchObject({ data: { status: "error", origin: "backfill" } });
    expect(retries.retryEvaluation).not.toHaveBeenCalled();
    expect(await read()).toMatchObject({ failed: 1, spentUsd: 0.01 });
  });

  /** @scenario "A paid judge call that leaves no result counts toward the amount" */
  it("counts a judge call whose trace was deleted while it was judged", async () => {
    const { intent, judgeCalls, read, traces } = await executionOver();
    judgeCalls.mockImplementationOnce(async () => {
      traces.erased.deleteForever({ projectId: PROJECT, traceId: "trace-evaluation-test" });
      return JUDGED;
    });

    expect(await intent.handle(backfilled())).toEqual([]);

    expect(await read()).toMatchObject({ judged: 0, skipped: 1, spentUsd: 0.01 });
  });

  /** @scenario "A paid judge call that leaves no result counts toward the amount" */
  it("still tries the trace again when the cost cannot be added either", async () => {
    const { backfills, intent, judgeCalls, retries, read, traces } = await executionOver();
    vi.spyOn(backfills, "addSpend").mockRejectedValueOnce(new Error("the database did not answer"));
    judgeCalls.mockImplementationOnce(async () => {
      const lookup = vi.spyOn(traces, "findErasedTraceIds");
      lookup.mockRejectedValueOnce(new Error("the database did not answer"));
      lookup.mockRejectedValueOnce(new Error("the database did not answer"));
      return JUDGED;
    });

    expect(await intent.handle(backfilled())).toEqual([]);

    expect(retries.retryEvaluation).toHaveBeenCalledOnce();
    expect(await read()).toMatchObject({ spentUsd: 0 });
  });

  /** @scenario "A spent blocking budget stops a backfill for good and is named" */
  it("is not judged past a spent blocking budget, which the backfill names", async () => {
    const { intent, judgeCalls, read } = await executionOver({
      budget: async () => ({
        decision: "stop",
        stop: {
          budget: { kind: "budget", id: "budget-1", name: "Monthly AI", scope: "ORGANIZATION" },
          limitUsd: 100,
          spentUsd: 100,
          resumesAt: null,
        },
      }),
    });

    await intent.handle(backfilled());

    expect(judgeCalls).not.toHaveBeenCalled();
    expect(await read()).toMatchObject({
      status: "stopped",
      stopReason: "budget",
      stopDetail: "Monthly AI",
    });
  });

  /** @scenario "The monthly maximum for PII checks stops a backfill" */
  it.each(["kept_free", "charged"] as const)(
    "stops at the monthly maximum for PII checks staff set to %s, and checks no trace after it",
    async (kind) => {
      const { app, modelCalls, priced } = await dataPrivacyOverMemory({
        flags: ["release_pii_checks_need_payer"],
        checksUsedUsd: 5,
      });
      await app.setPiiCheckTerms({
        organizationId: "organization-1",
        kind,
        monthlyMaximumUsd: 5,
      });
      const text = "mail ana@example.com";
      const check = {
        projectId: "project-1",
        text,
        entities: ["email_address"],
        minThreshold: 0.5,
      };
      const answer = await app.evaluatePiiOnModel(check);
      const result: CausedEvaluationResult = piiEvaluationResultOfAnswer({
        answer,
        minThreshold: 0.5,
      });
      if (result.status !== "skipped") throw new Error("the check ran");
      const { intent, judgeCalls, read } = await executionOver({
        executionResult: {
          status: "skipped",
          details: result.details ?? undefined,
          reason: result.reason,
        },
      });

      await intent.handle(backfilled({ evaluationId: "evaluation-1" }));
      expect(await intent.handle(backfilled({ evaluationId: "evaluation-2" }))).toEqual([]);

      expect(modelCalls()).toEqual([]);
      expect(await priced()).toEqual([]);
      expect(judgeCalls).toHaveBeenCalledOnce();
      expect(await read()).toMatchObject({
        status: "stopped",
        stopReason: "budget",
        stopDetail: "Monthly maximum for PII checks",
        skipped: 1,
        spentUsd: 0,
      });
    },
  );

  /** @scenario "A budget raised a moment ago does not stop a backfill" */
  it("is judged when the budget was raised after its last reading", async () => {
    const answers: OnlineEvaluationBudgetCheck[] = [
      {
        decision: "stop",
        stop: { budget: { kind: "daily_cap" }, limitUsd: 1, spentUsd: 1, resumesAt: null },
      },
      { decision: "allow" },
    ];
    const { intent, judgeCalls, spend, read } = await executionOver({
      budget: async () => answers.shift() ?? { decision: "allow" },
    });

    await intent.handle(backfilled());

    expect(judgeCalls).toHaveBeenCalledTimes(1);
    expect(spend.checked).toEqual([
      expect.not.objectContaining({ isFresh: true }),
      expect.objectContaining({ isFresh: true }),
    ]);
    expect(await read()).toMatchObject({ status: "running", judged: 1 });
  });

  /** @scenario "A budget that cannot be read does not stop a backfill" */
  it.each([
    ["reads as unreadable", async () => ({ decision: "unreadable" }) as const],
    [
      "was spent and cannot be read again",
      async ({ isFresh }: { isFresh?: boolean }): Promise<OnlineEvaluationBudgetCheck> =>
        isFresh
          ? { decision: "unreadable" }
          : {
              decision: "stop",
              stop: { budget: { kind: "daily_cap" }, limitUsd: 1, spentUsd: 1, resumesAt: null },
            },
    ],
    [
      "throws",
      async () => {
        throw new Error("the ledger did not answer");
      },
    ],
  ])("is judged when the budget %s", async (_, budget) => {
    const { intent, judgeCalls, read } = await executionOver({ budget });

    await intent.handle(backfilled());

    expect(judgeCalls).toHaveBeenCalledTimes(1);
    expect(await read()).toMatchObject({ status: "running", judged: 1 });
  });

  /** @scenario "Stopping a backfill drops the traces still waiting" */
  it("is dropped once the backfill stopped, and a retried one ends as skipped", async () => {
    const { intent, backfills, key, judgeCalls, read } = await executionOver();
    await backfills.end({ ...key, status: "stopped", reason: "user", nowMs: TRACE_AT });

    expect(await intent.handle(backfilled())).toEqual([]);
    expect(await intent.handle(backfilled({ attempt: 2 }))).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({
          status: "skipped",
          reason: "backfill_ended",
          origin: "backfill",
        }),
      }),
    ]);
    expect(judgeCalls).not.toHaveBeenCalled();
    expect(await read()).toMatchObject({ judged: 0, skipped: 0 });
  });

  /** @scenario "A sent trace that reaches the judge after its backfill is done is still judged" */
  it("is judged and counted once the backfill read everything and is done", async () => {
    const { intent, backfills, key, read } = await executionOver();
    await backfills.end({ ...key, status: "done", reason: null, nowMs: TRACE_AT });

    await intent.handle(backfilled());

    expect(await read()).toMatchObject({ status: "done", judged: 1, spentUsd: 0.01 });
  });

  /** @scenario "A late trace of a done backfill still stops it" */
  it("stops a done backfill at the amount, a spent budget and 50 errors", async () => {
    const doneWithTracesOut = async (options: Parameters<typeof executionOver>[0]) => {
      const run = await executionOver(options);
      const page = { checked: 60, matched: 60, alreadyJudged: 0, sent: 60 };
      const cursor = { occurredAt: 0, traceId: "" };
      await run.backfills.advance({ ...run.key, cursor, readAll: true, page, nowMs: TRACE_AT });
      await run.backfills.end({ ...run.key, status: "done", reason: null, nowMs: TRACE_AT });
      return run;
    };
    const amount = await doneWithTracesOut({ limitUsd: 0.01 });
    await amount.intent.handle(backfilled());
    await amount.intent.handle(backfilled());
    expect(amount.judgeCalls).toHaveBeenCalledTimes(1);
    expect(await amount.read()).toMatchObject({ status: "stopped", stopReason: "amount" });

    const stop = {
      budget: { kind: "budget", id: "budget-1", name: "Monthly AI", scope: "ORGANIZATION" },
      limitUsd: 100,
      spentUsd: 100,
      resumesAt: null,
    } as const;
    const budget = await doneWithTracesOut({ budget: async () => ({ decision: "stop", stop }) });
    await budget.intent.handle(backfilled());
    expect(await budget.read()).toMatchObject({ status: "stopped", stopReason: "budget" });

    const errors = await doneWithTracesOut({ executionError: new Error("the judge failed") });
    for (let index = 0; index < 50; index += 1) await errors.intent.handle(backfilled());
    expect(await errors.read()).toMatchObject({ status: "stopped", stopReason: "errors" });
  });

  it("names why nothing ran, so a later backfill judges the trace", async () => {
    const { intent } = await executionOver({ isConfirmed: false });

    const [event] = await intent.handle(backfilled());

    expect(event).toMatchObject({
      data: { status: "skipped", reason: "organization_unconfirmed" },
    });
    expect(UNJUDGED_SKIP_REASONS).toContain("organization_unconfirmed");
  });

  it("is dropped once the evaluator got a new version", async () => {
    const { intent, judgeCalls } = await executionOver();
    const evaluator = { id: "evaluator-1", version: 4 };

    const command = backfilled({ microbatch: { variables: null, evaluator, parameters: {} } });
    expect(await intent.handle(command)).toEqual([]);

    expect(judgeCalls).not.toHaveBeenCalled();
  });

  it("is dropped once the evaluation was saved again", async () => {
    const { intent, judgeCalls, read } = await executionOver();

    const command = backfilled({ backfill: { id: BACKFILL, monitorRevision: 1 } });
    expect(await intent.handle(command)).toEqual([]);

    expect(judgeCalls).not.toHaveBeenCalled();
    expect(await read()).toMatchObject({ skipped: 1 });
  });

  /** @scenario "Backfill errors never pause the live evaluation" */
  it("counts no error toward the live evaluation, and stops after 50 in a row", async () => {
    const { intent, monitorErrorRates, read } = await executionOver({
      executionError: new Error("the judge failed"),
    });

    for (let index = 0; index < 49; index += 1) await intent.handle(backfilled());
    expect(await read()).toMatchObject({ status: "running", failed: 49 });
    await intent.handle(backfilled());

    expect(await read()).toMatchObject({
      status: "stopped",
      stopReason: "errors",
      stopDetail: expect.stringContaining("The evaluator failed on our side"),
      failed: 50,
    });
    expect(monitorErrorRates.observe).not.toHaveBeenCalled();
  });

  /** @scenario "A backfilled trace that cannot be read holds up no other" */
  it("is sent again on its own when its run fails before the judge, and counted once", async () => {
    const { intent, monitors, retries, read } = await executionOver();
    vi.spyOn(monitors, "getById").mockRejectedValueOnce(new Error("the database did not answer"));

    expect(await intent.handle(backfilled())).toEqual([]);

    const [retry] = retries.retryEvaluation.mock.calls.map(([input]) => input);
    expect(retry).toMatchObject({
      delayMs: 5_000,
      data: { attempt: 2, backfill: { id: BACKFILL } },
    });
    expect(await read()).toMatchObject({ judged: 0, skipped: 0, failed: 0 });

    await intent.handle(backfilled(retry?.data));
    expect(await read()).toMatchObject({ judged: 1, skipped: 0, failed: 0 });
  });

  /** @scenario "A backfilled trace that cannot be read holds up no other" */
  it("counts as failed after its last try, while a live trace is left to its queue", async () => {
    const { intent, monitors, retries, read } = await executionOver();
    vi.spyOn(monitors, "getById").mockRejectedValue(new Error("the database did not answer"));

    const events = await intent.handle(backfilled({ attempt: BACKFILL_MAX_ATTEMPTS }));

    expect(events).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({ status: "error", origin: "backfill" }),
      }),
    ]);
    expect(retries.retryEvaluation).not.toHaveBeenCalled();
    expect(await read()).toMatchObject({ failed: 1 });
    await expect(intent.handle(buildExecuteCommand())).rejects.toThrow(
      "the database did not answer",
    );
  });

  /** @scenario "A backfill waits in four groups of the queue and a live trace in its own" */
  it("waits in four groups per backfill, a live trace in its own", () => {
    const groupOf = (overrides: Partial<ExecuteEvaluationCommandData>) =>
      ExecuteEvaluationCommand.getAggregateId(buildExecuteCommand(overrides).data);
    const backfill = { id: BACKFILL, monitorRevision: 0 };
    const groups = new Set(
      Array.from({ length: 1_000 }, (_, index) =>
        groupOf({ traceId: `trace-${index}`, evaluationId: `eval-${index}`, backfill }),
      ),
    );

    expect(groups.size).toBe(4);
    expect(groupOf({ traceId: "trace-live", evaluationId: "eval-live" })).toBe("eval-live");
    expect(groupOf({ traceId: "trace-1", evaluationId: "eval-1", backfill, attempt: 2 })).toBe(
      groupOf({ traceId: "trace-1", evaluationId: "eval-1", backfill }),
    );
  });
});
