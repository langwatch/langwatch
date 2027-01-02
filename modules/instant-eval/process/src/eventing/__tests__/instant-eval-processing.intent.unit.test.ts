/**
 * A run's three steps fail like this: an attempt below the cap is rethrown for
 * the outbox to retry; the last records the failure (a page's own, or the run's
 * for a plan or finish) and retires the message; a lost write never costs a page.
 * @see modules/instant-eval/specs/instant-eval-pipeline.feature
 */

import type { IntentContext } from "@langwatch/eventing";
import { HandledError } from "@langwatch/handled-error";
import {
  InstantEvalGatewayBudgetExceededError,
  InstantEvalQueryInvalidError,
  InstantEvalRunNotFoundError,
  InstantEvalRunNotVisibleError,
} from "@langwatch/instant-eval-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  INSTANT_EVAL_STALL_THRESHOLD_MS,
  type InstantEvalProcessState,
} from "../instant-eval-processing-data.process.ts";
import {
  handleInstantEvalPageJudged,
  instantEvalWake,
} from "../instant-eval-processing-evolution.process.ts";
import {
  createInstantEvalBillLatePageHandler,
  createInstantEvalFinishHandler,
  createInstantEvalJudgePageHandler,
  createInstantEvalPlanHandler,
  type InstantEvalDispatchDeps,
  type InstantEvalOutcomeCommands,
  type InstantEvalPageOutcome,
  type InstantEvalPlan,
  type InstantEvalRunExecutor,
  type InstantEvalSpend,
} from "../instant-eval-processing.intent.ts";
import {
  context,
  deliverFinishAfterOneBlink,
  running,
  view,
} from "./instant-eval-process.fixtures.ts";

/** A handled refusal the outbox will not retry, shaped like the hosted judge being unreachable. */
class UnreachableRefusal extends HandledError {
  constructor() {
    super("connect_unreachable", "LangWatch-hosted services were not reached", {
      httpStatus: 503,
      fault: "customer",
    });
  }
}

const RUN_ID = "instanteval_1";
const PROJECT_ID = "project-1";
const NOW = 1_758_000_000_000;

/** The pipeline's write surface, recording every command it was sent. */
class RecordingCommands implements InstantEvalOutcomeCommands {
  readonly planned: Record<string, unknown>[] = [];
  readonly pages: Record<string, unknown>[] = [];
  readonly finishes: Record<string, unknown>[] = [];
  readonly latePages: Record<string, unknown>[] = [];
  readonly pageFailures: Record<string, unknown>[] = [];

  constructor(private readonly failsWith?: Error) {}

  async recordPlanned(args: Record<string, unknown>): Promise<unknown> {
    if (this.failsWith) throw this.failsWith;
    this.planned.push(args);

    return undefined;
  }

  async recordPageJudged(args: Record<string, unknown>): Promise<unknown> {
    if (this.failsWith) throw this.failsWith;
    this.pages.push(args);

    return undefined;
  }

  async recordFinished(args: Record<string, unknown>): Promise<unknown> {
    if (this.failsWith) throw this.failsWith;
    this.finishes.push(args);

    return undefined;
  }

  async recordLatePageBilled(args: Record<string, unknown>): Promise<unknown> {
    if (this.failsWith) throw this.failsWith;
    this.latePages.push(args);

    return undefined;
  }

  async recordSpendBesideBilled(): Promise<unknown> {
    throw new Error("no intent records spend beside a run; the spend service does");
  }

  async recordPageFailed(args: Record<string, unknown>): Promise<unknown> {
    if (this.failsWith) throw this.failsWith;
    this.pageFailures.push(args);

    return undefined;
  }
}

/** Every write lands except the page failure itself. */
class PageFailureLostCommands extends RecordingCommands {
  override async recordPageFailed(): Promise<unknown> {
    throw new Error("bus is away");
  }
}

/** The first send of a judged page reports a failure, which its record may have survived. */
class FirstPageSendFailsCommands extends RecordingCommands {
  sends = 0;

  constructor(private readonly isFirstLanded: boolean) {
    super();
  }

