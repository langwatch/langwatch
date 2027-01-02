/**
 * @vitest-environment node
 * The results routes over the runtime a process mounts them on, with the services the page reads.
 * @see modules/evaluation/specs/online-evaluation-results-api.feature
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
} from "@langwatch/api/rest";
import { PermissionDeniedError } from "@langwatch/authorization";
import type {
  EvaluationApi,
  EvaluationRunData,
  OnlineEvaluationBatches,
  OnlineEvaluationLatestResults,
  OnlineEvaluationResults,
  OnlineEvaluationSummaries,
  OnlineEvaluationTopics,
} from "@langwatch/evaluation-contract";
import {
  type MonitorApi,
  MonitorNotFoundError,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { nowInstant } from "@langwatch/time";
import type { Protections, TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { buildMonitor } from "../../__tests__/support/evaluation-execution.fixtures.ts";
import { MemoryProviderSpendChannel } from "../../channels/memory/memory.provider-spend.channel.ts";
import { EvaluationBatchResultsService } from "../../features/batch/services/evaluation-batch-results.service.ts";
import { OnlineEvaluationResultsService } from "../../features/results/services/online-evaluation-results.service.ts";
import { MemoryEvaluationRepositories } from "../../repositories/memory/memory.evaluation.repositories.ts";
import { OnlineEvaluationReaderService } from "../../services/online-evaluation-reader.service.ts";
import { onlineEvaluationReaderCredential } from "../online-evaluation-estimate.rest.ts";
import { onlineEvaluationResultsRest } from "../online-evaluation-results.rest.ts";

const PROJECT = "project_1";
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const NOW_MS = nowInstant().epochMilliseconds;
const ROUTES = [
  "/results/summary",
  "/judge/results",
  "/judge/results/latest",
  "/judge/batches",
  "/judge/topics",
];

const CREDENTIAL = {
  kind: "apiKey",
  apiKeyId: "key_1",
  userId: null,
  organizationId: "organization_1",
  projectId: PROJECT,
  teamId: "team_1",
} as const;

/** The fields the tests read, over every answer of these routes. */
type AnswerBody = Pick<OnlineEvaluationResults, "totals" | "contentHidden" | "costHidden"> &
  Pick<OnlineEvaluationSummaries, "evaluations"> &
  Pick<OnlineEvaluationLatestResults, "results"> &
  Pick<OnlineEvaluationBatches, "batches"> &
  Pick<OnlineEvaluationTopics, "totalItems" | "topics"> & { code: string };

const SEES_ALL: Protections = {
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
};

const monitor = (id: string): MonitorWithEvaluator =>
  buildMonitor({ id, projectId: PROJECT, createdAt: new Date(NOW_MS - 60 * DAY_MS) });

function run({
  id,
  agoMs = HOUR_MS,
  evaluatorId = "judge",
  ...overrides
}: Partial<EvaluationRunData> & { id: string; agoMs?: number }): EvaluationRunData {
  const scheduledAt = NOW_MS - agoMs;
  return {
    evaluationId: id,
    evaluatorId,
    evaluatorType: "langevals/llm_boolean",
    evaluatorName: null,
    traceId: `trace-${id}`,
    isGuardrail: false,
    status: "processed",
    score: null,
    passed: null,
    label: null,
    details: null,
    inputs: null,
    error: null,
    errorDetails: null,
    createdAt: scheduledAt,
    updatedAt: scheduledAt,
    LastEventOccurredAt: scheduledAt,
    archivedAt: null,
    startedAt: scheduledAt,
    completedAt: scheduledAt,
    scheduledAt,
    costId: null,
    origin: "online",
    ...overrides,
  };
}

const PASSED = run({ id: "passed", agoMs: 3 * HOUR_MS, passed: true, details: "Solved." });
const FAILED = run({ id: "failed", agoMs: 2 * HOUR_MS, passed: false, details: "Not solved." });
const ERRORED = run({ id: "errored", status: "error", error: "The model timed out." });

