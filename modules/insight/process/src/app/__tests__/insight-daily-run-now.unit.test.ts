/**
 * @vitest-environment node
 * Run now over the installed module and its real pipeline: what it answers, and what it records.
 * @see modules/insight/specs/insight-daily-run.feature
 */

import { createTenantId } from "@langwatch/eventing";
import {
  INSIGHT_DAILY_RUN_EVENT_TYPES,
  INSIGHT_DAILY_RUN_EXPIRY_MS,
  INSIGHT_DAILY_SCHEDULE_AGGREGATE_TYPE,
  insightRunRequestedEventDataSchema,
} from "@langwatch/insight-contract";
import { extractLangyTextFromParts, type LangyTurnSettlementWait } from "@langwatch/langy-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  answerWith,
  BOARD,
  installDailyRuns,
  type InstalledDailyRuns,
  MEMBER,
  stampedParts,
} from "./insight-daily-run.fixture.ts";
import { PROJECT } from "./insight.fixture.ts";

const { RUN_REQUESTED } = INSIGHT_DAILY_RUN_EVENT_TYPES;
const ON = {
  projectId: PROJECT,
  userId: MEMBER,
  board: BOARD,
  hour: 9,
  timezone: "UTC",
  maxInsights: 3,
} as const;
const RUN_NOW = { projectId: PROJECT, userId: MEMBER, board: BOARD, maxInsights: 3 } as const;

let daily: InstalledDailyRuns;

beforeEach(async () => {
  daily = await installDailyRuns();
  await daily.app.configureDailyRun(ON);
});

afterEach(async () => {
  vi.useRealTimers();
  await daily.stop();
});

/** Every run request the schedule's stream holds, oldest first, with when it was recorded. */
async function requestsOf() {
  const events = await daily.eventStore.getEvents({
    aggregateId: daily.scheduleIdOf(),
    aggregateType: INSIGHT_DAILY_SCHEDULE_AGGREGATE_TYPE,
    context: { tenantId: createTenantId(PROJECT) },
  });
  return events
    .filter((event) => event.type === RUN_REQUESTED)
    .map(({ data, occurredAt }) => ({
      ...insightRunRequestedEventDataSchema.parse(data),
      occurredAt,
    }));
}

const settingOf = () =>
  daily.app.getDailyRunSetting({ projectId: PROJECT, userId: MEMBER, board: BOARD });

/** A Langy turn that waits to settle until the test lets it, with an answer that finds nothing. */
function heldTurn() {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  daily.world.langy.settle = async (input): Promise<LangyTurnSettlementWait> => {
    await released;
    const parts = stampedParts(answerWith([]));
    return {
      kind: "settled",
      settlement: {
        succeeded: true,
        outcome: "completed",
        text: extractLangyTextFromParts(parts),
        messageId: `message-of-${input.turnId}`,
        parts,
        error: null,
      },
    };
  };
  return { release };
}

/** Carries out the run the schedule's process wrote for a request, as the outbox does. */
async function carryOutRequest(requestId: string) {
  const intent = (await daily.intentsOf()).find(
    ({ payload }) => (payload as { runId?: string }).runId === requestId,
  );
  if (!intent) throw new Error(`The schedule wrote no intent for request ${requestId}`);
  return daily.carryOut(intent.payload);
}

/** The member's Run now, its run started and held in Langy's turn until the test settles it. */
async function startHeldRunNow() {
  const { release } = heldTurn();
  const { requestId } = await daily.app.runDailyRunNow(RUN_NOW);
  const running = carryOutRequest(requestId);
  await vi.waitFor(async () =>
    expect(await settingOf()).toMatchObject({ runInFlight: { runId: requestId } }),
  );
  const settle = async () => {
    release();
    await running;
  };
  return { requestId, settle };
}

describe("given a member's board that is on, with a run in flight", () => {
  let run: Awaited<ReturnType<typeof startHeldRunNow>>;

  beforeEach(async () => {
    run = await startHeldRunNow();
  });

  afterEach(() => run.settle());

  describe("when they choose Run now", () => {
    /** @scenario "Run now on a board whose run is already going follows that run" */
    it("answers the id of the run in flight, and records no new request", async () => {
      expect(await daily.app.runDailyRunNow(RUN_NOW)).toEqual({
        requestId: run.requestId,
        requestedAt: expect.any(Number),
      });
      expect((await requestsOf()).map(({ requestId }) => requestId)).toEqual([run.requestId]);
    });
  });
});

describe("given a member's board that is on, whose run in flight is lost", () => {
  let run: Awaited<ReturnType<typeof startHeldRunNow>>;

  beforeEach(async () => {
    run = await startHeldRunNow();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + INSIGHT_DAILY_RUN_EXPIRY_MS);
  });

  afterEach(() => run.settle());

  describe("when they choose Run now", () => {
    it("records a request, and answers its id and the time it was recorded at", async () => {
      const { requestId, requestedAt } = await daily.app.runDailyRunNow(RUN_NOW);

      expect(requestId).not.toBe(run.requestId);
      expect(
        (await requestsOf()).map(({ requestId, occurredAt }) => ({ requestId, occurredAt })),
      ).toEqual([
        { requestId: run.requestId, occurredAt: expect.any(Number) },
        { requestId, occurredAt: requestedAt },
      ]);
    });
  });
});

describe("given a member's board that is on, with a maximum of 3 insights", () => {
  describe("when they choose Run now with another maximum", () => {
    /** @scenario "Run now asks for the run the schedule would start, with the schedule's own maximum" */
    it("records the request, and the run it starts, with the schedule's maximum", async () => {
      await daily.app.runDailyRunNow({ ...RUN_NOW, maxInsights: 10 });

      expect((await requestsOf()).map(({ maxInsights }) => maxInsights)).toEqual([3]);
      expect(
        (await daily.intentsOf()).map(
          ({ payload }) => (payload as { maxInsights?: number }).maxInsights,
        ),
      ).toEqual([3]);
    });
  });
});

describe("given a member's board that is on, with writing notes", () => {
  describe("when they choose Run now, and change their notes before the run is carried out", () => {
    /** @scenario "A run takes its notes from what started it" */
    it("records the request, and the run it starts, with the notes it was asked with", async () => {
      // A setting is keyed by its instant: each change gets its own.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 1_000);
      await daily.app.configureDailyRun({ ...ON, instructions: "Shorter." });

      await daily.app.runDailyRunNow(RUN_NOW);
      vi.setSystemTime(Date.now() + 1_000);
      await daily.app.configureDailyRun({ ...ON, instructions: "Longer." });

      expect((await requestsOf()).map(({ instructions }) => instructions)).toEqual(["Shorter."]);
      expect(
        (await daily.intentsOf()).map(
          ({ payload }) => (payload as { instructions?: string }).instructions,
        ),
      ).toEqual(["Shorter."]);
    });
  });
});