  override async recordPageJudged(args: Record<string, unknown>): Promise<unknown> {
    this.sends += 1;
    if (this.sends > 1) return super.recordPageJudged(args);
    if (this.isFirstLanded) await super.recordPageJudged(args);
    throw new Error("bus is away");
  }
}

/** The run's steps, each answering one fixed outcome or raising one error. */
class ScriptedExecutor implements InstantEvalRunExecutor {
  constructor(private readonly raises?: Error) {}

  async plan(): Promise<InstantEvalPlan> {
    if (this.raises) throw this.raises;

    return { total: 1_200, pageSize: 500, isCapped: false, keyColumns: ["ThreadId"] };
  }

  readonly deadlines: (number | null | undefined)[] = [];

  async judgePage(input: { deadlineAt?: number | null }): Promise<InstantEvalPageOutcome> {
    this.deadlines.push(input.deadlineAt);
    if (this.raises) throw this.raises;

    return {
      rows: 500,
      matched: 12,
      matchedByQuestion: { annoyed: 12 },
      failed: 1,
      skipped: 0,
      inputTokens: 900,
      outputTokens: 30,
      requests: 500,
      costNanoUsd: 0,
      routedInputTokens: 0,
      cursor: "t1000",
      cursorSpanId: null,
      hasNextPage: true,
    };
  }

  readonly finished: Parameters<InstantEvalRunExecutor["finish"]>[0][] = [];

  async finish(input: Parameters<InstantEvalRunExecutor["finish"]>[0]): Promise<InstantEvalSpend> {
    this.finished.push(input);
    if (this.raises) throw this.raises;

    return { costUsd: 0.000021, priceUsd: 0.0000273 };
  }

  async billLatePage(): Promise<InstantEvalSpend> {
    if (this.raises) throw this.raises;

    return { costUsd: 0.000005, priceUsd: 0.0000065 };
  }
}

function deps({
  raises,
  commands = new RecordingCommands(),
}: {
  raises?: Error;
  commands?: RecordingCommands;
} = {}): { deps: InstantEvalDispatchDeps; commands: RecordingCommands } {
  return {
    deps: {
      executor: new ScriptedExecutor(raises),
      commands: () => commands,
      clock: () => NOW,
      wait: async () => undefined,
    },
    commands,
  };
}

function intentContext(attempt: number): IntentContext {
  return {
    processName: "instantEval",
    projectId: PROJECT_ID,
    processKey: RUN_ID,
    tenantId: PROJECT_ID,
    messageKey: `plan:${RUN_ID}`,
    attempt,
  };
}

const PLAN_PAYLOAD = { runId: RUN_ID, projectId: PROJECT_ID };
const PAGE_PAYLOAD = {
  runId: RUN_ID,
  projectId: PROJECT_ID,
  page: 2,
  afterTraceId: "t500",
  afterSpanId: null,
  pageSize: 500,
  remaining: 700,
  keyColumns: ["ThreadId"],
};
const FINISH_PAYLOAD = {
  runId: RUN_ID,
  projectId: PROJECT_ID,
  outcome: "finished" as const,
  errorCode: null,
  inputTokens: 2_000,
  requests: 1_000,
  costNanoUsd: 0,
  routedInputTokens: 0,
  outputTokens: 0,
};

