import {
  type AnalyticsApi,
  LangWatchQLRateLimitedError,
  type LangWatchQLPass,
  type LangWatchQLPassInput,
} from "@langwatch/analytics-contract";
/** @see modules/evaluation/specs/online-evaluation-batch-level.feature */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { ValidationError } from "@langwatch/handled-error";
import type { MonitorApi, MonitorMatchPlan } from "@langwatch/monitor-contract";
import type * as observabilityModule from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { buildMonitor } from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import { stoppedByDailyCap } from "../../../../__tests__/support/online-evaluation-budget.fixtures.ts";
import {
  refuseHiddenTools,
  TOOLS_RESTRICTED_PROJECT,
} from "../../../../__tests__/support/tools-restricted-project.fixture.ts";
import { MemoryEvaluationTopicsChannel } from "../../../../channels/memory/memory.evaluation-topics.channel.ts";
import { MemoryEvaluationBatchWindowRepository } from "../../../../repositories/memory/memory.evaluation-batch-window.repository.ts";
import {
  BATCH_STALE_REASON,
  BATCH_UNEXPLAINED_REASON,
} from "../../../../rules/evaluation-batch.rules.ts";
import { EvaluationEditorFlagService } from "../../../execution/services/evaluation-editor-flag.service.ts";
import { EvaluationBatchRunService } from "../evaluation-batch-run.service.ts";

/** The application's logger with its filter, at the level production writes. */
vi.mock("@langwatch/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof observabilityModule>();
  return { ...actual, ...actual.createLoggerFactory({ environment: "test", level: "info" }) };
});

const PROJECT = "project-batch";
const MONITOR = "monitor-batch";
const NOW = Date.parse("2026-12-18T15:00:00.000Z");
const WINDOW_END = Date.parse("2026-12-18T00:00:00.000Z");
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const QUERY =
  "SELECT TraceId, ComputedInput AS question FROM traces " +
  "WHERE OccurredAt >= {dashboard_context_period_start:DateTime64(3)} " +
  "AND OccurredAt < {dashboard_context_period_end:DateTime64(3)}";
const PLAN: MonitorMatchPlan = {
  version: 2,
  mode: "scheduled",
  conditions: [],
  end: null,
  reads: [],
  dependsOn: [],
  variables: [{ name: "question", appFunction: null, text: "ComputedInput", source: null }],
};

type Overrides = {
  enabled?: boolean;
  level?: string;
  query?: string | null;
  dailyCapUsd?: number;
  checkType?: string;
  systemCreated?: boolean;
  batchStartsAt?: Date;
  cron?: string;
};

function monitorOf(overrides: Overrides = {}) {
  return buildMonitor({
    id: MONITOR,
    projectId: PROJECT,
    executionMode: "ON_MESSAGE",
    enabled: overrides.enabled ?? true,
    level: overrides.level ?? "batch",
    query: overrides.query === undefined ? QUERY : overrides.query,
    matchPlan: PLAN,
    schedule: { cron: overrides.cron ?? "0 0 * * *", timezone: "UTC" },
    ...(overrides.dailyCapUsd === undefined ? {} : { dailyCapUsd: overrides.dailyCapUsd }),
    ...(overrides.systemCreated === undefined ? {} : { systemCreated: overrides.systemCreated }),
    ...(overrides.batchStartsAt === undefined ? {} : { batchStartsAt: overrides.batchStartsAt }),
    ...(overrides.checkType === undefined
      ? {}
      : { checkType: overrides.checkType, evaluator: null }),
  });
}

function traceIds(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `trace-${String(index).padStart(6, "0")}`);
}

