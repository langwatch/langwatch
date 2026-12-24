/**
 * @vitest-environment node
 * The run's own deadline (config, 25 minutes by default), here a few milliseconds over a turn
 * that never settles; the outcome of a turn with no finding, by whether its queries ran; and
 * each end's filed count while the store lags, holds an earlier attempt's cards or is unreadable.
 * @see modules/insight/specs/insight-daily-run.feature
 * @see modules/insight/specs/insight-daily-run-hardening.feature
 */

import type { AnalyticsApi } from "@langwatch/analytics-contract";
import { InMemoryProcessStore } from "@langwatch/eventing";
import type { InsightEntry, InsightRunSettledEventData } from "@langwatch/insight-contract";
import type { LangyApi, LangyJsonObject, LangyMessagePart } from "@langwatch/langy-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { INITIAL_INSIGHT_DAILY_RUN_STATE } from "../../eventing/insight-daily-run.process.ts";
import type { InsightRepository } from "../../repositories/insight.repository.ts";
import { boardCheckInsightId, runInsightId } from "../../rules/insight-daily-run.rules.ts";
import type { InsightBoardCheckService } from "../insight-board-check.service.ts";
import type { InsightCommandsService } from "../insight-commands.service.ts";
import type { InsightDailyRunCommandsService } from "../insight-daily-run-commands.service.ts";
import { InsightDailyRunMetricsService } from "../insight-daily-run-metrics.service.ts";
import { InsightDailyRunService } from "../insight-daily-run.service.ts";
import type { InsightRolloutService } from "../insight-rollout.service.ts";
import type { InsightRunGateService } from "../insight-run-gate.service.ts";
import type { InsightRunQueryService } from "../insight-run-query.service.ts";

const BOARD = { kind: "dashboard", id: "dashboard-1", name: "Costs" } as const;
const RUN = {
  projectId: "project-1",
  scheduleId: "schedule-1",
  userId: "user-1",
  board: BOARD,
  maxInsights: 3 as const,
  runId: "run-1",
  slot: Date.UTC(2026, 9, 10, 9, 37),
  isFinalAttempt: false,
};

type Langy = Pick<
  LangyApi,
  | "startUnattendedTurn"
  | "awaitTurnSettlement"
  | "stopTurn"
  | "findRunConversationIds"
  | "findTurnKeyIds"
>;
type QueryRecord = Pick<AnalyticsApi, "countLangyKeyQueries">;

/** A turn that never settles: the wait ends only when the caller's signal does. */
const neverSettles: Langy["awaitTurnSettlement"] = ({ signal }) =>
  new Promise((resolve) => {
    signal.addEventListener("abort", () => resolve({ kind: "stopped" }), { once: true });
  });

const cardWith = (findings: LangyJsonObject[]): LangyMessagePart => ({
  type: "langy-card",
  blockId: "daily-insights",
  kind: "insights",
  provenance: "derived",
  card: { kind: "insights", blockId: "daily-insights", findings },
});

const settledWith = (
  parts: LangyMessagePart[],
  ended: { endedAt?: number } = {},
): Langy["awaitTurnSettlement"] => {
  return async () => ({
    kind: "settled",
    settlement: {
      succeeded: true,
      outcome: "completed",
      text: "",
      messageId: "message-1",
      parts,
      error: null,
      ...ended,
    },
  });
};

/** A turn that answered an insights card with these findings. */
const answers = (...findings: LangyJsonObject[]) => settledWith([cardWith(findings)]);

/** A turn that made one shell call and answered an insights card with no findings. */
const settlesEmptyAfter = (
  query: LangyMessagePart,
  ended: { endedAt?: number } = {},
): Langy["awaitTurnSettlement"] => {
  const queried: LangyMessagePart = {
    type: "tool-bash",
    toolCallId: "call-1",
    input: { command: 'langwatch query "SELECT 1" --format json' },
    ...query,
  };
  return settledWith([queried, cardWith([])], ended);
};