describe("given a step that succeeds", () => {
  describe("when the plan lands", () => {
    it("records what the key pass found", async () => {
      const { deps: dispatch, commands } = deps();

      await createInstantEvalPlanHandler(dispatch)(PLAN_PAYLOAD, intentContext(1));

      expect(commands.planned[0]).toMatchObject({
        tenantId: PROJECT_ID,
        runId: RUN_ID,
        total: 1_200,
        pageSize: 500,
        keyColumns: ["ThreadId"],
      });
    });
  });

  describe("when a page is judged", () => {
    it("records the counts and the cursor the page ended on", async () => {
      const { deps: dispatch, commands } = deps();

      await createInstantEvalJudgePageHandler(dispatch)(PAGE_PAYLOAD, intentContext(1));

      expect(commands.pages[0]).toMatchObject({
        page: 2,
        rows: 500,
        matched: 12,
        cursor: "t1000",
        hasNextPage: true,
      });
    });
  });

  describe("when a page's judgements reported output tokens", () => {
    /** @scenario "A run's or a query's spend record keeps the output tokens its judgements reported" */
    it("records them with the page, and the finish hands the run's sum to the spend", async () => {
      const executor = new ScriptedExecutor();
      const { deps: dispatch, commands } = deps();

      await createInstantEvalJudgePageHandler({ ...dispatch, executor })(
        PAGE_PAYLOAD,
        intentContext(1),
      );
      await createInstantEvalFinishHandler({ ...dispatch, executor })(
        { ...FINISH_PAYLOAD, outputTokens: 90 },
        intentContext(1),
      );

      expect(commands.pages[0]).toMatchObject({ inputTokens: 900, outputTokens: 30 });
      expect(executor.finished[0]).toMatchObject({ inputTokens: 2_000, outputTokens: 90 });
    });
  });

  describe("when the delivery carries its lease", () => {
    it("bounds the page by the instant the lease lapses", async () => {
      const executor = new ScriptedExecutor();
      const { deps: dispatch } = deps();

      await createInstantEvalJudgePageHandler({ ...dispatch, executor })(PAGE_PAYLOAD, {
        ...intentContext(1),
        leaseExpiresAt: NOW + 45_000,
      });

      expect(executor.deadlines).toEqual([NOW + 45_000]);
    });
  });

  describe("when the run finishes", () => {
    /** @scenario "A finished run reports its spend once" */
    it("records the outcome with what the run cost", async () => {
      const { deps: dispatch, commands } = deps();

      await createInstantEvalFinishHandler(dispatch)(FINISH_PAYLOAD, intentContext(1));

      expect(commands.finishes).toEqual([
        {
          tenantId: PROJECT_ID,
          occurredAt: NOW,
          runId: RUN_ID,
          outcome: "finished",
          errorCode: null,
          inputTokens: 2_000,
          requests: 1_000,
          costNanoUsd: 0,
          costUsd: 0.000021,
          priceUsd: 0.0000273,
        },
      ]);
    });
  });
});

describe("given a page whose run already reads as stalled", () => {
  describe("when the page comes back", () => {
    /** @scenario "A page of a run that already reads as stalled judges nothing" */
    it("records a page failure with the stalled reason, never a judged page that ends the run", async () => {
      const commands = new RecordingCommands();
      const executor = new ScriptedExecutor();
      executor.judgePage = async () => ({
        rows: 0,
        matched: 0,
        matchedByQuestion: {},
        failed: 0,
        skipped: 0,
        inputTokens: 0,
        requests: 0,
        costNanoUsd: 0,
        routedInputTokens: 0,
        outputTokens: 0,
        cursor: null,
        cursorSpanId: null,
        hasNextPage: false,
        stalled: true,
      });

      await createInstantEvalJudgePageHandler({
        executor,
        commands: () => commands,
        clock: () => NOW,
      })(PAGE_PAYLOAD, intentContext(1));

      expect(commands.pages).toEqual([]);
      expect(commands.pageFailures).toEqual([
        expect.objectContaining({ page: 2, errorCode: "instant_eval_stalled" }),
      ]);
    });
  });
});

