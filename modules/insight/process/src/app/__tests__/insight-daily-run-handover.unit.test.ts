/**
 * @vitest-environment node
 * A run handed on to a newer run, over the installed module: what it still records and files.
 * @see modules/insight/specs/insight-daily-run.feature
 */

import { LangWatchQLInvalidQueryError } from "@langwatch/analytics-contract";
import { createTenantId } from "@langwatch/eventing";
import {
  INSIGHT_DAILY_RUN_EVENT_TYPES,
  INSIGHT_DAILY_RUN_EXPIRY_MS,
  INSIGHT_DAILY_SCHEDULE_AGGREGATE_TYPE,
  insightRunSettledEventDataSchema,
  insightRunStartedEventDataSchema,
} from "@langwatch/insight-contract";
import {
  extractLangyTextFromParts,
  type LangyTurnSettlementWait,
  type LangyTurnSettlementWaitInput,
} from "@langwatch/langy-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  INSIGHT_DAILY_RUN_PROCESS_NAME,
  type InsightDailyRunState,
} from "../../eventing/insight-daily-run.process.ts";
import {
  answerWith,
  BOARD,
  COST_QUERY,
  finding,
  installDailyRuns,
  type InstalledDailyRuns,
  MEMBER,
  stampedParts,
} from "./insight-daily-run.fixture.ts";
import { PROJECT } from "./insight.fixture.ts";

const { RUN_REQUESTED, RUN_STARTED, RUN_SETTLED } = INSIGHT_DAILY_RUN_EVENT_TYPES;
const ONE_FINDING = answerWith([finding()]);
const NEWER_RUN = "run-newer";
/** What the wait answers once the run's deadline aborted it. */
const AT_DEADLINE: LangyTurnSettlementWait = { kind: "stopped" };
const LOST_SINCE = Date.UTC(2026, 9, 10, 9, 37);
const REPLACED_AT = LOST_SINCE + INSIGHT_DAILY_RUN_EXPIRY_MS;

type RunPayload = { runId: string; slot: number };

let daily: InstalledDailyRuns;

beforeEach(async () => {
  daily = await installDailyRuns();
});

afterEach(async () => {
  vi.useRealTimers();
  await daily.stop();
});

/** Asks for a run as an operator does, and answers the intent the schedule's process wrote. */
async function request(): Promise<RunPayload> {
  const { requestId } = await daily.app.requestDailyRun({
    projectId: PROJECT,
    userId: MEMBER,
    board: BOARD,
  });
  const intent = (await daily.intentsOf()).find(
    ({ payload }) => (payload as { runId?: string }).runId === requestId,
  );
  if (!intent) throw new Error(`The schedule wrote no intent for request ${requestId}`);
  return intent.payload as RunPayload;
}

/** Commits the schedule's process state over its instance, on the install's own store. */
async function commitState({
  stateOf,
}: {
  stateOf: (current: InsightDailyRunState) => unknown;
}): Promise<void> {
  const ref = {
    processName: INSIGHT_DAILY_RUN_PROCESS_NAME,
    projectId: PROJECT,
    processKey: daily.scheduleIdOf(),
  };
  const instance = await daily.processStore.findByRef<InsightDailyRunState>({ ref });
  if (!instance) throw new Error("The schedule has no process instance to commit over");
  await daily.processStore.commit({
    ref,
    tenantId: instance.tenantId,
    sourceEventId: null,
    expectedRevision: instance.revision,
    state: stateOf(instance.state),
    nextWakeAt: null,
    messages: [],
    now: instance.updatedAt,
  });
}

/** A newer run took the schedule over: its process waits on that run, as its handlers leave it. */
const takeOver = ({ slot }: { slot: number }) =>
  commitState({
    stateOf: (state) => ({ ...state, pendingRun: { runId: NEWER_RUN, since: slot, slot } }),
  });

/** A state that does not parse stands for a process store that cannot be read. */
const breakState = () => commitState({ stateOf: () => ({ pendingRun: "not a run" }) });

/** Langy's wait settled with the answer given, as its relay stamps it. */
function settledWith({
  input,
  answer,
}: {
  input: LangyTurnSettlementWaitInput;
  answer: string;
}): LangyTurnSettlementWait {
  const parts = stampedParts(answer);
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
}

/** The schedule's stored events of one type, oldest first, each parsed by its schema. */
async function eventDataOf<Data>({
  type,
  parse,
}: {
  type: string;
  parse: (data: unknown) => Data;
}): Promise<Data[]> {
  const events = await daily.eventStore.getEvents({
    aggregateId: daily.scheduleIdOf(),
    aggregateType: INSIGHT_DAILY_SCHEDULE_AGGREGATE_TYPE,
    context: { tenantId: createTenantId(PROJECT) },
  });
  return events.filter((event) => event.type === type).map(({ data }) => parse(data));
}

const insightsOf = () => daily.app.findInsights({ projectId: PROJECT, userId: MEMBER });

describe("given a newer run took the run over before it started its turn", () => {
  /** @scenario "A run handed on to a newer run before its turn records no start" */
  it("records neither its start nor its outcome, and stops its turn", async () => {
    const run = await request();
    await takeOver(run);

    await daily.carryOut(run);

    expect(await daily.runEventsOf()).toEqual([RUN_REQUESTED]);
    expect(daily.langy.stops).toEqual([expect.objectContaining({ turnId: "turn-1" })]);
  });
});