async function mount({
  runs = [],
  protections = SEES_ALL,
  editorOn = true,
  permitted = true,
  batchWindow = false,
  batchError,
}: {
  runs?: EvaluationRunData[];
  protections?: Protections;
  editorOn?: boolean;
  permitted?: boolean;
  batchWindow?: boolean;
  batchError?: string;
} = {}) {
  const repositories = MemoryEvaluationRepositories.create();
  for (const data of runs) await repositories.runs.upsert({ tenantId: PROJECT, data });
  if (batchWindow) {
    await repositories.batchWindows.claim({
      projectId: PROJECT,
      monitorId: "judge",
      byConversation: false,
      periodStartMs: NOW_MS - DAY_MS,
      periodEndMs: NOW_MS - HOUR_MS,
      nowMs: NOW_MS,
    });
  }
  if (batchError !== undefined) {
    await repositories.batchWindows.finish({
      projectId: PROJECT,
      monitorId: "judge",
      periodEndMs: NOW_MS - HOUR_MS,
      status: "failed",
      matched: 4,
      sent: 1,
      error: batchError,
      nowMs: NOW_MS,
    });
  }
  const listed = [monitor("judge"), monitor("quiet")];
  const monitors = createApiFixture<MonitorApi>({
    list: async () => listed,
    getById: async ({ id }) => {
      const found = listed.find((candidate) => candidate.id === id);
      if (!found) throw new MonitorNotFoundError(id);
      return found;
    },
  });
  const editorFlag = { isOnStrictly: async () => editorOn };
  const readers = OnlineEvaluationReaderService.create({
    analytics: createApiFixture<AnalyticsApi>({}),
    traces: createApiFixture<TraceApi>({ resolveApiKeyProtections: async () => protections }),
  });
  const results = OnlineEvaluationResultsService.create({
    budgets: MemoryProviderSpendChannel.create(),
    settingsRecovery: { isDisabled: async () => false },
    retiredJudges: {
      judgesOf: async () => [],
      askedModelOf: async () => ({ model: "openai/gpt-5-mini" }),
    },
    repository: repositories.onlineResults,
    windows: repositories.batchWindows,
    monitors,
    readers,
    traces: createApiFixture<TraceApi>({
      findTraceHeadlines: async () => [],
      countLateTraces: async ({ since }) => since.map(() => 0),
    }),
    editorFlag,
  });
  const batches = EvaluationBatchResultsService.create({
    windows: repositories.batchWindows,
    results: repositories.onlineResults,
    monitors,
    readers,
    editorFlag,
  });
  const app = createApiFixture<EvaluationApi>({
    listOnlineEvaluationSummaries: (input, by) => results.listSummaries(input, by),
    getOnlineEvaluationResults: (input, by) => results.getResults(input, by),
    listOnlineEvaluationLatestResults: (input, by) => results.listLatestResults(input, by),
    listOnlineEvaluationBatches: (input, by) => batches.listBatches(input, by),
    listOnlineEvaluationTopics: (input) => results.listTopics(input),
  });
  const runtime = createRestRuntime({
    authorization: restTestAuthorization(),
    audit: { record: () => {} },
    identity: {
      authenticate: ({ permissions }) => {
        const [permission] = permissions;
        if (!permitted && permission) {
          const scope = { type: "project" as const, id: PROJECT };
          throw new PermissionDeniedError({ permission, scope, denialReason: "no-grant" });
        }
        return {
          actor: { type: "user", id: "user_1" },
          scope: { tier: "project", id: PROJECT },
        };
      },
    },
  });
  const hono = runtime.mount(onlineEvaluationResultsRest.router(), {
    app: () => app,
    credential: "project",
    onError: canonicalErrorResponse,
    middlewareContext: [bindMiddlewareContext(onlineEvaluationReaderCredential, () => CREDENTIAL)],
  });
  return async (path: string) => {
    const response = await hono.fetch(new Request(`http://api.test/api/v1/monitors${path}`));
    return { status: response.status, body: (await response.json()) as AnswerBody };
  };
}