describe("given a step that fails", () => {
  describe("when attempts remain", () => {
    it("rethrows so the outbox delivers it again", async () => {
      const { deps: dispatch, commands } = deps({ raises: new Error("clickhouse is away") });

      await expect(
        createInstantEvalJudgePageHandler(dispatch)(PAGE_PAYLOAD, intentContext(1)),
      ).rejects.toThrow("clickhouse is away");
      expect(commands.finishes).toEqual([]);
    });
  });

  describe("when the outbox will not retry the refusal", () => {
    /** @scenario "A step failing with a refusal the outbox will not retry records the page's failure on that attempt" */
    it("fails the page on the first attempt instead of rethrowing", async () => {
      const { deps: dispatch, commands } = deps({
        raises: new UnreachableRefusal(),
      });

      await createInstantEvalJudgePageHandler(dispatch)(PAGE_PAYLOAD, intentContext(1));

      expect(commands.pageFailures[0]).toMatchObject({ errorCode: "connect_unreachable" });
      expect(commands.finishes).toEqual([]);
    });

    /** @scenario "A run stopped by a budget between pages bills the pages judged before it" */
    it("records the budget stop as the page's failure, never as an unbilled finish", async () => {
      const { deps: dispatch, commands } = deps({
        raises: new InstantEvalGatewayBudgetExceededError({
          budgetId: "budget-1",
          scope: "project",
          window: "month",
          limitUsd: 10,
          spentUsd: 10,
        }),
      });

      await createInstantEvalJudgePageHandler(dispatch)(PAGE_PAYLOAD, intentContext(1));

      expect(commands.pageFailures).toEqual([
        {
          tenantId: PROJECT_ID,
          occurredAt: NOW,
          runId: RUN_ID,
          page: 2,
          errorCode: "instant_eval_gateway_budget_exceeded",
        },
      ]);
      expect(commands.finishes).toEqual([]);
    });
  });

  describe("when it was the final attempt", () => {
    /** @scenario "A run whose page fails on its last attempt bills the pages it judged" */
    it("records the page's failure for the run to finish and bill, rather than handing the message back", async () => {
      const { deps: dispatch, commands } = deps({ raises: new Error("clickhouse is away") });

      await createInstantEvalJudgePageHandler(dispatch)(PAGE_PAYLOAD, intentContext(3));

      expect(commands.pageFailures).toEqual([
        {
          tenantId: PROJECT_ID,
          occurredAt: NOW,
          runId: RUN_ID,
          page: 2,
          errorCode: "internal_error",
        },
      ]);
      // The page knows only itself; a finish written here would bill the judged pages at zero.
      expect(commands.finishes).toEqual([]);
    });

    /** @scenario "A run whose page fails on its last attempt bills the pages it judged" */
    it("leaves a failure it cannot record to the stall wake, rather than finishing the run unbilled", async () => {
      const commands = new PageFailureLostCommands();
      const { deps: dispatch } = deps({ raises: new Error("clickhouse is away"), commands });

      await expect(
        createInstantEvalJudgePageHandler(dispatch)(PAGE_PAYLOAD, intentContext(3)),
      ).resolves.toBeUndefined();
      expect(commands.finishes).toEqual([]);
    });

    it("still fails a plan that could not run straight away, as it judged nothing", async () => {
      const { deps: dispatch, commands } = deps({ raises: new Error("clickhouse is away") });

      await createInstantEvalPlanHandler(dispatch)(PLAN_PAYLOAD, intentContext(3));

      expect(commands.finishes[0]).toMatchObject({
        outcome: "failed",
        errorCode: "internal_error",
        inputTokens: 0,
      });
      expect(commands.pageFailures).toEqual([]);
    });

    it("carries a handled refusal's own code onto the run", async () => {
      const { deps: dispatch, commands } = deps({
        raises: new InstantEvalQueryInvalidError({ reason: "the statement cannot be run" }),
      });

      await createInstantEvalPlanHandler(dispatch)(PLAN_PAYLOAD, intentContext(3));

      expect(commands.finishes[0]).toMatchObject({
        outcome: "failed",
        errorCode: "instant_eval_query_invalid",
      });
    });

    it("keeps the spend a failing finish already knew about", async () => {
      const { deps: dispatch, commands } = deps({ raises: new Error("the ledger is away") });

      await createInstantEvalFinishHandler(dispatch)(FINISH_PAYLOAD, intentContext(3));

      expect(commands.finishes[0]).toMatchObject({
        outcome: "failed",
        inputTokens: 2_000,
        requests: 1_000,
      });
    });
  });
});