type Filed = Parameters<InsightCommandsService["fileInsight"]>[0];

function harness({
  stopTurn,
  awaitTurnSettlement = neverSettles,
  findTurnKeyIds = async ({ projectId }) => [`key-${projectId}`],
  countLangyKeyQueries = async () => ({ tried: 0, failed: 0, unconfirmed: 0 }),
  findForReader = async () => [],
  checkCardIds = [],
  hasAccess = () => true,
  filingFails = () => false,
}: Partial<Pick<Langy, "stopTurn" | "awaitTurnSettlement" | "findTurnKeyIds">> &
  Partial<QueryRecord> &
  Partial<Pick<InsightRepository, "findForReader">> & {
    /** What the board check answers this attempt filed. */
    checkCardIds?: string[];
    hasAccess?: () => boolean;
    filingFails?: (input: Filed) => boolean;
  } = {}) {
  const started: string[] = [];
  const settled: InsightRunSettledEventData[] = [];
  const turnedOff: string[] = [];
  const stopped: unknown[] = [];
  const filed: Filed[] = [];
  const renewed: string[] = [];
  const service = InsightDailyRunService.create({
    gate: createApiFixture<Pick<InsightRunGateService, "check">>({
      check: async () => {
        if (!hasAccess()) return { ok: false, reason: "no_access" };
        return {
          ok: true,
          board: { id: BOARD.id, name: BOARD.name },
          widgets: [{ id: "widget-cost", name: "Cost per day", queries: [] }],
          hasReceivedTraces: true,
          readsOwnProjectOnly: true,
        };
      },
    }),
    boardCheck: createApiFixture<Pick<InsightBoardCheckService, "check">>({
      check: async () => checkCardIds,
    }),
    langy: createApiFixture<Langy>({
      findRunConversationIds: async () => [],
      startUnattendedTurn: async () => ({ conversationId: "conversation-1", turnId: "turn-1" }),
      awaitTurnSettlement,
      findTurnKeyIds,
      stopTurn:
        stopTurn ??
        (async (input) => {
          stopped.push(input);
        }),
    }),
    insights: createApiFixture<Pick<InsightRepository, "findForReader">>({
      findForReader,
    }),
    traces: createApiFixture<Pick<AnalyticsApi, "findLastOccurredAt">>({
      findLastOccurredAt: async ({ since }) => [since],
    }),
    queryRecord: createApiFixture<QueryRecord>({ countLangyKeyQueries }),
    metrics: InsightDailyRunMetricsService.create(),
    rollout: createApiFixture<Pick<InsightRolloutService, "isActionsEnabled">>({
      isActionsEnabled: async () => true,
    }),
    queries: createApiFixture<Pick<InsightRunQueryService, "keepValid">>({
      keepValid: async ({ findings }) => [...findings],
    }),
    insightCommands: createApiFixture<Pick<InsightCommandsService, "fileInsight" | "renewInsight">>(
      {
        fileInsight: async (input) => {
          if (filingFails(input)) throw new Error("the queue is down");
          filed.push(input);
        },
        renewInsight: async ({ insightId }) => void renewed.push(insightId),
      },
    ),
    runCommands: createApiFixture<
      Pick<InsightDailyRunCommandsService, "recordRunStarted" | "settleRun" | "turnOffSchedule">
    >({
      recordRunStarted: async ({ runId }) => void started.push(runId),
      settleRun: async ({ tenantId: _tenantId, occurredAt: _occurredAt, ...data }) => {
        settled.push(data);
      },
      turnOffSchedule: async ({ scheduleId }) => void turnedOff.push(scheduleId),
    }),
    turnDeadlineMs: 20,
  });
  return { service, started, settled, turnedOff, stopped, filed, renewed };
}

