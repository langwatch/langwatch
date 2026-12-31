/** @see modules/evaluation/specs/online-evaluation-backfill.feature */
import { ONLINE_EVALUATION_BACKFILL_MAX_JUDGED } from "@langwatch/evaluation-contract";
import { describe, expect, it } from "vitest";

import {
  backfillHarness,
  conversationMonitor,
  DAY_MS,
  EVALUATOR_VERSION,
  MEMBER,
  microbatchMonitor,
  MINUTE_MS,
  MONITOR,
  NOW,
  PROJECT,
  storedTraces,
  traceMonitor,
} from "./evaluation-backfill.fixtures.ts";

const WEEK_AGO = NOW - 7 * DAY_MS;
const NOTHING = { checked: 0, matched: 0, alreadyJudged: 0, sent: 0 };

describe("a backfill's run", () => {
  /** @scenario "The job walks the traces from the newest to the oldest, one page at a time" */
  it("reads each day newest first, waits between pages, and is done once all settled", async () => {
    const today = storedTraces({ count: 3 });
    const older = [3, 6].map((days, index) => ({
      traceId: `trace-${10 + index}`,
      occurredAt: NOW - days * DAY_MS,
      conversationId: null,
      isBlockedWithoutOutput: false,
    }));
    const tooOld = { ...older[0]!, traceId: "trace-99", occurredAt: WEEK_AGO - 1 };
    const harness = backfillHarness({ traces: [tooOld, ...older, ...today] });
    await harness.start(WEEK_AGO);

    await harness.run();

    expect(harness.sent.map((item) => item.traceId)).toEqual([
      "trace-0",
      "trace-1",
      "trace-2",
      "trace-10",
      "trace-11",
    ]);
    expect(harness.listed.every(({ limit }) => limit === 500 || limit === 1)).toBe(true);
    expect(harness.waits.length).toBeGreaterThan(0);
    expect(harness.waits.every((ms) => ms === 1_000)).toBe(true);
    expect(await harness.read()).toMatchObject({ status: "running", readAll: true, sent: 5 });

    await harness.settleAll();
    await harness.run();

    expect(await harness.read()).toMatchObject({ status: "done", stopReason: null, judged: 5 });
  });

  it("goes on within a day whose page was full", async () => {
    const harness = backfillHarness({
      traces: storedTraces({ count: 1_200 }),
      matches: () => false,
    });
    await harness.start(WEEK_AGO);

    await harness.run();

    expect(await harness.read()).toMatchObject({ readAll: true, checked: 1_200, sent: 0 });
  });

  /** @scenario "Only traces with no result from this version are sent" */
  it("sends what this version has no result for", async () => {
    const harness = backfillHarness({
      traces: storedTraces({ count: 4 }),
      judged: [
        { traceId: "trace-0", atVersion: true, atOtherVersion: true },
        // An error is no result, so the repository names no row for trace-1.
        { traceId: "trace-2", atVersion: false, atOtherVersion: true },
      ],
    });
    await harness.start(WEEK_AGO);

    await harness.run();

    expect(harness.sent.map((item) => item.traceId)).toEqual(["trace-1", "trace-2", "trace-3"]);
    expect(await harness.read()).toMatchObject({ matched: 4, alreadyJudged: 1, sent: 3 });
  });

  /** @scenario "A trace whose query needs its variables is sent with them" */
  it("sends a match with the variables its row selected", async () => {
    const harness = backfillHarness({
      monitor: microbatchMonitor(),
      traces: storedTraces({ count: 5 }),
      maxRowRead: 2,
    });
    await harness.start(WEEK_AGO);

    await harness.run();

    expect(harness.sent).toHaveLength(5);
    expect(harness.sent[0]).toMatchObject({
      tenantId: PROJECT,
      evaluatorId: MONITOR,
      traceId: "trace-0",
      occurredAt: NOW - 60 * MINUTE_MS,
      microbatch: {
        variables: { question: "question of trace-0" },
        evaluator: { id: "evaluator-test", version: EVALUATOR_VERSION },
      },
    });
  });

  it("leaves out a trace too large to read alone", async () => {
    const harness = backfillHarness({
      monitor: microbatchMonitor(),
      traces: storedTraces({ count: 2 }),
      maxRowRead: 0,
    });
    await harness.start(WEEK_AGO);

    await harness.run();

    expect(harness.sent).toEqual([]);
    expect(await harness.read()).toMatchObject({ matched: 2, sent: 0, readAll: true });
  });

  /** @scenario "A conversation is judged once, on its last trace" */
  it("sends one item per conversation, on its last trace", async () => {
    const harness = backfillHarness({
      monitor: conversationMonitor(),
      traces: storedTraces({ count: 3, conversationId: "thread-1" }),
    });
    await harness.start(WEEK_AGO);

    await harness.run();

    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0]).toMatchObject({ traceId: "trace-0", threadId: "thread-1" });
  });

  /** @scenario "A conversation spread over days is matched once, on its last trace" */
  it("does not match a conversation again on a trace of an older day", async () => {
    const harness = backfillHarness({
      monitor: conversationMonitor(),
      traces: storedTraces({ count: 3, everyMs: 2 * DAY_MS, conversationId: "thread-1" }),
    });
    await harness.start(WEEK_AGO);

    await harness.run();

    expect(harness.sent.map((item) => item.traceId)).toEqual(["trace-0"]);
    expect(await harness.read()).toMatchObject({ checked: 3, matched: 1, sent: 1 });
  });

  /** @scenario "The next page waits until the judge caught up" */
  it("reads no page while 100 sent traces are open", async () => {
    const harness = backfillHarness({ traces: storedTraces({ count: 5 }) });
    await harness.start(WEEK_AGO);
    await harness.backfills.advance({
      ...(await harness.read()),
      cursor: { occurredAt: NOW - MINUTE_MS, traceId: "" },
      page: { ...NOTHING, sent: 100 },
      nowMs: NOW,
    });

    await harness.run();

    expect(harness.listed).toEqual([]);
  });

  /** @scenario "A job that a deploy cut goes on where it stood" */
  it("reads the same page again under the same ids after a stop", async () => {
    const harness = backfillHarness({ traces: storedTraces({ count: 3 }) });
    await harness.start(WEEK_AGO);
    harness.state.failsSend = true;
    await harness.run();
    expect(await harness.read()).toMatchObject({ status: "running", cursor: null, sent: 0 });

    harness.state.failsSend = false;
    await harness.run();
    const first = harness.sent.map((item) => item.evaluationId);
    const again = backfillHarness({ traces: storedTraces({ count: 3 }) });
    await again.backfills.create({ ...(await harness.read()) });
    await again.run();

    expect(new Set(first).size).toBe(3);
    expect(again.sent.map((item) => item.evaluationId)).toEqual(first);
  });

  /** @scenario "A backfill at the row limit stops and says so" */
  it("ends at the row limit once everything settled", async () => {
    const harness = backfillHarness({ traces: storedTraces({ count: 5 }) });
    await harness.start(WEEK_AGO);
    await harness.backfills.advance({
      ...(await harness.read()),
      cursor: { occurredAt: NOW - MINUTE_MS, traceId: "" },
      page: { ...NOTHING, sent: ONLINE_EVALUATION_BACKFILL_MAX_JUDGED },
      nowMs: NOW,
    });

    await harness.run();
    expect(harness.listed).toEqual([]);
    expect(await harness.read()).toMatchObject({ status: "running" });

    await harness.settleAll();
    await harness.run();
    expect(await harness.read()).toMatchObject({ status: "done", stopReason: "limit" });
  });

  /** @scenario "A later backfill goes on past the traces judged before" */
  it("sends the older traces after checking more than a million judged ones", async () => {
    const harness = backfillHarness({ traces: storedTraces({ count: 3 }) });
    await harness.start(WEEK_AGO);
    await harness.backfills.advance({
      ...(await harness.read()),
      cursor: { occurredAt: NOW - 30 * MINUTE_MS, traceId: "" },
      page: { ...NOTHING, checked: 1_500_000, matched: 1_500_000, alreadyJudged: 1_500_000 },
      nowMs: NOW,
    });

    await harness.run();

    expect(harness.sent).toHaveLength(3);
    expect(await harness.read()).toMatchObject({ readAll: true, checked: 1_500_003, sent: 3 });
  });

  /** @scenario "Traces that never settle do not hold a backfill open" */
  it("is done 45 minutes after the last trace settled", async () => {
    const harness = backfillHarness({ traces: storedTraces({ count: 2 }) });
    await harness.start(WEEK_AGO);
    await harness.run();
    harness.state.now = NOW + 45 * MINUTE_MS;

    await harness.run();

    expect(await harness.read()).toMatchObject({ status: "done", stopReason: null, sent: 2 });
  });

  /** @scenario "A backfill that reads and settles nothing for 45 minutes stops" */
  it("stops when nothing moved for 45 minutes with traces left to read", async () => {
    const harness = backfillHarness({ traces: storedTraces({ count: 2 }) });
    await harness.start(WEEK_AGO);
    harness.state.spentBudgets = ["backfill"];
    await harness.run();
    harness.state.now = NOW + 45 * MINUTE_MS;

    await harness.run();

    expect(await harness.read()).toMatchObject({ status: "stopped", stopReason: "stalled" });
  });

  /** @scenario "A backfill goes on after a rollback of over 45 minutes" */
  it("goes on where it stood when no worker ran it for hours, and still stops if stuck", async () => {
    const harness = backfillHarness({ traces: storedTraces({ count: 2 }) });
    await harness.start(WEEK_AGO);
    harness.state.now = NOW + 180 * MINUTE_MS;
    harness.restartWorker();

    harness.state.spentBudgets = ["backfill"];
    await harness.run();
    expect(await harness.read()).toMatchObject({ status: "running", sent: 0 });
    harness.state.spentBudgets = [];
    await harness.run();
    expect(await harness.read()).toMatchObject({ status: "running", sent: 2 });

    const stuck = backfillHarness({ traces: storedTraces({ count: 2 }) });
    await stuck.start(WEEK_AGO);
    stuck.state.spentBudgets = ["backfill"];
    stuck.state.now = NOW + 180 * MINUTE_MS;
    stuck.restartWorker();
    stuck.state.now += 45 * MINUTE_MS;
    await stuck.run();
    expect(await stuck.read()).toMatchObject({ status: "stopped", stopReason: "stalled" });
  });

  /** @scenario "A backfill stops when its evaluation changes" */
  it.each([
    ["changed", traceMonitor({ updatedAt: new Date(NOW) })],
    ["off", traceMonitor({ enabled: false })],
    ["removed", undefined],
    [
      "changed",
      traceMonitor({
        evaluator: {
          version: EVALUATOR_VERSION + 1,
          config: { evaluatorType: "langevals/llm_boolean" },
        },
      }),
    ],
  ] as const)("stops as %s and sends nothing", async (stopReason, monitor) => {
    const harness = backfillHarness({ traces: storedTraces({ count: 2 }) });
    await harness.start(WEEK_AGO);
    harness.state.monitor = monitor;

    await harness.run();

    expect(await harness.read()).toMatchObject({ status: "stopped", stopReason });
    expect(harness.sent).toEqual([]);
  });

  /** @scenario "A read the project's query limit refuses keeps the job's place" */
  it("stays where it stood when the query limit refuses its read", async () => {
    const harness = backfillHarness({ traces: storedTraces({ count: 2 }) });
    await harness.start(WEEK_AGO);
    harness.state.spentBudgets = ["backfill"];

    await harness.run();
    expect(await harness.read()).toMatchObject({ status: "running", cursor: null, checked: 0 });

    harness.state.spentBudgets = [];
    await harness.run();
    expect(harness.sent).toHaveLength(2);
  });

  it("sends nothing once a member stopped it", async () => {
    const harness = backfillHarness({ traces: storedTraces({ count: 2 }) });
    const { id } = await harness.start(WEEK_AGO);
    await harness.service.stop({ projectId: PROJECT, monitorId: MONITOR, backfillId: id }, MEMBER);

    await harness.run();

    expect(harness.sent).toEqual([]);
    expect(await harness.read()).toMatchObject({ status: "stopped", stopReason: "user" });
  });
});