describe("GET /api/v1/monitors/results/summary", () => {
  /** @scenario "The API answers the last seven days of every online evaluation" */
  it("answers each evaluation with its runs, result and cost", async () => {
    const get = await mount({ runs: [{ ...PASSED, costUsd: 0.4 }, FAILED] });

    const { status, body } = await get("/results/summary");

    expect(status).toBe(200);
    expect(body.evaluations).toEqual([
      expect.objectContaining({
        monitorId: "judge",
        metric: "pass_rate",
        totals: expect.objectContaining({ runs: 2, passed: 1, passRate: 0.5, costUsd: 0.4 }),
      }),
      expect.objectContaining({
        monitorId: "quiet",
        totals: expect.objectContaining({ runs: 0, passRate: null }),
      }),
    ]);
    expect(body).not.toHaveProperty("contentHidden");
    expect(body).not.toHaveProperty("costHidden");
  });

  /** @scenario "The summary of every evaluation says what the key may not see" */
  it("counts the runs, and says that the cost and the text are hidden", async () => {
    const skipped = run({ id: "skipped", status: "skipped", details: "The trace has no answer." });
    const get = await mount({
      runs: [{ ...skipped, costUsd: 0.4 }],
      protections: { ...SEES_ALL, canSeeCosts: false, canSeeCapturedOutput: false },
    });

    const { body } = await get("/results/summary");

    expect(body).toMatchObject({ contentHidden: true, costHidden: true });
    expect(body.evaluations[0]).toMatchObject({
      totals: { skipped: 1, costUsd: null },
      topSkipReason: null,
    });
    expect(JSON.stringify(body)).not.toContain("The trace has no answer.");
  });
});

describe("GET /api/v1/monitors/:id/results", () => {
  /** @scenario "The API answers one evaluation's results over the days asked for" */
  it("counts the runs of the last 7 days unless told otherwise", async () => {
    const get = await mount({
      runs: [
        run({ id: "recent", agoMs: 2 * DAY_MS, passed: true }),
        run({ id: "old", agoMs: 20 * DAY_MS, passed: true }),
      ],
    });

    const week = await get("/judge/results");
    const month = await get("/judge/results?days=30");
    const named = await get(
      `/judge/results?start=${NOW_MS - 21 * DAY_MS}&end=${NOW_MS - 19 * DAY_MS}`,
    );

    expect(week.body.totals.runs).toBe(1);
    expect(month.body.totals.runs).toBe(2);
    expect(named.body.totals.runs).toBe(1);
  });

  /** @scenario "A key without cost:view reads no cost and is told so" */
  it("answers no cost to a key without cost:view, and says so", async () => {
    const get = await mount({
      runs: [{ ...PASSED, costUsd: 0.4 }],
      protections: { ...SEES_ALL, canSeeCosts: false },
    });

    const { body } = await get("/judge/results");

    expect(body.totals).toEqual(expect.objectContaining({ runs: 1, costUsd: null }));
    expect(body.costHidden).toBe(true);
  });

  /** @scenario "A key that may not read captured content is told the text is hidden" */
  it("keeps counts and verdicts, and leaves the text out", async () => {
    const get = await mount({
      runs: [FAILED, ERRORED],
      protections: { ...SEES_ALL, canSeeCapturedOutput: false },
    });

    const results = await get("/judge/results");
    const latest = await get("/judge/results/latest");

    expect(results.body.totals).toEqual(expect.objectContaining({ errors: 1, passCount: 1 }));
    expect(results.body).not.toHaveProperty("failureReasons");
    expect(results.body.contentHidden).toBe(true);
    expect(latest.body.results).toEqual([
      expect.objectContaining({ evaluationId: "errored", status: "error", details: null }),
      expect.objectContaining({ evaluationId: "failed", passed: false, details: null }),
    ]);
    expect(latest.body.contentHidden).toBe(true);
  });

  /** @scenario "A window that cannot be read is refused with what to change" */
  it.each([
    ["days=500", "days"],
    ["days=7&start=1&end=2", "Send days, or start and end, not both."],
    ["start=1", "Send end with start, or send days instead."],
    ["start=2&end=1", "The window ends before it starts. Send an end after start."],
    ["start=8640000000000001&end=8640000000000002", "10413791999999"],
  ])("refuses ?%s", async (query, reason) => {
    const get = await mount();

    const { status, body } = await get(`/judge/results?${query}`);

    expect(status).toBe(422);
    expect(body.code).toBe("validation_error");
    expect(JSON.stringify(body)).toContain(reason);
  });

  /** @scenario "The results of an evaluation the project does not have are not found" */
  it("answers 404 for an id the project does not have", async () => {
    const get = await mount();

    const { status, body } = await get("/unknown/results");

    expect(status).toBe(404);
    expect(body.code).toBe("monitor_not_found");
  });
});

