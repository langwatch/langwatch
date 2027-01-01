/**
 * @vitest-environment node
 * Which late traces a batch run judges, and what the run does when it cannot.
 * @see modules/evaluation/specs/online-evaluation-late-traces.feature
 */
import {
  type AnalyticsApi,
  LangWatchQLRateLimitedError,
  type LangWatchQLTextHydrationInput,
} from "@langwatch/analytics-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { LateArrival, LateArrivalsInput, TraceApi } from "@langwatch/trace-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { buildMonitor } from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import { MemoryEvaluationTopicsChannel } from "../../../../channels/memory/memory.evaluation-topics.channel.ts";
import { MemoryEvaluationBatchWindowRepository } from "../../../../repositories/memory/memory.evaluation-batch-window.repository.ts";
import { batchItemKeyOf } from "../../../../rules/evaluation-batch-item.rules.ts";
import type { BatchWindowStatus } from "../../../../rules/evaluation-batch.rules.ts";
import {
  EvaluationBatchLateTracesService,
  type LateTracesInput,
} from "../evaluation-batch-late-traces.service.ts";
import { BatchWindowHaltedError } from "../evaluation-batch-page.service.ts";
import { EvaluationBatchRunService } from "../evaluation-batch-run.service.ts";

const PROJECT = "project-late";
const MONITOR = "monitor-late";
const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const WINDOW_END = Date.parse("2026-12-18T00:00:00.000Z");
const NOW = WINDOW_END + DAY_MS + MINUTE_MS;
const SQL =
  "SELECT TraceId, ComputedInput AS question FROM traces " +
  "WHERE OccurredAt >= {dashboard_context_period_start:DateTime64(3)} " +
  "AND OccurredAt < {dashboard_context_period_end:DateTime64(3)}";
const PROTECTIONS = {
  catalogue: { permissions: [] },
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
};

const NO_COUNTS = {
  judged: 0,
  capped: 0,
  skipped: 0,
  failed: 0,
  passed: 0,
  withVerdict: 0,
  scored: 0,
  scoreSum: 0,
};

/** The refused traces whose item is listed. */
function refusedAmong({
  items,
  byConversation,
  refused,
  conversationsOf,
}: {
  items: readonly string[];
  byConversation: boolean;
  refused: readonly string[];
  conversationsOf: Readonly<Record<string, string>>;
}): string[] {
  return refused.filter((traceId) => {
    const conversationId = conversationsOf[traceId];
    return items.includes(batchItemKeyOf({ traceId, conversationId, byConversation }));
  });
}

function assertSendable({
  row,
  unsendable,
}: {
  row: Readonly<Record<string, unknown>>;
  unsendable: string | undefined;
}): void {
  if (row.TraceId === unsendable) throw new Error("queue unavailable");
}

function throwWhenSet(failure: Error | undefined): void {
  if (failure) throw failure;
}

/** A page's rows: each asked conversation at its latest trace, or the traces the query matches. */
function pageRowsOf({
  input: { conversationIds, traceIds },
  latestOf,
  turnsOf,
  leftOut,
}: {
  input: LangWatchQLTextHydrationInput;
  latestOf: Readonly<Record<string, string>>;
  turnsOf: Readonly<Record<string, string[]>>;
  leftOut: readonly string[];
}): { TraceId?: string; ConversationId?: string; turns?: string[]; question?: string }[] {
  if (conversationIds) {
    return conversationIds.map((id) => ({
      TraceId: latestOf[id],
      ConversationId: id,
      turns: turnsOf[id],
    }));
  }
  return traceIds
    .filter((id) => !leftOut.includes(id))
    .map((TraceId) => ({ TraceId, question: "a refund please" }));
}