describe("given a newer run took the run over while its turn ran", () => {
  /** @scenario "A run handed on to a newer run before its outcome records no outcome" */
  it("records its start, and no outcome", async () => {
    const run = await request();
    daily.world.langy.settle = async () => {
      await takeOver(run);
      return AT_DEADLINE;
    };

    await daily.carryOut(run);

    expect(await daily.runEventsOf()).toEqual([RUN_REQUESTED, RUN_STARTED]);
    expect(await daily.outcomesOf()).toEqual([]);
  });
});

describe("given the schedule's process still waits on the run", () => {
  /** @scenario "A run the schedule still waits on records its start and its outcome" */
  it("records its start and its outcome", async () => {
    const run = await request();
    daily.world.langy.settle = async () => AT_DEADLINE;

    await daily.carryOut(run);

    expect(await daily.runEventsOf()).toEqual([RUN_REQUESTED, RUN_STARTED, RUN_SETTLED]);
    expect(await daily.outcomesOf()).toEqual([
      { runId: run.runId, outcome: "failed", reason: "timeout" },
    ]);
  });
});

describe("given the process store cannot be read when the run ends", () => {
  /** @scenario "A run whose schedule cannot be read still records its outcome" */
  it("still records the run's outcome as failed with the reason timeout", async () => {
    const run = await request();
    await breakState();
    daily.world.langy.settle = async () => AT_DEADLINE;

    await daily.carryOut(run);

    expect(await daily.outcomesOf()).toEqual([
      { runId: run.runId, outcome: "failed", reason: "timeout" },
    ]);
  });
});

describe("given a newer run took the run over before its answer was filed", () => {
  /** @scenario "A run handed on to a newer run during its turn files nothing" */
  it("files nothing and records no outcome", async () => {
    const run = await request();
    daily.world.langy.settle = async (input) => {
      await takeOver(run);
      return settledWith({ input, answer: ONE_FINDING });
    };

    await daily.carryOut(run);

    expect(await insightsOf()).toEqual([]);
    expect(await daily.runEventsOf()).toEqual([RUN_REQUESTED, RUN_STARTED]);
  });
});

describe("given the process store cannot be read before the run's answer is filed", () => {
  /** @scenario "A run that cannot tell whether it was handed on files nothing" */
  it("files nothing and records the run as failed with the reason error", async () => {
    const run = await request();
    daily.world.langy.settle = async (input) => {
      await breakState();
      return settledWith({ input, answer: ONE_FINDING });
    };

    await daily.carryOut(run);

    expect(await insightsOf()).toEqual([]);
    expect(await daily.outcomesOf()).toEqual([
      { runId: run.runId, outcome: "failed", reason: "error" },
    ]);
  });
});

describe("given a run that replaces a lost one", () => {
  let lost: RunPayload;
  let replacement: RunPayload;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(LOST_SINCE);
    lost = await request();
    // Requested once the lost run outlived a run's expiry, so the process hands it on.
    vi.setSystemTime(REPLACED_AT);
    replacement = await request();
    daily.world.langy.settle = async () => AT_DEADLINE;
  });

  it("records the lost run as timed out while the process waits on this run", async () => {
    await daily.carryOut(replacement);

    expect(await daily.outcomesOf()).toEqual([
      { runId: lost.runId, outcome: "failed", reason: "timeout" },
      { runId: replacement.runId, outcome: "failed", reason: "timeout" },
    ]);
  });

  it("records the lost run and this run each with its own start", async () => {
    await daily.carryOut(replacement);

    const starts = await eventDataOf({
      type: RUN_STARTED,
      parse: (data) => insightRunStartedEventDataSchema.parse(data),
    });
    const outcomes = await eventDataOf({
      type: RUN_SETTLED,
      parse: (data) => insightRunSettledEventDataSchema.parse(data),
    });
    expect(starts.map(({ runId, since }) => ({ runId, since }))).toEqual([
      { runId: replacement.runId, since: REPLACED_AT },
    ]);
    expect(outcomes.map(({ runId, since }) => ({ runId, since }))).toEqual([
      { runId: lost.runId, since: LOST_SINCE },
      { runId: replacement.runId, since: REPLACED_AT },
    ]);
  });

  /** @scenario "A replacement handed on records nothing for the run it replaced" */
  it("records nothing for the lost run once the process waits on another run", async () => {
    await takeOver(replacement);

    await daily.carryOut(replacement);

    expect(await daily.outcomesOf()).toEqual([]);
  });
});

describe("given a lost run that filed a card before it died", () => {
  /** @scenario "A replaced run is recorded with the cards it filed" */
  it("records it as timed out with that card, and not on the run that replaces it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(LOST_SINCE);
    daily.world.lwql.broken.set(COST_QUERY, new LangWatchQLInvalidQueryError());
    daily.world.langy.startError = new Error("pod lost");
    const lost = await request();
    await expect(daily.carryOut(lost)).rejects.toThrow("pod lost");
    vi.setSystemTime(REPLACED_AT);
    daily.world.langy.startError = null;
    daily.world.langy.settle = async () => AT_DEADLINE;
    const replacement = await request();

    await daily.carryOut(replacement);

    const outcomes = await eventDataOf({
      type: RUN_SETTLED,
      parse: (data) => insightRunSettledEventDataSchema.parse(data),
    });
    expect(outcomes).toMatchObject([
      { runId: lost.runId, outcome: "failed", reason: "timeout", filedCount: 1 },
      { runId: replacement.runId, outcome: "failed", reason: "timeout", filedCount: 0 },
    ]);
  });
});