describe("a batch window's run", () => {
  let windows: MemoryEvaluationBatchWindowRepository;
  let sent: ExecuteEvaluationCommandData[];
  let passes: LangWatchQLPass[];
  let passInputs: LangWatchQLPassInput[];
  let matching: string[];
  let flag: boolean;
  /** Whether anybody in the project's organization stands; an Error fails the read. */
  let stands: boolean | Error;
  let organizationReads: number;
  let monitor: ReturnType<typeof monitorOf> | null;
  /** Pages sent before the cap reads as spent; undefined never. */
  let spentAfterPages: number | undefined;
  /** What each page's check was told about the budgets it asks. */
  let asksEveryBudget: (boolean | undefined)[];
  let rateLimited: boolean;
  let failCount: Error | undefined;
  /** The 1-based admissions the limit refuses, past `rateLimited`. */
  let refusedAdmissions: (admission: number) => boolean;
  let admissions: number;
  let waits: number[];
  /** The keys pass, 1-based, that fails. */
  let failKeysPass: number | undefined;
  /** Each trace's conversation, as trace_metrics holds it; an Error fails the read. */
  let conversationsOf: Record<string, string> | Error;

  function service() {
    const analytics = createApiFixture<AnalyticsApi>({
      resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "batch-key" }),
      ...TOOLS_RESTRICTED_PROJECT,
      assertLangWatchQLWithinBounds: async () => {
        admissions += 1;
        if (rateLimited || refusedAdmissions(admissions)) {
          throw new LangWatchQLRateLimitedError({ retryAfterSeconds: 30 });
        }
      },
      validateLangWatchQL: ({ protections }) => {
        refuseHiddenTools(protections);
        return { parameters: [], appFunctions: [] };
      },
      executeLangWatchQLPass: async (input) => {
        passes.push(input.pass);
        passInputs.push(input);
        refuseHiddenTools(input.protections);
        if (input.pass.kind === "count") {
          if (failCount) throw failCount;
          return { columns: [], rows: [{ total: matching.length }] } as never;
        }
        if (input.pass.kind !== "keys") throw new Error("unexpected pass");
        const keysPass = passes.filter((pass) => pass.kind === "keys").length;
        if (keysPass === failKeysPass) throw new Error("keys pass failed");
        const after = input.pass.after?.traceId;
        const rows = matching
          .filter((id) => after === undefined || id > after)
          .slice(0, input.pass.limit)
          .map((TraceId) => ({ TraceId }));
        return { columns: [], rows } as never;
      },
      hydrateLangWatchQLTextPage: async ({ traceIds: ids }) => ({
        rows: ids.map((TraceId) => ({ TraceId, question: `question of ${TraceId}` })),
        isComplete: true,
      }),
      executeLangWatchQL: async ({ parameters }) => {
        if (conversationsOf instanceof Error) throw conversationsOf;
        const known = conversationsOf;
        const ids = (parameters?.batch_page_trace_ids ?? []) as string[];
        const rows = ids.flatMap((TraceId) =>
          known[TraceId] ? [{ TraceId, ConversationId: known[TraceId] }] : [],
        );
        return { columns: [], rows } as never;
      },
    });
    const projects = createApiFixture<ProjectApi>({
      findOrganizationId: async () => {
        organizationReads += 1;
        return "organization-1";
      },
    });
    let pagesSent = 0;
    return EvaluationBatchRunService.create({
      windows,
      flag: EvaluationEditorFlagService.create({
        flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => flag }),
        projects,
      }),
      monitors: createApiFixture<MonitorApi>({ findById: async () => monitor ?? undefined }),
      projects,
      authz: createApiFixture<AuthzApi>({
        getStanding: async () => {
          if (stands instanceof Error) throw stands;
          return { person: true, organization: stands };
        },
      }),
      analytics,
      budgets: {
        check: async (input) => {
          asksEveryBudget.push(input.asksEveryBudget);
          const spent = spentAfterPages !== undefined && pagesSent >= spentAfterPages;
          pagesSent += 1;
          return spent ? stoppedByDailyCap() : { kind: "may_run" };
        },
      },
      costs: { recordCost: async () => "cost" },
      confirmedOrganization: { allowsUnattendedSpend: async () => true },
      lateTraces: { judge: async () => undefined, judgeRefused: async () => undefined },
      topics: MemoryEvaluationTopicsChannel.create(),
      models: { findModelToCall: async () => null },
      dispatch: async (data) => {
        sent.push(data);
      },
      now: () => NOW,
      wait: async (ms) => {
        waits.push(ms);
      },
    });
  }

  const run = () => service().runMonitor({ projectId: PROJECT, monitorId: MONITOR });
  const recorded = () => windows.findRecent({ projectId: PROJECT, monitorId: MONITOR, limit: 50 });

  beforeEach(() => {
    windows = MemoryEvaluationBatchWindowRepository.create();
    sent = [];
    passes = [];
    passInputs = [];
    matching = traceIds(3);
    flag = true;
    stands = true;
    organizationReads = 0;
    monitor = monitorOf();
    spentAfterPages = undefined;
    asksEveryBudget = [];
    rateLimited = false;
    failCount = undefined;
    refusedAdmissions = () => false;
    admissions = 0;
    waits = [];
    failKeysPass = undefined;
    conversationsOf = {};
  });

  /** @scenario "A saved batch evaluation keeps running in a project that restricts tool calls" */
  it("judges a window whose query reads tool calls while the project restricts them", async () => {
    const query = QUERY.replace("ComputedInput", "llm_messages(TraceId)");
    monitor = monitorOf({ query });

    await run();

    expect(sent).toHaveLength(3);
    expect(await recorded()).toEqual([expect.objectContaining({ status: "judged", sent: 3 })]);
  });

  /** @scenario "A trace-level batch item carries the conversation its trace belongs to" */
  it("sends a trace in a conversation with its conversation id, and one without none", async () => {
    matching = traceIds(2);
    conversationsOf = { [matching[0]!]: "conversation-1" };

    await run();

    expect(sent.find((item) => item.traceId === matching[0])?.threadId).toBe("conversation-1");
    expect(sent.find((item) => item.traceId === matching[1])).not.toHaveProperty("threadId");
  });

  /** @scenario "A page whose conversations cannot be read still judges its traces" */
  it("still sends each trace of a page whose conversations fail to read", async () => {
    matching = traceIds(2);
    conversationsOf = new Error("trace_metrics unavailable");

    await run();

    expect(sent).toHaveLength(2);
    expect(sent.every((item) => item.threadId === undefined)).toBe(true);
    expect(await recorded()).toEqual([expect.objectContaining({ status: "judged", sent: 2 })]);
  });

  /** @scenario "A page refused by the LangWatchQL limit while reading its conversations sends nothing keyed by trace" */
  it("sends no item of a page whose conversations read was refused by the limit", async () => {
    matching = traceIds(2);
    conversationsOf = new LangWatchQLRateLimitedError({ retryAfterSeconds: 30 });

    await run();

    expect(sent).toHaveLength(0);
    const [window] = await recorded();
    expect(window).toMatchObject({ status: "failed" });
    expect(window?.error).toBe((conversationsOf as Error).message);
  });

  /** @scenario "A window pages its keys in a stable order spread over the whole window" */
  it("asks every keys pass for the spread order, paging after the last key", async () => {
    matching = traceIds(2_500);

    await run();

    const keys = passes.filter((pass) => pass.kind === "keys");
    expect(keys.map((pass) => pass.order)).toEqual(["spread", "spread", "spread"]);
    expect(keys[1]).toMatchObject({ after: { traceId: "trace-000999" } });
  });

  /** @scenario "A window pages its items with keys passes" */
  it("counts every count, keys, conversations and page read against the LangWatchQL limit", async () => {
    matching = traceIds(2_500);

    await run();

    expect(admissions).toBe(1 + 3 + 3 + 3);
  });

  /** @scenario "A window that reaches the LangWatchQL limit after it began reading waits and goes on" */
  it("waits for the limit and goes on after its last page, reading no page twice", async () => {
    matching = traceIds(2_500);
    refusedAdmissions = (admission) => admission === 4;

    await run();

    expect(waits).toEqual([30_000]);
    const keys = passes.filter((pass) => pass.kind === "keys");
    expect(keys).toHaveLength(3);
    expect(keys[1]).toMatchObject({ after: { traceId: "trace-000999" } });
    expect(sent).toHaveLength(2_500);
    expect(await recorded()).toEqual([expect.objectContaining({ status: "judged", sent: 2_500 })]);
  });

  /** @scenario "A window that reaches the LangWatchQL limit after it began reading waits and goes on" */
  it("leaves a window still refused after 10 minutes of waiting for the next tick", async () => {
    refusedAdmissions = (admission) => admission > 1;

    await run();

    expect(waits).toHaveLength(20);
    expect(await recorded()).toEqual([]);
  });

  /** @scenario "A window that fails after it began sending keeps what it matched and sent" */
  it("records a window that fails after its first page with what it matched and sent", async () => {
    matching = traceIds(3_000);
    failKeysPass = 2;

    await run();

    expect(await recorded()).toEqual([
      expect.objectContaining({ status: "failed", matched: 3_000, sent: 1_000 }),
    ]);
  });

  /** @scenario "The daily cap does not stop a window of a query-engine evaluation" */
  it("sends every item of a query-engine evaluation whose cap reads as spent", async () => {
    monitor = monitorOf({ checkType: "langwatch/query", dailyCapUsd: 1 });
    spentAfterPages = 0;

    await run();

    expect(sent).toHaveLength(3);
    expect(await recorded()).toEqual([expect.objectContaining({ status: "judged", sent: 3 })]);
  });

  /** @scenario "A batch run's check before a page leaves out the judge's model" */
  it("tells every page's check that it leaves out the judge's model", async () => {
    matching = traceIds(1_500);

    await run();

    expect(new Set(asksEveryBudget)).toEqual(new Set([false]));
  });

  /** @scenario "A check that calls no model is never stopped" */
  it("sends every item of a rule check whose cap reads as spent", async () => {
    monitor = monitorOf({ checkType: "langevals/exact_match", dailyCapUsd: 1 });
    spentAfterPages = 0;

    await run();

    expect(sent).toHaveLength(3);
  });

  /** @scenario "A window pages its items with keys passes" */
  it("pages 2,500 traces with keys passes of 1,000, each going on after the last trace", async () => {
    matching = traceIds(2_500);

    await run();

    const keys = passes.filter((pass) => pass.kind === "keys");
    expect(keys.map((pass) => pass.limit)).toEqual([1_000, 1_000, 1_000]);
    expect(keys[1]).toMatchObject({ after: { traceId: "trace-000999" } });
    expect(sent).toHaveLength(2_500);
    expect(sent[0]?.microbatch?.variables).toEqual({ question: "question of trace-000000" });
    expect(passInputs[0]?.timeWindow).toEqual({
      start: "2026-12-17T00:00:00.000Z",
      end: "2026-12-18T00:00:00.000Z",
    });
    expect(await recorded()).toEqual([
      expect.objectContaining({ status: "judged", matched: 2_500, sent: 2_500 }),
    ]);
  });

  /** @scenario "A window judges at most 10,000 items" */
  it("sends 10,000 traces and records the window as limited", async () => {
    matching = traceIds(12_000);

    await run();

    expect(sent).toHaveLength(10_000);
    expect(await recorded()).toEqual([
      expect.objectContaining({ status: "limited", matched: 12_000, sent: 10_000 }),
    ]);
  });

  /** @scenario "The daily cap stops a window between pages" */
  it("stops paging once the cap is spent and records the window as capped", async () => {
    matching = traceIds(3_000);
    spentAfterPages = 1;

    await run();

    expect(passes.filter((pass) => pass.kind === "keys")).toHaveLength(1);
    expect(sent).toHaveLength(1_000);
    expect(await recorded()).toEqual([
      expect.objectContaining({ status: "capped", matched: 3_000, sent: 1_000 }),
    ]);
  });

  /** @scenario "A window whose evaluation is already capped sends nothing" */
  it("records a capped window with nothing sent", async () => {
    spentAfterPages = 0;

    await run();

    expect(sent).toEqual([]);
    expect(await recorded()).toEqual([expect.objectContaining({ status: "capped", sent: 0 })]);
  });

  /** @scenario "A page the project's LangWatchQL limit refuses leaves the window for the next tick" */
  it("records nothing and runs the window again on the next tick", async () => {
    rateLimited = true;

    await run();

    expect(await recorded()).toEqual([]);
    rateLimited = false;
    await run();
    expect(await recorded()).toEqual([expect.objectContaining({ status: "judged", sent: 3 })]);
  });

  /** @scenario "A statement that fails is recorded as a failed window and not retried" */
  it("records the refusal's message and does not run the window again", async () => {
    failCount = new ValidationError("The submitted SQL could not be parsed.", {
      fault: "customer",
    });

    await run();
    failCount = undefined;
    await run();

    expect(await recorded()).toEqual([
      expect.objectContaining({
        status: "failed",
        error: "The submitted SQL could not be parsed.",
      }),
    ]);
    expect(sent).toEqual([]);
  });

  /** @scenario "A statement that fails is recorded as a failed window and not retried" */
  it("records an error it cannot explain as a pointer to Test it, never its raw text", async () => {
    failCount = new Error("connect ECONNREFUSED 10.0.0.7:8123");

    await run();

    expect(await recorded()).toEqual([
      expect.objectContaining({ status: "failed", error: BATCH_UNEXPLAINED_REASON }),
    ]);
  });

  /** @scenario "The log of a failed window does not hold the member's statement" */
  it("logs ClickHouse's refusal by its type, never by the statement it quotes", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    failCount = Object.assign(new Error("Unknown identifier in scope SELECT 'zq7marka'"), {
      name: "ClickHouseError",
      code: "47",
      type: "UNKNOWN_IDENTIFIER",
    });

    await run();
    const line = stdout.mock.calls.map(([chunk]) => String(chunk)).join("");
    stdout.mockRestore();

    expect(line).toContain("A batch window failed");
    expect(line).toContain("UNKNOWN_IDENTIFIER");
    expect(line).not.toContain("zq7marka");
  });

  /** @scenario "A window still running after an hour is recorded as taking longer than an hour" */
  it("records a window left running for over an hour as crashed, with that reason", async () => {
    const stale = { projectId: PROJECT, monitorId: MONITOR, periodEndMs: WINDOW_END - DAY_MS };
    await windows.claim({
      ...stale,
      periodStartMs: stale.periodEndMs - DAY_MS,
      nowMs: NOW - 2 * HOUR_MS,
    });

    await run();

    expect(await recorded()).toEqual([
      expect.objectContaining({ periodEndMs: WINDOW_END, status: "judged" }),
      expect.objectContaining({
        periodEndMs: stale.periodEndMs,
        status: "crashed",
        error: BATCH_STALE_REASON,
      }),
    ]);
  });

  /** @scenario "An evaluation deleted or turned off before its window runs records nothing" */
  it("reads, sends and records nothing for an evaluation turned off or gone", async () => {
    monitor = monitorOf({ enabled: false });
    await run();
    monitor = null;
    await run();

    expect(passes).toEqual([]);
    expect(await recorded()).toEqual([]);
  });

  /** @scenario "Without the flag a batch evaluation runs no window" */
  it("runs no window with the editor flag off", async () => {
    flag = false;

    await run();

    expect(passes).toEqual([]);
    expect(await recorded()).toEqual([]);
  });

  /** @scenario "A suspended organization's batch evaluations judge no window" */
  it("judges no window while nobody in the organization stands, and the due one after", async () => {
    stands = false;

    await run();

    expect(passes).toEqual([]);
    expect(sent).toEqual([]);
    expect(await recorded()).toEqual([]);

    stands = true;
    await run();

    expect(sent).toHaveLength(3);
    expect(await recorded()).toHaveLength(1);
  });

  /** @scenario "A batch evaluation judges no window when the organization's standing cannot be read" */
  it("fails the run and claims no window when the standing cannot be read", async () => {
    const unreadable = new Error("standing unreadable");
    stands = unreadable;

    await expect(run()).rejects.toBe(unreadable);

    expect(passes).toEqual([]);
    expect(sent).toEqual([]);
    expect(await recorded()).toEqual([]);
  });

  it("looks the project's organization up once for the flag and the standing", async () => {
    await run();

    expect(sent).toHaveLength(3);
    expect(organizationReads).toBe(1);
  });

  it("sends each item on its trace with the window it was matched in", async () => {
    await run();

    expect(sent[0]).toMatchObject({
      tenantId: PROJECT,
      traceId: "trace-000000",
      evaluatorId: MONITOR,
      batch: { periodStartMs: Date.parse("2026-12-17T00:00:00.000Z"), periodEndMs: WINDOW_END },
    });
    expect(sent[0]).not.toHaveProperty("systemCreated");
  });

  /** @scenario "A first live run that is late still gives every trace exactly one result" */
  it("runs its first windows from the evaluation's first window start", async () => {
    const firstStart = Date.parse("2026-12-15T00:00:00.000Z");
    monitor = monitorOf({ batchStartsAt: new Date(firstStart) });

    await run();

    const windows = (await recorded()).toSorted((a, b) => a.periodStartMs - b.periodStartMs);
    expect(windows[0]?.periodStartMs).toBe(firstStart);
    expect(windows.at(-1)?.periodEndMs).toBe(WINDOW_END);
    windows.slice(1).forEach((window, index) => {
      expect(window.periodStartMs).toBe(windows[index]!.periodEndMs);
    });
  });

  /** @scenario "A first window a crash left failed is read again" */
  it("claims again a first window a crash left running, and reads it", async () => {
    const firstStart = WINDOW_END - 2 * DAY_MS;
    monitor = monitorOf({ batchStartsAt: new Date(firstStart) });
    const crashed = { projectId: PROJECT, monitorId: MONITOR, periodEndMs: WINDOW_END - DAY_MS };
    await windows.claim({ ...crashed, periodStartMs: firstStart, nowMs: NOW - 2 * HOUR_MS });

    await run();

    expect(await recorded()).toEqual([
      expect.objectContaining({ periodEndMs: WINDOW_END, status: "judged" }),
      expect.objectContaining({
        periodStartMs: firstStart,
        periodEndMs: crashed.periodEndMs,
        status: "judged",
        error: null,
      }),
    ]);
    expect(sent.filter((item) => item.batch?.periodEndMs === crashed.periodEndMs)).toHaveLength(3);
  });

  /** @scenario "A first window waiting for retry is recovered after the evaluation's hour changes" */
  it("claims again a crashed first window after its daily hour moved, and reads it once", async () => {
    const firstStart = WINDOW_END - 2 * DAY_MS;
    monitor = monitorOf({ batchStartsAt: new Date(firstStart) });
    const crashed = { projectId: PROJECT, monitorId: MONITOR, periodEndMs: WINDOW_END - DAY_MS };
    await windows.claim({ ...crashed, periodStartMs: firstStart, nowMs: NOW - 2 * HOUR_MS });
    monitor = monitorOf({ batchStartsAt: new Date(firstStart), cron: "0 12 * * *" });

    await run();
    await run();

    const ran = (await recorded()).toSorted((a, b) => a.periodEndMs - b.periodEndMs);
    expect(ran.map((window) => [window.periodStartMs, window.periodEndMs, window.status])).toEqual([
      [firstStart, crashed.periodEndMs, "judged"],
      [crashed.periodEndMs, crashed.periodEndMs + 12 * HOUR_MS, "judged"],
      [crashed.periodEndMs + 12 * HOUR_MS, WINDOW_END + 12 * HOUR_MS, "judged"],
    ]);
    expect(sent.filter((item) => item.batch?.periodEndMs === crashed.periodEndMs)).toHaveLength(3);
  });

  /** @scenario "After a rollback and re-upgrade the time before the earliest window is caught up" */
  it("catches up from the first window start to a window an older release recorded", async () => {
    const firstStart = WINDOW_END - 3 * DAY_MS;
    monitor = monitorOf({ batchStartsAt: new Date(firstStart) });
    const older = { projectId: PROJECT, monitorId: MONITOR, periodEndMs: WINDOW_END };
    await windows.claim({ ...older, periodStartMs: WINDOW_END - DAY_MS, nowMs: NOW });

    await run();

    const ran = (await recorded()).toSorted((a, b) => a.periodStartMs - b.periodStartMs);
    expect(ran.map((window) => [window.periodStartMs, window.periodEndMs])).toEqual([
      [firstStart, firstStart + DAY_MS],
      [firstStart + DAY_MS, WINDOW_END - DAY_MS],
      [WINDOW_END - DAY_MS, WINDOW_END],
    ]);
  });

  /** @scenario "A system-created evaluation a member repurposes is billed" */
  it("leaves the mark off the items once the evaluator runs something else", async () => {
    monitor = monitorOf({ systemCreated: true });

    await run();

    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((item) => item.systemCreated === undefined)).toBe(true);
  });
});