describe("given a judged page whose record cannot be written", () => {
  describe("when the command fails", () => {
    /** @scenario "A redelivered page writes the same judgements rather than doubling them" */
    it("returns rather than throwing, because a retry would judge the page again", async () => {
      const { deps: dispatch } = deps({
        commands: new RecordingCommands(new Error("bus is away")),
      });

      await expect(
        createInstantEvalJudgePageHandler(dispatch)(PAGE_PAYLOAD, intentContext(1)),
      ).resolves.toBeUndefined();
    });
  });

  describe("when a later send lands", () => {
    /** @scenario "A judged page whose record fails once is sent again and charged once" */
    it.each([
      { first: "was lost", isFirstLanded: false },
      { first: "landed all the same", isFirstLanded: true },
    ])(
      "judges once and finishes counting the page once, when the first send $first",
      async ({ isFirstLanded }) => {
        const commands = new FirstPageSendFailsCommands(isFirstLanded);
        const executor = new ScriptedExecutor();
        const { deps: dispatch } = deps({ commands });

        await createInstantEvalJudgePageHandler({ ...dispatch, executor })(
          PAGE_PAYLOAD,
          intentContext(1),
        );

        const { ctx, emitted } = context();
        let state: InstantEvalProcessState = { ...running, remaining: 500 };
        for (const recorded of commands.pages) {
          ({ state } = handleInstantEvalPageJudged(state, view(recorded), ctx));
        }

        expect(executor.deadlines).toHaveLength(1);
        expect(commands.sends).toBe(2);
        expect(emitted).toHaveLength(1);
        expect(emitted[0]).toMatchObject({
          intentType: "finish",
          payload: {
            outcome: "finished",
            inputTokens: running.inputTokens + 900,
            requests: running.requests + 500,
          },
        });
      },
    );
  });

  describe("when every send fails", () => {
    /** @scenario "A judged page whose record never sends is logged with its spend and fails the run" */
    it("logs what the page spent once, and the stall fails the run billing the earlier pages", async () => {
      const logger = { error: vi.fn() };
      const executor = new ScriptedExecutor();
      const waits: number[] = [];
      const { deps: dispatch } = deps({
        commands: new RecordingCommands(new Error("bus is away")),
      });

      await createInstantEvalJudgePageHandler({
        ...dispatch,
        executor,
        logger,
        wait: async (ms: number) => waits.push(ms),
      })(PAGE_PAYLOAD, intentContext(1));

      expect(executor.deadlines).toHaveLength(1);
      expect(waits).toEqual([1_000, 2_000, 4_000, 8_000]);
      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({
          runId: RUN_ID,
          page: 2,
          rows: 500,
          inputTokens: 900,
          outputTokens: 30,
          requests: 500,
          costNanoUsd: 0,
        }),
        expect.stringContaining("not billed"),
      );

      const { ctx, emitted } = context(NOW + INSTANT_EVAL_STALL_THRESHOLD_MS);
      instantEvalWake(running, ctx);
      expect(emitted).toEqual([
        expect.objectContaining({
          intentType: "finish",
          payload: expect.objectContaining({
            outcome: "failed",
            errorCode: "instant_eval_stalled",
            inputTokens: running.inputTokens,
            requests: running.requests,
          }),
        }),
      ]);
    });
  });
});