describe("given Langy's turn outlasts the run's deadline", () => {
  /** @scenario "A turn that does not finish in time is stopped and recorded as failed" */
  it("stops the turn and records the run as failed with the reason timeout", async () => {
    const { service, settled, stopped, filed } = harness();

    await service.run(RUN);

    expect(stopped).toEqual([
      {
        projectId: "project-1",
        userId: "user-1",
        conversationId: "conversation-1",
        turnId: "turn-1",
      },
    ]);
    expect(settled).toEqual([
      {
        scheduleId: "schedule-1",
        userId: "user-1",
        board: BOARD,
        runId: "run-1",
        slot: RUN.slot,
        outcome: "failed",
        reason: "timeout",
        filedCount: 0,
        renewedCount: 0,
        conversationId: "conversation-1",
        idLayout: "v2",
      },
    ]);
    expect(filed).toEqual([]);
  });

  /** @scenario "A new run's outcome records the v2 key layout" */
  it("names the v2 key layout on the outcome it records", async () => {
    const { service, settled } = harness();

    await service.run(RUN);

    expect(settled.map(({ idLayout }) => idLayout)).toEqual(["v2"]);
  });

  it("records the outcome even when the turn cannot be stopped", async () => {
    const { service, settled } = harness({
      stopTurn: async () => {
        throw new Error("the worker is gone");
      },
    });

    await service.run(RUN);

    expect(settled).toEqual([expect.objectContaining({ outcome: "failed", reason: "timeout" })]);
  });
});

type Counts = { tried: number; failed: number; unconfirmed: number };

/**
 * A record of queries started in batches, each at `at` or, without one, at the read's `until`:
 * it answers the batches the asked window holds, both ends included, and keeps what it was asked.
 */
const recordOf = (...batches: (Counts & { at?: number })[]) => {
  const asked: Parameters<QueryRecord["countLangyKeyQueries"]>[0][] = [];
  const countLangyKeyQueries: QueryRecord["countLangyKeyQueries"] = async (input) => {
    asked.push(input);
    const { from, until } = input;
    const within = batches.filter(({ at = until }) => at >= from && at <= until);
    return within.reduce<Counts>(
      (sum, batch) => ({
        tried: sum.tried + batch.tried,
        failed: sum.failed + batch.failed,
        unconfirmed: sum.unconfirmed + batch.unconfirmed,
      }),
      { tried: 0, failed: 0, unconfirmed: 0 },
    );
  };
  return { asked, countLangyKeyQueries };
};
const QUERY_RAN = { state: "output-available", output: '{"rows": []}' };