describe("a batch evaluation's late traces", () => {
  let windows: MemoryEvaluationBatchWindowRepository;
  let late: string[];
  /** What the read answers, when not every late trace is in the last window. */
  let arrivals: LateArrival[] | undefined;
  let alreadyJudged: ReadonlySet<string>;
  let judgedConversations: string[];
  /** Traces whose latest result a spent cap refused, and the trace whose send fails. */
  let refused: string[];
  let unsendable: string | undefined;
  /** Traces the evaluation's query does not match. */
  let leftOut: string[];
  /** Each trace's conversation, and each conversation's latest trace. */
  let conversationsOf: Record<string, string>;
  let latestOf: Record<string, string>;
  let turnsOf: Record<string, string[]>;
  let asked: LateArrivalsInput[];
  let pages: LangWatchQLTextHydrationInput[];
  /** A trace whose row alone passes the page's byte limit. */
  let oversized: string | undefined;
  let isSpent: boolean;
  /** How many sent traces spend the daily cap, or use up the project's query limit. */
  let capAfter: number;
  let queriesEndAfter: number;
  let failure: Error | undefined;
  /** What fails the lookup of refused traces. */
  let lookupFailure: Error | undefined;
  let sentRows: Record<string, unknown>[];
  /** The retry day each trace was sent with; undefined for a first send. */
  let retryDays: (string | undefined)[];
  let sent: { traceId: string; periodEndMs: number }[];

  const analytics = createApiFixture<AnalyticsApi>({
    validateLangWatchQL: () => ({ parameters: [], appFunctions: [] }),
    executeLangWatchQL: async ({ parameters }) => {
      const ids = (parameters?.batch_page_trace_ids ?? []) as string[];
      const rows = ids.flatMap((TraceId) => {
        const ConversationId = conversationsOf[TraceId];
        return ConversationId ? [{ TraceId, ConversationId }] : [];
      });
      return { columns: [], rows } as never;
    },
    hydrateLangWatchQLTextPage: async (input) => {
      pages.push(input);
      const rows = pageRowsOf({ input, latestOf, turnsOf, leftOut });
      const found = rows.filter(({ TraceId }) => TraceId && input.traceIds.includes(TraceId));
      const cutAt = found.findIndex(({ TraceId }) => TraceId === oversized);
      return { rows: cutAt < 0 ? found : found.slice(0, cutAt), isComplete: cutAt < 0 };
    },
  });

  const lateTraces = () =>
    EvaluationBatchLateTracesService.create({
      windows,
      analytics,
      traces: createApiFixture<TraceApi>({
        findLateArrivals: async (input) => {
          asked.push(input);
          throwWhenSet(failure);
          const all = arrivals ?? late.map((traceId) => ({ traceId, windowEndMs: WINDOW_END }));
          const afterOf = new Map(input.windows.map((read) => [read.endMs, read.afterTraceId]));
          return all
            .filter(({ traceId, windowEndMs }) => traceId > (afterOf.get(windowEndMs) ?? ""))
            .slice(0, input.limit);
        },
      }),
      results: {
        findBatchTraceIds: async ({ traceIds }) => traceIds.filter((id) => alreadyJudged.has(id)),
        findBatchConversationIds: async ({ conversationIds }) =>
          conversationIds.filter((id) => judgedConversations.includes(id)),
        findBatchCounts: async ({ periodEndsMs }) => {
          throwWhenSet(lookupFailure);
          return periodEndsMs.map(() => ({ ...NO_COUNTS, capped: refused.length }));
        },
        findBatchCappedTraceIds: async (query) =>
          refusedAmong({ ...query, refused, conversationsOf }),
      },
    });

  /** Both late reads of one run, with no window due between them. */
  const judge = async ({ byConversation = false, nowMs = NOW } = {}) => {
    const service = lateTraces();
    const input: LateTracesInput = {
      monitor: buildMonitor({ id: MONITOR, projectId: PROJECT }),
      sql: SQL,
      byConversation,
      latestEndMs: WINDOW_END,
      nowMs,
      admit: async () => {
        if (sent.length >= queriesEndAfter) {
          throw new BatchWindowHaltedError(new Error("query limit reached"));
        }
        return { project: { id: PROJECT, lwqlKey: "batch-key" }, protections: PROTECTIONS };
      },
      isSpent: async () => isSpent || sent.length >= capAfter,
      send: async ({ window, row, retryDay }) => {
        assertSendable({ row, unsendable });
        retryDays.push(retryDay);
        sent.push({ traceId: String(row.TraceId), periodEndMs: window.endMs });
        sentRows.push(row);
      },
    };
    await service.judge(input);
    await service.judgeRefused(input);
  };

  async function record({
    status = "judged",
    count = 1,
    endMs = WINDOW_END,
    byConversation,
  }: {
    status?: BatchWindowStatus;
    count?: number;
    endMs?: number;
    byConversation?: boolean;
  } = {}) {
    const key = { projectId: PROJECT, monitorId: MONITOR, periodEndMs: endMs };
    const started = { periodStartMs: endMs - DAY_MS, nowMs: endMs + MINUTE_MS };
    await windows.claim({ ...key, ...started, byConversation });
    if (status === "running") return;
    await windows.finish({
      ...key,
      status,
      matched: count,
      sent: count,
      error: null,
      nowMs: endMs + 2 * MINUTE_MS,
    });
  }

  const recorded = async () => {
    const [window] = await windows.findRecent({ projectId: PROJECT, monitorId: MONITOR, limit: 1 });
    return window;
  };

  beforeEach(() => {
    windows = MemoryEvaluationBatchWindowRepository.create();
    late = ["trace-late"];
    arrivals = undefined;
    alreadyJudged = new Set();
    judgedConversations = [];
    refused = [];
    unsendable = undefined;
    retryDays = [];
    leftOut = [];
    conversationsOf = {};
    latestOf = {};
    turnsOf = {};
    sentRows = [];
    asked = [];
    pages = [];
    oversized = undefined;
    isSpent = false;
    capAfter = Infinity;
    queriesEndAfter = Infinity;
    failure = undefined;
    lookupFailure = undefined;
    sent = [];
  });

  describe("when its window was judged", () => {
    /** @scenario "A window counts the late traces it judged" */
    it("judges the trace in that window and adds it to the window's counts", async () => {
      await record();
      const before = await recorded();

      await judge();

      expect(sent).toEqual([{ traceId: "trace-late", periodEndMs: WINDOW_END }]);
      expect(await recorded()).toEqual({
        ...before,
        byConversation: false,
        matched: 2,
        sent: 2,
        lateReadAtMs: NOW,
      });
    });

    /** @scenario "A late trace that its window already judged is not judged again" */
    it("reads and sends only the traces without a result in the window", async () => {
      await record();
      late = ["trace-known", "trace-late"];
      alreadyJudged = new Set(["trace-known"]);

      await judge();

      expect(pages.map(({ traceIds }) => traceIds)).toEqual([["trace-late"]]);
      expect(sent.map(({ traceId }) => traceId)).toEqual(["trace-late"]);
    });

    /** @scenario "A late trace that its window already judged is not judged again" */
    it("reads no page when every late trace has a result", async () => {
      await record();
      alreadyJudged = new Set(late);

      await judge();

      expect(pages).toEqual([]);
    });
  });

  describe("when the run starts again before the results are stored", () => {
    /** @scenario "A late trace sent twice counts once" */
    it("counts each late trace once", async () => {
      await record();
      late = ["trace-late", "trace-later"];

      await judge();
      await judge();

      expect(sent).toHaveLength(4);
      expect(new Set(retryDays)).toEqual(new Set([undefined]));
      expect(await recorded()).toMatchObject({ matched: 3, sent: 3 });
    });
  });

  describe("when the run stops while it sends the late traces", () => {
    /** @scenario "A late trace whose run stops as it is sent counts once" */
    it("counts a sent trace whose result arrives before the next run", async () => {
      await record();
      late = ["trace-1", "trace-2"];
      unsendable = "trace-2";
      await judge();
      expect(sent.map(({ traceId }) => traceId)).toEqual(["trace-1"]);

      unsendable = undefined;
      alreadyJudged = new Set(["trace-1"]);
      await judge();

      expect(sent.map(({ traceId }) => traceId)).toEqual(["trace-1", "trace-2"]);
      expect(await recorded()).toMatchObject({ matched: 3, sent: 3, lateReadAtMs: NOW });
    });

    /** @scenario "A late trace whose run stops as it is sent counts once" */
    it("sends nothing it could not count", async () => {
      await record();
      vi.spyOn(windows, "addLateItems").mockRejectedValueOnce(new Error("database unavailable"));
      await judge();
      expect(sent).toEqual([]);

      await judge();

      expect(sent.map(({ traceId }) => traceId)).toEqual(["trace-late"]);
      expect(await recorded()).toMatchObject({ matched: 2, sent: 2 });
    });

    /** @scenario "A late trace whose run stops as it is sent counts once" */
    it("sends the rest of a window that its late traces filled", async () => {
      await record({ count: 9_998 });
      late = ["trace-1", "trace-2", "trace-3"];
      unsendable = "trace-1";
      await judge();
      expect(await recorded()).toMatchObject({ sent: 10_000 });

      unsendable = undefined;
      await judge();

      expect(sent.map(({ traceId }) => traceId)).toEqual(["trace-1", "trace-2"]);
      expect(await recorded()).toMatchObject({ sent: 10_000 });
    });
  });

  describe("when a spent cap refused a late trace after it was sent", () => {
    beforeEach(async () => {
      await record();
      late = ["trace-judged", "trace-refused"];
      await judge();
      sent = [];
      retryDays = [];
      alreadyJudged = new Set(late);
      refused = ["trace-refused"];
    });

    /** @scenario "A late trace a spent cap refused after it was sent is judged again" */
    it("sends it again under the day's job, its window read to its end or not", async () => {
      const nowMs = NOW + 5 * DAY_MS;
      await windows.markLateRead({
        projectId: PROJECT,
        monitorId: MONITOR,
        periodEndsMs: [WINDOW_END],
        readAtMs: nowMs,
      });

      await judge({ nowMs });

      expect(sent).toEqual([{ traceId: "trace-refused", periodEndMs: WINDOW_END }]);
      expect(retryDays).toEqual(["2026-12-24"]);
      expect(await recorded()).toMatchObject({ matched: 3, sent: 3 });
    });

    /** @scenario "A late trace a spent cap refused after it was sent is judged again" */
    it("waits while the cap is spent, and leaves it once it has a result", async () => {
      isSpent = true;
      await judge();
      expect(sent).toEqual([]);

      isSpent = false;
      refused = [];
      await judge();
      expect(sent).toEqual([]);
    });

    /** @scenario "A late trace a spent cap refused after it was sent is judged again" */
    it("leaves a refused trace that the window's own run sent", async () => {
      refused = ["trace-of-the-window"];

      await judge();

      expect(sent).toEqual([]);
    });
  });

  describe("when more traces were stored than the window has room for", () => {
    /** @scenario "A late trace is found behind many that are not sent" */
    it("judges the late trace behind the judged ones and the ones the query leaves out", async () => {
      await record({ count: 9_998 });
      alreadyJudged = new Set(["judged-1", "judged-2", "judged-3"]);
      leftOut = ["left-out-1", "left-out-2"];
      late = [...alreadyJudged, ...leftOut, "trace-late"];

      await judge();

      expect(sent.map(({ traceId }) => traceId)).toEqual(["trace-late"]);
      expect(await recorded()).toMatchObject({ sent: 9_999 });
    });
  });

  describe("when windows ended over three days before the last one", () => {
    const askedDays = () =>
      asked.map(({ windows: read }) => read.map(({ endMs }) => (WINDOW_END - endMs) / DAY_MS));

    /** @scenario "Late traces kept out are judged by the next run that can" */
    it("looks at each window until it was judged up to three days past its end", async () => {
      for (const days of [5, 4, 3]) await record({ endMs: WINDOW_END - days * DAY_MS });
      await windows.markLateRead({
        projectId: PROJECT,
        monitorId: MONITOR,
        periodEndsMs: [WINDOW_END - 4 * DAY_MS],
        readAtMs: WINDOW_END - DAY_MS + MINUTE_MS,
      });
      late = [];

      await judge();
      await judge();

      expect(askedDays()).toEqual([[5, 3]]);
      expect(asked[0]?.windows.map(({ endMs, readAtMs }) => readAtMs - endMs)).toEqual([
        MINUTE_MS,
        MINUTE_MS,
      ]);
    });

    /** @scenario "A window an older release recorded takes late traces for three days" */
    it("looks at a window without a mark only within three days, from its own start", async () => {
      for (const days of [3, 2, 0]) await record({ endMs: WINDOW_END - days * DAY_MS });
      const find = windows.findEndingAfter.bind(windows);
      vi.spyOn(windows, "findEndingAfter").mockImplementation(async (input) =>
        (await find(input)).map((window) => ({ ...window, lateReadAtMs: null })),
      );

      await judge();

      expect(askedDays()).toEqual([[2, 0]]);
      expect(asked[0]?.windows.map(({ endMs, readAtMs }) => readAtMs - endMs)).toEqual([
        MINUTE_MS,
        MINUTE_MS,
      ]);
    });
  });

  describe("when a run could not judge the late traces", () => {
    /** @scenario "Late traces kept out are judged by the next run that can" */
    it.each(["spent", "failed"] as const)(
      "the next run judges them after a %s one",
      async (how) => {
        await record();
        const before = await recorded();
        isSpent = how === "spent";
        failure = how === "failed" ? new Error("trace_summaries unavailable") : undefined;
        await judge();
        expect(await recorded()).toEqual(before);

        isSpent = false;
        failure = undefined;
        await judge();

        expect(asked.at(-1)?.windows[0]?.readAtMs).toBe(before?.startedAtMs);
        expect(sent.map(({ traceId }) => traceId)).toEqual(["trace-late"]);
        expect((await recorded())?.lateReadAtMs).toBe(NOW);
      },
    );

    /** @scenario "Late traces kept out are judged by the next run that can" */
    it("goes on in the window where a full read stopped", async () => {
      const first = WINDOW_END - DAY_MS;
      await record({ endMs: first });
      await record();
      const known = Array.from({ length: 99_999 }, (_, index) => `known-${index}`);
      alreadyJudged = new Set(known);
      arrivals = [
        { traceId: "trace-first", windowEndMs: first },
        ...known.map((traceId) => ({ traceId, windowEndMs: WINDOW_END })),
      ];

      await judge();

      const [second, earlier] = await windows.findRecent({
        projectId: PROJECT,
        monitorId: MONITOR,
        limit: 2,
      });
      expect(sent).toEqual([{ traceId: "trace-first", periodEndMs: first }]);
      expect(earlier?.lateReadAtMs).toBe(NOW);
      expect(second?.lateReadAtMs).toBe(second?.startedAtMs);
    });

    /** @scenario "A full read of one window's late traces goes on in the next run" */
    it("goes on after the last trace a full read of one window reached", async () => {
      await record();
      const known = Array.from({ length: 100_000 }, (_, index) => `known-${100_000 + index}`);
      alreadyJudged = new Set(known);
      late = [...known, "trace-late"];

      await judge();
      expect(sent).toEqual([]);
      await judge({ nowMs: NOW + DAY_MS });

      const started = WINDOW_END + MINUTE_MS;
      expect(asked.map(({ windows: [read] }) => [read?.readAtMs, read?.afterTraceId])).toEqual([
        [started, undefined],
        [started, known.at(-1)],
      ]);
      expect(sent.map(({ traceId }) => traceId)).toEqual(["trace-late"]);
      expect(await recorded()).toMatchObject({ lateReadAtMs: NOW, lateCursor: null });
    });
  });

  describe("when a run stops after the first page of a window", () => {
    const PAGE = 1_000;
    const sentIds = () => sent.map(({ traceId }) => traceId);

    beforeEach(async () => {
      await record();
      late = Array.from({ length: PAGE + 2 }, (_, index) => `trace-${10_000 + index}`);
    });

    /** @scenario "A late read the query limit stops inside a window goes on from there" */
    it("goes on after that page when the query limit stopped it", async () => {
      const before = await recorded();
      queriesEndAfter = PAGE;

      await expect(judge()).rejects.toBeInstanceOf(BatchWindowHaltedError);

      expect(sentIds()).toEqual(late.slice(0, PAGE));
      expect(await recorded()).toMatchObject({
        lateReadAtMs: before?.lateReadAtMs,
        lateCursor: { afterTraceId: late[PAGE - 1], sinceMs: NOW },
      });

      sent = [];
      queriesEndAfter = Infinity;
      await judge({ nowMs: NOW + DAY_MS });

      expect(sentIds()).toEqual(late.slice(PAGE));
      expect(await recorded()).toMatchObject({ lateReadAtMs: NOW, lateCursor: null });
    });

    /** @scenario "A cap spent inside a window leaves its other late traces for the next run" */
    it("keeps the window's mark when the cap was spent, and judges the rest next", async () => {
      const before = await recorded();
      capAfter = PAGE;

      await judge();

      expect(sentIds()).toEqual(late.slice(0, PAGE));
      expect(await recorded()).toMatchObject({
        lateReadAtMs: before?.lateReadAtMs,
        lateCursor: null,
      });

      // The cap refused the page's last trace after it was sent, so it has no result.
      alreadyJudged = new Set(late.slice(0, PAGE - 1));
      sent = [];
      capAfter = Infinity;
      await judge({ nowMs: NOW + DAY_MS });

      expect(sentIds()).toEqual(late.slice(PAGE - 1));
      expect((await recorded())?.lateReadAtMs).toBe(NOW + DAY_MS);
    });
  });

  describe("when over 1,000 windows ended in the last 70 days", () => {
    /** @scenario "Every window that waits for its late traces is looked at" */
    it("judges the late trace of the oldest one", async () => {
      const ends = Array.from({ length: 1_100 }, (_, index) => WINDOW_END - index * 60 * MINUTE_MS);
      for (const endMs of ends) await record({ endMs });
      const oldest = ends.at(-1)!;
      await windows.markLateRead({
        projectId: PROJECT,
        monitorId: MONITOR,
        periodEndsMs: ends.slice(0, -1),
        readAtMs: NOW,
      });
      arrivals = [{ traceId: "trace-late", windowEndMs: oldest }];

      await judge();

      expect(sent).toEqual([{ traceId: "trace-late", periodEndMs: oldest }]);
    });
  });

  describe("when a late trace is too large to read", () => {
    /** @scenario "A late trace too large to read leaves the others of its page judged" */
    it("judges the others of its page", async () => {
      await record();
      late = ["trace-1", "trace-2", "trace-3", "trace-4", "trace-5"];
      oversized = "trace-3";

      await judge();

      expect(sent.map(({ traceId }) => traceId)).toEqual([
        "trace-1",
        "trace-2",
        "trace-4",
        "trace-5",
      ]);
    });
  });

  describe("when the evaluation is over conversations", () => {
    /** @scenario "A conversation is judged again only when its latest trace arrived late" */
    it("judges the conversation whose latest trace is late, not the one with a late middle", async () => {
      await record({ byConversation: true });
      late = ["last-of-a", "middle-of-b"];
      conversationsOf = { "last-of-a": "a", "middle-of-b": "b" };
      latestOf = { a: "last-of-a", b: "last-of-b" };
      turnsOf = { a: ["hello", "a refund please"], b: ["hi", "thanks"] };

      await judge({ byConversation: true });

      expect(pages[0]?.conversationIds).toEqual(["a", "b"]);
      expect(sent.map(({ traceId }) => traceId)).toEqual(["last-of-a"]);
      expect(sentRows).toMatchObject([
        { ConversationId: "a", turns: ["hello", "a refund please"] },
      ]);
      expect(await recorded()).toMatchObject({ matched: 2, sent: 2 });
    });

    /** @scenario "A conversation judged again in its window counts once, at its latest result" */
    it("judges a conversation of the window again without counting it again", async () => {
      await record({ byConversation: true });
      late = ["last-of-a"];
      conversationsOf = { "last-of-a": "a" };
      latestOf = { a: "last-of-a" };
      judgedConversations = ["a"];

      await judge({ byConversation: true });

      expect(sent.map(({ traceId }) => traceId)).toEqual(["last-of-a"]);
      expect(await recorded()).toMatchObject({ matched: 1, sent: 1 });
    });

    /** @scenario "A late trace a spent cap refused after it was sent is judged again" */
    it("sends a conversation of the window again when its late turn was refused", async () => {
      await record({ byConversation: true });
      late = ["last-of-a"];
      conversationsOf = { "last-of-a": "a" };
      latestOf = { a: "last-of-a" };
      judgedConversations = ["a"];
      await judge({ byConversation: true });
      alreadyJudged = new Set(late);
      refused = ["last-of-a"];

      await judge({ byConversation: true });

      expect(sent.map(({ traceId }) => traceId)).toEqual(["last-of-a", "last-of-a"]);
      expect(await recorded()).toMatchObject({ matched: 1, sent: 1 });
    });

    /** @scenario "A conversation and a trace with the same id count apart" */
    it("counts a trace named like a conversation as an item of its own", async () => {
      await record({ byConversation: true });
      late = ["same-id", "turn-1"];
      conversationsOf = { "turn-1": "same-id" };

      await judge();

      expect(await recorded()).toMatchObject({ matched: 3, sent: 3 });
    });

    /** @scenario "A window an older release recorded keeps counting traces" */
    it("adds a late trace to a window recorded without its unit", async () => {
      await record();
      late = ["last-of-a"];
      conversationsOf = { "last-of-a": "a" };
      latestOf = { a: "last-of-a" };
      judgedConversations = ["a"];

      await judge({ byConversation: true });

      expect(await recorded()).toMatchObject({ matched: 2, sent: 2, byConversation: false });
    });

    /** @scenario "A window's items stay traces when its evaluation moves to conversations" */
    it("adds a late trace to a window recorded by trace, its conversation judged or not", async () => {
      await record({ byConversation: false });
      late = ["last-of-a"];
      conversationsOf = { "last-of-a": "a" };
      latestOf = { a: "last-of-a" };
      judgedConversations = ["a"];

      await judge({ byConversation: true });

      expect(await recorded()).toMatchObject({ matched: 2, sent: 2, byConversation: false });
    });
  });

  describe("when a limit is reached", () => {
    /** @scenario "Late traces stop at the evaluation's limits" */
    it("sends nothing once the daily cap is spent", async () => {
      await record();
      isSpent = true;

      await judge();

      expect(sent).toEqual([]);
      expect(await recorded()).toMatchObject({ sent: 1 });
    });

    /** @scenario "Late traces stop at the evaluation's limits" */
    it("fills a window up to 10,000 items and leaves a full one alone", async () => {
      late = ["trace-1", "trace-2"];
      await record({ count: 9_999 });

      await judge();
      await judge();

      expect(sent.map(({ traceId }) => traceId)).toEqual(["trace-1", "trace-1"]);
      expect(await recorded()).toMatchObject({ sent: 10_000 });

      alreadyJudged = new Set(["trace-1"]);
      await judge();
      expect(sent).toHaveLength(2);
    });
  });

  describe("when its window failed or still runs", () => {
    /** @scenario "A window that failed takes no late traces" */
    it.each(["failed", "running"] as const)("does not look for a %s window's", async (status) => {
      await record({ status });

      await judge();

      expect(asked).toEqual([]);
    });
  });

  describe("when the next window is due", () => {
    let isRefused: boolean;
    /** Whether the due window's own trace uses up the project's query limit. */
    let limitEndsWithWindow: boolean;
    /** Whether the project's query limit has room again after a wait. */
    let limitLiftsOnWait: boolean;
    let waits: number;
    /** The retry day each trace of the run was sent with. */
    let runRetryDays: Record<string, string | undefined>;

    async function runNext({ topics = false, cron = "0 0 * * *", nowMs = NOW } = {}) {
      const dispatched: string[] = [];
      const monitor = buildMonitor({
        id: MONITOR,
        projectId: PROJECT,
        executionMode: "ON_MESSAGE",
        enabled: true,
        level: "batch",
        query: SQL,
        matchPlan: {
          version: 2,
          mode: "scheduled",
          conditions: [],
          end: null,
          reads: [],
          dependsOn: [],
          variables: [{ name: "question", appFunction: null, text: "ComputedInput", source: null }],
        },
        schedule: { cron, timezone: "UTC" },
        ...(topics ? { checkType: "langwatch/topic_clustering", evaluator: null } : {}),
      });
      await EvaluationBatchRunService.create({
        windows,
        flag: { isOnStrictly: async () => true },
        monitors: createApiFixture<MonitorApi>({ findById: async () => monitor }),
        projects: createApiFixture<ProjectApi>({
          findOrganizationId: async () => "organization-1",
        }),
        authz: createApiFixture<AuthzApi>({
          getStanding: async () => ({ person: true, organization: true }),
        }),
        analytics: createApiFixture<AnalyticsApi>({
          resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "key" }),
          resolveSavedBackgroundQueryProtections: async () => PROTECTIONS,
          assertLangWatchQLWithinBounds: async () => {
            if (isRefused) throw new LangWatchQLRateLimitedError({ retryAfterSeconds: 30 });
          },
          validateLangWatchQL: () => ({ parameters: [], appFunctions: [] }),
          executeLangWatchQL: async () => ({ columns: [], rows: [] }) as never,
          executeLangWatchQLPass: async ({ pass }) =>
            ({
              columns: [],
              rows: pass.kind === "count" ? [{ total: 1 }] : [{ TraceId: "trace-on-time" }],
            }) as never,
          hydrateLangWatchQLTextPage: async ({ traceIds }) => ({
            rows: traceIds.map((TraceId) => ({ TraceId, question: "" })),
            isComplete: true,
          }),
        }),
        budgets: { check: async () => ({ kind: "may_run" }) },
        costs: { recordCost: async () => "cost" },
        confirmedOrganization: { allowsUnattendedSpend: async () => true },
        models: { findModelToCall: async () => null },
        topics: MemoryEvaluationTopicsChannel.create(),
        lateTraces: lateTraces(),
        dispatch: async ({ traceId }, retry) => {
          dispatched.push(traceId);
          runRetryDays[traceId] = retry?.retryDay;
          isRefused ||= limitEndsWithWindow && traceId === "trace-on-time";
        },
        now: () => nowMs,
        wait: async () => {
          waits++;
          isRefused &&= !limitLiftsOnWait;
        },
      }).runMonitor({ projectId: PROJECT, monitorId: MONITOR });
      return dispatched;
    }

    /** A late trace of the recorded window that was sent, and that a spent cap then refused. */
    async function recordRefused() {
      await record();
      const key = { projectId: PROJECT, monitorId: MONITOR, periodEndMs: WINDOW_END };
      const items = ["trace:trace-refused"];
      await windows.addLateItems({ ...key, items, byConversation: false });
      refused = ["trace-refused"];
    }

    beforeEach(() => {
      isRefused = false;
      limitEndsWithWindow = false;
      limitLiftsOnWait = false;
      waits = 0;
      runRetryDays = {};
    });

    /** @scenario "Late traces a spent cap refused are sent after the window that is due" */
    it("sends a refused late trace after the due window, under the day's job", async () => {
      await recordRefused();

      expect(await runNext()).toEqual(["trace-late", "trace-on-time", "trace-refused"]);
      expect(runRetryDays).toEqual({
        "trace-late": undefined,
        "trace-on-time": undefined,
        "trace-refused": "2026-12-19",
      });
    });

    /** @scenario "Late traces a spent cap refused are sent after the window that is due" */
    it("keeps the due window judged when the query limit refuses the refused traces", async () => {
      await recordRefused();
      limitEndsWithWindow = true;

      expect(await runNext()).toEqual(["trace-late", "trace-on-time"]);
      expect(await recorded()).toMatchObject({
        periodEndMs: WINDOW_END + DAY_MS,
        status: "judged",
      });
    });

    /** @scenario "The read of refused late traces waits for the query limit" */
    it("sends the refused traces once the query limit has room again", async () => {
      await recordRefused();
      limitEndsWithWindow = true;
      limitLiftsOnWait = true;

      expect(await runNext()).toEqual(["trace-late", "trace-on-time", "trace-refused"]);
      expect(waits).toBe(1);
    });

    /** @scenario "Refused late traces are sent in the last run of the day" */
    it("keeps the refused traces for the day's last window on an hourly schedule", async () => {
      await recordRefused();
      const cron = "0 * * * *";
      const lastSlot = WINDOW_END + DAY_MS + 23 * 60 * 60 * 1000;

      const before = await runNext({ cron, nowMs: lastSlot - 1 });
      expect(before).toContain("trace-on-time");
      expect(before).not.toContain("trace-refused");

      expect((await runNext({ cron, nowMs: lastSlot })).at(-1)).toBe("trace-refused");
    });

    /** @scenario "New late traces are judged when the refused ones cannot be looked up" */
    it("judges the new late traces and the due window when the refused lookup fails", async () => {
      await recordRefused();
      lookupFailure = new Error("evaluation_runs timed out");

      expect(await runNext()).toEqual(["trace-late", "trace-on-time"]);
      expect(await recorded()).toMatchObject({ status: "judged", sent: 1 });
    });

    it("looks for late traces once, and never on an evaluation's first window", async () => {
      expect(await runNext()).toEqual(["trace-on-time"]);
      expect(asked).toEqual([]);

      windows = MemoryEvaluationBatchWindowRepository.create();
      await record();
      expect(await runNext()).toEqual(["trace-late", "trace-on-time"]);
      expect(asked).toHaveLength(1);
    });

    /** @scenario "Late traces that cannot be read do not stop the window that is due" */
    it("judges the due window when the late traces fail to read", async () => {
      await record();
      failure = new Error("trace_summaries unavailable");

      expect(await runNext()).toEqual(["trace-on-time"]);
      expect(await recorded()).toMatchObject({ status: "judged", sent: 1 });
    });

    /** @scenario "Late traces that cannot be read do not stop the window that is due" */
    it("leaves both for the next tick when the project's query limit refuses the read", async () => {
      await record();
      isRefused = true;
      expect(await runNext()).toEqual([]);
      expect(await recorded()).toMatchObject({ periodEndMs: WINDOW_END });

      isRefused = false;
      expect(await runNext()).toEqual(["trace-late", "trace-on-time"]);
    });

    /** @scenario "Topic clustering leaves late traces out of the topics it already grouped" */
    it("does not look for late traces of a topic clustering evaluation", async () => {
      await record();

      await runNext({ topics: true });

      expect(asked).toEqual([]);
    });
  });
});