describe("given a routed page that reported after its run finished", () => {
  const LATE_PAYLOAD = {
    runId: RUN_ID,
    projectId: PROJECT_ID,
    page: 3,
    inputTokens: 0,
    requests: 4,
    costNanoUsd: 5000,
    routedInputTokens: 0,
    outputTokens: 0,
  };

  describe("when it is billed", () => {
    /** @scenario "A routed page that reports after its run finished is billed on its own" */
    it("records the page's cost and price, so the finished row adds them", async () => {
      const { deps: dispatch, commands } = deps();

      await createInstantEvalBillLatePageHandler(dispatch)(LATE_PAYLOAD, intentContext(1));

      expect(commands.latePages).toEqual([
        {
          tenantId: PROJECT_ID,
          occurredAt: NOW,
          runId: RUN_ID,
          page: 3,
          inputTokens: 0,
          requests: 4,
          costNanoUsd: 5000,
          routedInputTokens: 0,
          costUsd: 0.000005,
          priceUsd: 0.0000065,
        },
      ]);
      expect(commands.finishes).toEqual([]);
    });
  });

  describe("when its spend cannot be recorded", () => {
    /** @scenario "A routed page that reports after its run finished is billed on its own" */
    it("rethrows while attempts remain, so the outbox retries the bill", async () => {
      const { deps: dispatch } = deps({ raises: new Error("the judge is away") });

      await expect(
        createInstantEvalBillLatePageHandler(dispatch)(LATE_PAYLOAD, intentContext(1)),
      ).rejects.toThrow("the judge is away");
    });

    /** @scenario "A routed page that reports after its run finished is billed on its own" */
    it("never fails the finished run on the final attempt", async () => {
      const { deps: dispatch, commands } = deps({ raises: new Error("the judge is away") });

      await createInstantEvalBillLatePageHandler(dispatch)(LATE_PAYLOAD, intentContext(3));

      expect(commands.finishes).toEqual([]);
      expect(commands.latePages).toEqual([]);
    });
  });

  describe("when its spend is written but the run row update fails", () => {
    /** @scenario "A held late page is billed even when its run's finish never lands" */
    it("rethrows while attempts remain, so the row gets another chance to match the spend", async () => {
      const { deps: dispatch } = deps({
        commands: new RecordingCommands(new Error("bus is away")),
      });

      await expect(
        createInstantEvalBillLatePageHandler(dispatch)(LATE_PAYLOAD, intentContext(1)),
      ).rejects.toThrow("bus is away");
    });

    /** @scenario "A held late page is billed even when its run's finish never lands" */
    it("logs the page's amounts at error on the final attempt", async () => {
      const logger = { error: vi.fn() };
      const { deps: dispatch } = deps({
        commands: new RecordingCommands(new Error("bus is away")),
      });

      await createInstantEvalBillLatePageHandler({ ...dispatch, logger })(
        LATE_PAYLOAD,
        intentContext(3),
      );

      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ page: 3, costNanoUsd: 5000, priceUsd: 0.0000065 }),
        expect.stringContaining("could not be added to the run row"),
      );
    });
  });

  describe("when its run's finish never landed and the hold ran out", () => {
    /** @scenario "A held late page is billed even when its run's finish never lands" */
    it("logs the held page's amounts at error and still bills it", async () => {
      const logger = { error: vi.fn() };
      const { deps: dispatch, commands } = deps();

      await createInstantEvalBillLatePageHandler({ ...dispatch, logger })(
        { ...LATE_PAYLOAD, isFinishMissing: true },
        intentContext(1),
      );

      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ runId: RUN_ID, page: 3, costNanoUsd: 5000, requests: 4 }),
        expect.stringContaining("finish never landed"),
      );
      expect(commands.latePages).toEqual([
        expect.objectContaining({ page: 3, costUsd: 0.000005, priceUsd: 0.0000065 }),
      ]);
    });
  });
});

/**
 * A run row the replica has not caught up on: plan and judgePage miss it a
 * set number of times, then answer as ScriptedExecutor does. Any other step
 * fails by name.
 */
function laggingExecutor({ misses }: { misses: number }): InstantEvalRunExecutor {
  const scripted = new ScriptedExecutor();
  let remaining = misses;
  const missWhileLagging = (): void => {
    if (remaining <= 0) return;
    remaining -= 1;
    throw new InstantEvalRunNotVisibleError({ runId: RUN_ID });
  };

  return createApiFixture<InstantEvalRunExecutor>(
    {
      plan: async () => {
        missWhileLagging();

        return scripted.plan();
      },
      judgePage: async (input) => {
        missWhileLagging();

        return scripted.judgePage(input);
      },
    },
    "executor",
  );
}

/** More misses than any attempt count, so the step never finds the row. */
const ALWAYS_MISSES = Number.POSITIVE_INFINITY;

function laggingDeps(misses: number): {
  deps: InstantEvalDispatchDeps;
  commands: RecordingCommands;
} {
  const commands = new RecordingCommands();

  return {
    deps: { executor: laggingExecutor({ misses }), commands: () => commands, clock: () => NOW },
    commands,
  };
}