describe("given Langy's turn settled with no finding", () => {
  /** @scenario "A run whose every query failed is recorded as failed, not as nothing" */
  it("records the run as failed with bad_output when its every recorded query failed", async () => {
    const { service, settled, filed } = harness({
      awaitTurnSettlement: settlesEmptyAfter(QUERY_RAN),
      ...recordOf({ tried: 2, failed: 2, unconfirmed: 0 }),
    });

    await service.run(RUN);

    expect(settled).toEqual([
      expect.objectContaining({
        outcome: "failed",
        reason: "bad_output",
        filedCount: 0,
        conversationId: "conversation-1",
      }),
    ]);
    expect(filed).toEqual([]);
  });

  /** @scenario "A quiet day whose queries ran is recorded as nothing" */
  it("records the run as nothing with the record's counts, read for its turn's keys", async () => {
    const record = recordOf({ tried: 3, failed: 1, unconfirmed: 1 });
    const before = Date.now();
    const { service, settled } = harness({
      awaitTurnSettlement: settlesEmptyAfter(QUERY_RAN),
      ...record,
    });

    const since = RUN.slot + 60_000;

    await service.run({ ...RUN, since });

    expect(settled).toEqual([
      expect.objectContaining({
        outcome: "nothing",
        reason: null,
        queries: { tried: 3, failed: 1, unconfirmed: 1 },
      }),
    ]);
    expect(record.asked).toEqual([
      { apiKeyIds: ["key-project-1"], from: since, until: expect.any(Number) },
    ]);
    expect(record.asked[0]!.until).toBeGreaterThanOrEqual(before);
  });

  /** @scenario "A quiet day whose queries ran is recorded as nothing" */
  it("reads the record from the run's slot when the run carries no start", async () => {
    const record = recordOf({ tried: 1, failed: 0, unconfirmed: 0 });
    const { service } = harness({ awaitTurnSettlement: settlesEmptyAfter(QUERY_RAN), ...record });

    await service.run(RUN);

    expect(record.asked[0]!.from).toBe(RUN.slot);
  });

  /** @scenario "A run whose record cannot be read couldn't confirm its queries" */
  it.each([
    ["its turn's keys", { findTurnKeyIds: async () => Promise.reject(new Error("redis down")) }],
    ["the record", { countLangyKeyQueries: async () => Promise.reject(new Error("redis down")) }],
  ])(
    "records the run as nothing, its queries unconfirmed, when %s cannot be read",
    async (_what, fault) => {
      const { service, settled } = harness({
        awaitTurnSettlement: settlesEmptyAfter(QUERY_RAN),
        ...fault,
      });

      await service.run(RUN);

      expect(settled).toEqual([
        expect.objectContaining({
          outcome: "nothing",
          queries: { tried: 0, failed: 0, unconfirmed: 0, isTriedUnknown: true },
        }),
      ]);
    },
  );

  /** @scenario "Two runs at the same time keep their own query counts" */
  it("counts each project's own turn when two runs settle at once", async () => {
    const counts: Record<string, { tried: number; failed: number; unconfirmed: number }> = {
      "key-project-a": { tried: 2, failed: 2, unconfirmed: 0 },
      "key-project-b": { tried: 1, failed: 0, unconfirmed: 1 },
    };
    const { service, settled } = harness({
      awaitTurnSettlement: settlesEmptyAfter(QUERY_RAN),
      countLangyKeyQueries: async ({ apiKeyIds }) => counts[apiKeyIds[0]!]!,
    });

    await Promise.all([
      service.run({ ...RUN, projectId: "project-a", runId: "run-a" }),
      service.run({ ...RUN, projectId: "project-b", runId: "run-b" }),
    ]);

    expect(settled).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ runId: "run-a", outcome: "failed", reason: "bad_output" }),
        expect.objectContaining({
          runId: "run-b",
          outcome: "nothing",
          queries: { tried: 1, failed: 0, unconfirmed: 1 },
        }),
      ]),
    );
  });

  /** @scenario "A retried run counts its queries once" */
  it("records the same counts when a retry settles the same turn", async () => {
    const { service, settled } = harness({
      awaitTurnSettlement: settlesEmptyAfter(QUERY_RAN),
      ...recordOf({ tried: 2, failed: 1, unconfirmed: 0 }),
    });

    await service.run(RUN);
    await service.run(RUN);

    const queries = { tried: 2, failed: 1, unconfirmed: 0 };
    expect(settled).toEqual([
      expect.objectContaining({ queries }),
      expect.objectContaining({ queries }),
    ]);
  });

  /** @scenario "A retried run counts its queries once" */
  it("leaves out a later turn's queries when a retry reads the record after the turn settled", async () => {
    const endedAt = RUN.slot + 10 * 60_000;
    const record = recordOf(
      { at: endedAt - 60_000, tried: 1, failed: 0, unconfirmed: 0 },
      { at: endedAt + 60_000, tried: 2, failed: 2, unconfirmed: 0 },
    );
    const { service, settled } = harness({
      awaitTurnSettlement: settlesEmptyAfter(QUERY_RAN, { endedAt }),
      ...record,
    });

    await service.run(RUN);

    expect(record.asked.map(({ until }) => until)).toEqual([endedAt]);
    expect(settled).toEqual([
      expect.objectContaining({
        outcome: "nothing",
        queries: { tried: 1, failed: 0, unconfirmed: 0 },
      }),
    ]);
  });
});