describe("GET /api/v1/monitors/:id/results/latest", () => {
  /** @scenario "The API lists an evaluation's latest results" */
  it("lists each result newest first with its trace and verdict", async () => {
    const get = await mount({ runs: [PASSED, FAILED, ERRORED] });

    const { status, body } = await get("/judge/results/latest");

    expect(status).toBe(200);
    expect(body.results).toEqual([
      expect.objectContaining({ traceId: "trace-errored", details: "The model timed out." }),
      expect.objectContaining({ traceId: "trace-failed", passed: false, details: "Not solved." }),
      expect.objectContaining({ traceId: "trace-passed", passed: true }),
    ]);
  });

  /** @scenario "The API lists only the results that failed" */
  it("leaves the passed result out with failed=true", async () => {
    const get = await mount({ runs: [PASSED, FAILED, ERRORED] });

    const { body } = await get("/judge/results/latest?failed=true");

    expect(body.results.map((result: { evaluationId: string }) => result.evaluationId)).toEqual([
      "errored",
      "failed",
    ]);
  });
});

describe("GET /api/v1/monitors/:id/batches", () => {
  /** @scenario "The API answers a batch evaluation's windows" */
  it("answers each window with its status and counts", async () => {
    const get = await mount({ batchWindow: true });

    const { status, body } = await get("/judge/batches");

    expect(status).toBe(200);
    expect(body).toEqual({
      monitorId: "judge",
      batches: [
        expect.objectContaining({
          periodStart: NOW_MS - DAY_MS,
          periodEnd: NOW_MS - HOUR_MS,
          status: "running",
          judged: 0,
        }),
      ],
    });
  });

  /** @scenario "A key that may not read captured content reads a failed batch without its error" */
  it("answers a failed batch's error only to a key that may read captured content", async () => {
    const batchError = "The query matched a customer's name.";
    const failed = { status: "failed", matched: 4, sent: 1 };

    const seen = await (await mount({ batchWindow: true, batchError }))("/judge/batches");
    const hidden = await (
      await mount({
        batchWindow: true,
        batchError,
        protections: { ...SEES_ALL, canSeeCapturedOutput: false },
      })
    )("/judge/batches");

    expect(seen.body.batches).toEqual([expect.objectContaining({ ...failed, error: batchError })]);
    expect(seen.body).not.toHaveProperty("contentHidden");
    expect(hidden.body.batches).toEqual([expect.objectContaining({ ...failed, error: null })]);
    expect(hidden.body.contentHidden).toBe(true);
  });
});

describe("GET /api/v1/monitors/:id/topics", () => {
  /** @scenario "The API answers a topic evaluation's topics" */
  it("answers the topics largest first with their share", async () => {
    const get = await mount({
      runs: [
        run({ id: "one", label: "Refunds" }),
        run({ id: "two", label: "Refunds" }),
        run({ id: "three", label: "Delivery" }),
      ],
    });

    const { status, body } = await get("/judge/topics?days=1");

    expect(status).toBe(200);
    expect(body.totalItems).toBe(3);
    expect(body.topics).toEqual([
      expect.objectContaining({ name: "Refunds", items: 2, share: 2 / 3 }),
      expect.objectContaining({ name: "Delivery", items: 1 }),
    ]);
  });
});

describe("every results route", () => {
  /** @scenario "The results routes need permission to view evaluations" */
  it.each(ROUTES)("refuses %s to a key without evaluations:view", async (route) => {
    const get = await mount({ permitted: false });

    const { status, body } = await get(route);

    expect(status).toBe(403);
    expect(body.code).toBe("permission_denied");
    expect(JSON.stringify(body)).toContain("evaluations:view");
  });

  /** @scenario "The API refuses results while the editor is off" */
  it.each(ROUTES)("refuses %s while the editor is off", async (route) => {
    const get = await mount({ editorOn: false });

    const { status, body } = await get(route);

    expect(status).toBe(403);
    expect(body.code).toBe("online_evaluations_editor_not_enabled");
  });
});