describe("given a step whose run row is not visible yet", () => {
  const plan = (dispatch: InstantEvalDispatchDeps, attempt: number) =>
    createInstantEvalPlanHandler(dispatch)(PLAN_PAYLOAD, intentContext(attempt));
  const page = (dispatch: InstantEvalDispatchDeps, attempt: number) =>
    createInstantEvalJudgePageHandler(dispatch)(PAGE_PAYLOAD, intentContext(attempt));

  describe("when the plan misses on the first attempt", () => {
    let dispatch: InstantEvalDispatchDeps;
    let commands: RecordingCommands;
    let outcome: Promise<unknown>;

    beforeEach(() => {
      ({ deps: dispatch, commands } = laggingDeps(1));
      outcome = plan(dispatch, 1).catch((error: unknown) => error);
    });

    /** @scenario "A step whose run row is not visible yet is retried rather than failed" */
    it("rethrows so the outbox delivers it again", async () => {
      expect(await outcome).toBeInstanceOf(InstantEvalRunNotVisibleError);
    });

    /** @scenario "A step whose run row is not visible yet is retried rather than failed" */
    it("records no finish for the run", async () => {
      await outcome;

      expect(commands.finishes).toEqual([]);
    });
  });

  describe("when the judge-page step misses on the first attempt", () => {
    let dispatch: InstantEvalDispatchDeps;
    let commands: RecordingCommands;
    let outcome: Promise<unknown>;

    beforeEach(() => {
      ({ deps: dispatch, commands } = laggingDeps(1));
      outcome = page(dispatch, 1).catch((error: unknown) => error);
    });

    /** @scenario "A step whose run row is not visible yet is retried rather than failed" */
    it("rethrows so the outbox delivers it again", async () => {
      expect(await outcome).toBeInstanceOf(InstantEvalRunNotVisibleError);
    });

    /** @scenario "A step whose run row is not visible yet is retried rather than failed" */
    it("records no page failure", async () => {
      await outcome;

      expect(commands.pageFailures).toEqual([]);
    });
  });

  describe("when the plan finds the row on the second attempt", () => {
    let commands: RecordingCommands;

    beforeEach(async () => {
      let dispatch: InstantEvalDispatchDeps;
      ({ deps: dispatch, commands } = laggingDeps(1));
      await plan(dispatch, 1).catch(() => undefined);
      await plan(dispatch, 2);
    });

    /** @scenario "A plan whose run row appears on a retry plans the run" */
    it("records the plan once", () => {
      expect(commands.planned).toHaveLength(1);
    });

    /** @scenario "A plan whose run row appears on a retry plans the run" */
    it("does not fail the run", () => {
      expect(commands.finishes).toEqual([]);
    });
  });

  describe("when the judge-page step finds the row on the second attempt", () => {
    let commands: RecordingCommands;

    beforeEach(async () => {
      let dispatch: InstantEvalDispatchDeps;
      ({ deps: dispatch, commands } = laggingDeps(1));
      await page(dispatch, 1).catch(() => undefined);
      await page(dispatch, 2);
    });

    /** @scenario "A judged page whose run row appears on a retry is judged" */
    it("records the page as judged", () => {
      expect(commands.pages).toHaveLength(1);
    });

    /** @scenario "A judged page whose run row appears on a retry is judged" */
    it("records no page failure", () => {
      expect(commands.pageFailures).toEqual([]);
    });
  });

  describe("when the plan still misses on the last attempt", () => {
    let commands: RecordingCommands;
    let outcome: Promise<unknown>;

    beforeEach(() => {
      let dispatch: InstantEvalDispatchDeps;
      ({ deps: dispatch, commands } = laggingDeps(ALWAYS_MISSES));
      outcome = plan(dispatch, 3).then(
        () => "resolved",
        () => "rejected",
      );
    });

    /** @scenario "A plan whose run row never appears fails the run on the last attempt" */
    it("fails the run with instant_eval_not_found", async () => {
      await outcome;

      expect(commands.finishes[0]).toMatchObject({
        outcome: "failed",
        errorCode: "instant_eval_not_found",
      });
    });

    /** @scenario "A plan whose run row never appears fails the run on the last attempt" */
    it("resolves so the outbox does not redeliver", async () => {
      expect(await outcome).toBe("resolved");
    });
  });

  describe("when the judge-page step still misses on the last attempt", () => {
    let commands: RecordingCommands;
    let outcome: Promise<unknown>;

    beforeEach(() => {
      let dispatch: InstantEvalDispatchDeps;
      ({ deps: dispatch, commands } = laggingDeps(ALWAYS_MISSES));
      outcome = page(dispatch, 3).then(
        () => "resolved",
        () => "rejected",
      );
    });

    /** @scenario "A judged page whose run row never appears fails the page on the last attempt" */
    it("records the page's failure with instant_eval_not_found", async () => {
      await outcome;

      expect(commands.pageFailures[0]).toMatchObject({ errorCode: "instant_eval_not_found" });
    });

    /** @scenario "A judged page whose run row never appears fails the page on the last attempt" */
    it("resolves so the outbox does not redeliver", async () => {
      expect(await outcome).toBe("resolved");
    });
  });
});