const REF = { scheduleId: RUN.scheduleId, runId: RUN.runId };
const CHECK_KEY = "board-check:no-traffic";
const finding = (title: string, rest: LangyJsonObject = {}) => ({
  title,
  body: "Cost rose from 41 to 96 dollars.",
  tone: "bad",
  ...rest,
});

/** An insight on the run's board as the store reads it. */
const stored = (overrides: Partial<InsightEntry>): InsightEntry => ({
  id: "insight-1",
  title: "Checkout cost doubled",
  body: "Cost on checkout doubled.",
  tone: "bad",
  topic: null,
  validDays: 7,
  lwql: null,
  replay: null,
  source: null,
  turnSource: null,
  board: { id: BOARD.id, name: BOARD.name, widget: null },
  filedVia: "run",
  audience: "person",
  ownerUserId: RUN.userId,
  filedByUserId: null,
  findingKey: null,
  actions: [],
  draft: null,
  filedAt: RUN.slot,
  renewedAt: null,
  seenAt: null,
  archivedAt: null,
  keptAt: null,
  postponedUntil: null,
  ...overrides,
});
/** What an earlier attempt of the run filed: a finding, and a card of its board check. */
const FILED_BEFORE = [
  stored({ id: runInsightId({ ...REF, position: 0 }) }),
  stored({ id: boardCheckInsightId({ ...REF, key: CHECK_KEY }), findingKey: CHECK_KEY }),
];

describe("given filing Langy's third finding fails on the run's last attempt", () => {
  const LAST = { ...RUN, isFinalAttempt: true };
  const filingFails = ({ title }: Filed) => title === "Third";

  /** @scenario "A run that fails part of the way counts the cards it filed" */
  it("counts the two it filed, though the store holds neither yet", async () => {
    const { service, settled } = harness({
      awaitTurnSettlement: answers(finding("First"), finding("Second"), finding("Third")),
      filingFails,
    });

    await expect(service.run(LAST)).rejects.toThrow("the queue is down");

    expect(settled).toEqual([
      expect.objectContaining({ outcome: "failed", reason: "error", filedCount: 2 }),
    ]);
    expect(settled[0]).not.toHaveProperty("isFiledCountUnknown");
  });

  /** @scenario "A run that fails part of the way counts the cards it filed" */
  it("does not count one it only renewed", async () => {
    const earlier = stored({ id: "insight-earlier", filedAt: RUN.slot - 86_400_000 });
    const { service, settled, renewed } = harness({
      findForReader: async () => [earlier],
      awaitTurnSettlement: answers(
        finding("First", { renews: earlier.id }),
        finding("Second"),
        finding("Third"),
      ),
      filingFails,
    });

    await expect(service.run(LAST)).rejects.toThrow("the queue is down");

    expect(renewed).toEqual([earlier.id]);
    expect(settled).toEqual([expect.objectContaining({ outcome: "failed", filedCount: 1 })]);
  });

  /** @scenario "A run that fails before it files anything says nothing was filed" */
  it("counts none when filing failed at the first", async () => {
    const { service, settled } = harness({
      awaitTurnSettlement: answers(finding("First")),
      filingFails: () => true,
    });

    await expect(service.run(LAST)).rejects.toThrow("the queue is down");

    expect(settled).toEqual([expect.objectContaining({ outcome: "failed", filedCount: 0 })]);
    expect(settled[0]).not.toHaveProperty("isFiledCountUnknown");
  });
});