describe("given a plan refused by a customer-fault run-not-found error", () => {
  describe("when it fails on the first attempt", () => {
    /** @scenario "A customer-fault refusal is still not retried" */
    it("fails the run on that attempt instead of rethrowing", async () => {
      const { deps: dispatch, commands } = deps({
        raises: new InstantEvalRunNotFoundError({ runId: RUN_ID }),
      });

      await createInstantEvalPlanHandler(dispatch)(PLAN_PAYLOAD, intentContext(1));

      expect(commands.finishes[0]).toMatchObject({
        outcome: "failed",
        errorCode: "instant_eval_not_found",
      });
    });
  });
});

describe("given a finish whose outcome cannot be recorded", () => {
  describe("when attempts remain", () => {
    /** @scenario "A finish whose outcome cannot be recorded is retried while attempts remain" */
    it("rethrows so the outbox delivers the finish again", async () => {
      const { deps: dispatch } = deps({
        commands: new RecordingCommands(new Error("bus is away")),
      });

      await expect(
        createInstantEvalFinishHandler(dispatch)(FINISH_PAYLOAD, intentContext(1)),
      ).rejects.toThrow("bus is away");
    });
  });

  describe("when it was the final attempt", () => {
    /** @scenario "A finish whose outcome cannot be recorded stops retrying on the last attempt" */
    it("resolves so the outbox does not redeliver", async () => {
      const commands = new RecordingCommands(new Error("bus is away"));
      const { deps: dispatch } = deps({ commands });

      await expect(
        createInstantEvalFinishHandler(dispatch)(FINISH_PAYLOAD, intentContext(3)),
      ).resolves.toBeUndefined();
      expect(commands.finishes).toEqual([]);
    });

    /** @scenario "A finish whose outcome cannot be recorded stops retrying on the last attempt" */
    it("logs once that the outcome was not recorded and the run may stay running", async () => {
      const logger = { error: vi.fn() };
      const { deps: dispatch } = deps({
        commands: new RecordingCommands(new Error("bus is away")),
      });

      await createInstantEvalFinishHandler({ ...dispatch, logger })(
        FINISH_PAYLOAD,
        intentContext(3),
      );

      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ runId: RUN_ID, error: new Error("bus is away") }),
        expect.stringMatching(/not recorded.*may stay RUNNING/),
      );
    });
  });

  describe("when the outbox will not retry the refusal", () => {
    /** @scenario "A finish whose outcome is refused in a way the outbox will not retry is not rethrown" */
    it("resolves on the first attempt instead of rethrowing", async () => {
      const { deps: dispatch } = deps({
        commands: new RecordingCommands(new UnreachableRefusal()),
      });

      await expect(
        createInstantEvalFinishHandler(dispatch)(FINISH_PAYLOAD, intentContext(1)),
      ).resolves.toBeUndefined();
    });
  });

  describe("when the finish is delivered again", () => {
    /** @scenario "A retried finish asks for the same spend row and records the outcome once" */
    it("asks the executor for the same finish input both times", async () => {
      // The executor derives the request id from runId, so equal input is the same spend row.
      const { finishInputs } = await deliverFinishAfterOneBlink({
        payload: FINISH_PAYLOAD,
        intentContext,
      });

      expect(finishInputs).toHaveLength(2);
      expect(finishInputs[1]).toEqual(finishInputs[0]);
    });

    /** @scenario "A retried finish asks for the same spend row and records the outcome once" */
    it("writes the outcome twice across the deliveries", async () => {
      const { recordCalls } = await deliverFinishAfterOneBlink({
        payload: FINISH_PAYLOAD,
        intentContext,
      });

      expect(recordCalls).toBe(2);
    });

    /** @scenario "A retried finish asks for the same spend row and records the outcome once" */
    it("records the outcome once", async () => {
      const { recorded } = await deliverFinishAfterOneBlink({
        payload: FINISH_PAYLOAD,
        intentContext,
      });

      expect(recorded).toHaveLength(1);
    });
  });
});