describe("given an earlier attempt of the run filed a finding and a card of its board check", () => {
  const findForReader = async () => FILED_BEFORE;

  /** @scenario "A retry counts the cards an earlier attempt filed" */
  it("counts both when the retry is refused by its first checks", async () => {
    const { service, settled } = harness({ findForReader, hasAccess: () => false });

    await service.run(RUN);

    expect(settled).toEqual([
      expect.objectContaining({ outcome: "skipped", reason: "no_access", filedCount: 2 }),
    ]);
  });

  /** @scenario "A retry counts the cards an earlier attempt filed" */
  it("counts both when the retry's board check answers none and Langy finds nothing", async () => {
    const { service, settled } = harness({
      findForReader,
      checkCardIds: [],
      awaitTurnSettlement: answers(),
    });

    await service.run(RUN);

    expect(settled).toEqual([
      expect.objectContaining({ outcome: "filed", reason: null, filedCount: 2 }),
    ]);
  });

  /** @scenario "A retry counts the cards an earlier attempt filed" */
  it("counts each once when the retry files them again", async () => {
    const { service, settled } = harness({
      findForReader,
      checkCardIds: [boardCheckInsightId({ ...REF, key: CHECK_KEY })],
      awaitTurnSettlement: answers(finding("First"), finding("Second")),
    });

    await service.run(RUN);

    expect(settled).toEqual([expect.objectContaining({ outcome: "filed", filedCount: 3 })]);
  });
});

describe("given a newer run takes the run over while its cards are counted", () => {
  /** @scenario "A run handed on to a newer run before its outcome records no outcome" */
  it("records its start, no outcome, and leaves the schedule on", async () => {
    let isTurnOver = false;
    let pendingRunId = RUN.runId;
    const { service, started, settled, turnedOff } = harness({
      awaitTurnSettlement: async (input) => {
        isTurnOver = true;
        return answers()(input);
      },
      // Access lost during the turn: a seventh skipped day, which would turn the schedule off.
      hasAccess: () => !isTurnOver,
      // After the turn, the count is this run's only read of the stored cards.
      findForReader: async () => {
        if (isTurnOver) pendingRunId = "run-2";
        return [];
      },
    });
    service.connect(
      Object.assign(InMemoryProcessStore.createForTesting(), {
        findByRef: async () => ({
          state: {
            ...INITIAL_INSIGHT_DAILY_RUN_STATE,
            pendingRun: { runId: pendingRunId, since: RUN.slot },
          },
        }),
      }),
    );

    await service.run({ ...RUN, skippedDaysBefore: 6 });

    expect(pendingRunId).toBe("run-2");
    expect(started).toEqual([RUN.runId]);
    expect(settled).toEqual([]);
    expect(turnedOff).toEqual([]);
  });
});

describe("given the store cannot be read", () => {
  const findForReader = async () => {
    throw new Error("the store is down");
  };

  /** @scenario "A run whose filed cards cannot be read makes no claim about their number" */
  it("marks the count of a refused run as unknown", async () => {
    const { service, settled } = harness({ findForReader, hasAccess: () => false });

    await service.run(RUN);

    expect(settled).toEqual([
      expect.objectContaining({ outcome: "skipped", filedCount: 0, isFiledCountUnknown: true }),
    ]);
  });

  /** @scenario "A run whose filed cards cannot be read makes no claim about their number" */
  it("marks the count of the run it replaces as unknown", async () => {
    const { service, settled } = harness({ findForReader, hasAccess: () => false });

    await service.run({ ...RUN, supersedes: { runId: "run-0", slot: RUN.slot - 1 } });

    expect(settled[0]).toMatchObject({
      runId: "run-0",
      outcome: "failed",
      reason: "timeout",
      isFiledCountUnknown: true,
    });
  });

  /** @scenario "A run whose filed cards cannot be read makes no claim about their number" */
  it("counts only the cards it is sure of when filing fails on its last attempt", async () => {
    let isStoreDown = false;
    const { service, settled } = harness({
      findForReader: async () => (isStoreDown ? findForReader() : []),
      awaitTurnSettlement: answers(finding("First"), finding("Second"), finding("Third")),
      filingFails: ({ title }) => {
        isStoreDown = title === "Third";
        return isStoreDown;
      },
    });

    await expect(service.run({ ...RUN, isFinalAttempt: true })).rejects.toThrow(
      "the queue is down",
    );

    expect(settled).toEqual([
      expect.objectContaining({
        outcome: "failed",
        reason: "error",
        filedCount: 2,
        isFiledCountUnknown: true,
      }),
    ]);
  });
});
