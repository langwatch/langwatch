import type { AnalyticsApi } from "@langwatch/analytics-contract";
/** @see modules/evaluation/specs/online-evaluation-topic-clustering.feature */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import { TOPIC_CLUSTERING_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";
import {
  AiCallFailedError,
  AiContentFilteredError,
  ModelNotConfiguredError,
} from "@langwatch/model-provider-contract";
import type { MonitorApi, MonitorMatchPlan } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { beforeEach, describe, expect, it } from "vitest";

import { buildMonitor } from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import { stoppedByDailyCap } from "../../../../__tests__/support/online-evaluation-budget.fixtures.ts";
import { MemoryEvaluationTopicsChannel } from "../../../../channels/memory/memory.evaluation-topics.channel.ts";
import { MemoryEvaluationBatchWindowRepository } from "../../../../repositories/memory/memory.evaluation-batch-window.repository.ts";
import { TOPIC_WINDOW_FAILURE } from "../../../../rules/evaluation-topic-clustering.rules.ts";
import { EvaluationBatchRunService } from "../evaluation-batch-run.service.ts";

const PROJECT = "project-topics";
const MONITOR = "monitor-topics";
const NOW = Date.parse("2026-12-18T15:00:00.000Z");
const QUERY =
  "SELECT TraceId, ConversationId, ComputedInput AS question FROM traces " +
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

function traceIds(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `trace-${String(index).padStart(6, "0")}`);
}

describe("a topic clustering window", () => {
  let matching: string[];
  let empty: Set<string>;
  let sent: ExecuteEvaluationCommandData[];
  let topics: MemoryEvaluationTopicsChannel;
  let windows: MemoryEvaluationBatchWindowRepository;
  let spent: boolean;
  let checks: {
    model?: string | undefined;
    otherModels?: readonly string[] | undefined;
    asksEveryBudget?: boolean | undefined;
  }[];
  let spentModel: string | undefined;
  let lookupFailure: Error | undefined;
  let models: Record<string, string>;
  let confirmed: boolean;
  let costRows: { idempotencyKey: string; amount: number; capDay?: string | undefined }[];
  let ledgerFailures: number;

  function run() {
    const analytics = createApiFixture<AnalyticsApi>({
      executeLangWatchQL: async () => ({ columns: [], rows: [] }) as never,
      resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "key" }),
      resolveSavedBackgroundQueryProtections: async () => ({
        catalogue: { permissions: [] },
        canSeeCosts: true,
        canSeeCapturedInput: true,
        canSeeCapturedOutput: true,
      }),
      assertLangWatchQLWithinBounds: async () => undefined,
      validateLangWatchQL: () => ({ parameters: [], appFunctions: [] }) as never,
      executeLangWatchQLPass: async (input) => {
        if (input.pass.kind === "count") {
          return { columns: [], rows: [{ total: matching.length }] } as never;
        }
        if (input.pass.kind !== "keys") throw new Error("unexpected pass");
        const after = input.pass.after?.traceId;
        const rows = matching
          .filter((id) => after === undefined || id > after)
          .slice(0, input.pass.limit)
          .map((TraceId) => ({ TraceId }));
        return { columns: [], rows } as never;
      },
      hydrateLangWatchQLTextPage: async ({ traceIds: ids }) => ({
        rows: ids.map((TraceId) => ({
          TraceId,
          ConversationId: `conversation-of-${TraceId}`,
          question: empty.has(TraceId) ? "" : `question of ${TraceId}`,
        })),
        isComplete: true,
      }),
    });
    const monitor = buildMonitor({
      id: MONITOR,
      projectId: PROJECT,
      executionMode: "ON_MESSAGE",
      enabled: true,
      level: "batch",
      query: QUERY,
      matchPlan: PLAN,
      schedule: { cron: "0 0 * * *", timezone: "UTC" },
      checkType: TOPIC_CLUSTERING_EVALUATOR_TYPE,
      evaluator: null,
      dailyCapUsd: 5,
    });
    return EvaluationBatchRunService.create({
      windows,
      flag: { isOnStrictly: async () => true },
      monitors: createApiFixture<MonitorApi>({ findById: async () => monitor }),
      projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
      authz: createApiFixture<AuthzApi>({
        getStanding: async () => ({ person: true, organization: true }),
      }),
      analytics,
      budgets: {
        check: async ({ model, otherModels, asksEveryBudget }) => {
          checks.push({ model, otherModels, asksEveryBudget });
          const isSpent = spent || [...(otherModels ?? []), model].includes(spentModel ?? "none");
          return isSpent ? stoppedByDailyCap() : { kind: "may_run" };
        },
      },
      costs: {
        recordCost: async ({ idempotencyKey, amount, capDay }) => {
          if (ledgerFailures > 0) {
            ledgerFailures -= 1;
            throw new Error("ledger unavailable");
          }
          costRows.push({ idempotencyKey, amount, capDay });
          return `evaluation-cost:${idempotencyKey}`;
        },
      },
      confirmedOrganization: { allowsUnattendedSpend: async () => confirmed },
      lateTraces: { judge: async () => undefined, judgeRefused: async () => undefined },
      topics,
      models: {
        findModelToCall: async ({ featureKey }) => {
          if (lookupFailure) throw lookupFailure;
          return models[featureKey] ?? null;
        },
      },
      dispatch: async (data) => {
        sent.push(data);
      },
      now: () => NOW,
    }).runMonitor({ projectId: PROJECT, monitorId: MONITOR });
  }

  const recorded = () => windows.findRecent({ projectId: PROJECT, monitorId: MONITOR, limit: 50 });
  const clustered = (costUsd: number) => async (input: { texts: string[] }) => ({
    kind: "clustered" as const,
    mode: "first" as const,
    assignments: input.texts.map((_, index) => (index % 3 === 2 ? null : "Refund requests")),
    topics: ["Refund requests"],
    costUsd,
    embeddingsModel: "openai/text-embedding-3-small",
  });

  beforeEach(() => {
    matching = traceIds(300);
    empty = new Set();
    sent = [];
    topics = MemoryEvaluationTopicsChannel.create();
    topics.answerWith(clustered(0.3));
    windows = MemoryEvaluationBatchWindowRepository.create();
    spent = false;
    checks = [];
    spentModel = undefined;
    lookupFailure = undefined;
    models = {
      "analytics.topic_clustering_embeddings": "openai/text-embedding-3-small",
      "analytics.topic_clustering_llm": "anthropic/claude-haiku",
    };
    confirmed = true;
    costRows = [];
    ledgerFailures = 0;
  });

  /** @scenario "A topic window groups its items once and sends each item with its topic" */
  it("asks the topic module once and sends each item with its topic and conversation", async () => {
    await run();

    expect(topics.calls).toHaveLength(1);
    expect(topics.calls[0]).toMatchObject({ projectId: PROJECT, monitorId: MONITOR });
    expect(topics.calls[0]!.texts).toHaveLength(300);
    expect(topics.calls[0]!.texts[0]).toBe("question of trace-000000");
    expect(sent).toHaveLength(300);
    expect(sent[0]).toMatchObject({
      traceId: "trace-000000",
      threadId: "conversation-of-trace-000000",
      batch: { topic: { kind: "topic", name: "Refund requests" } },
    });
    expect(sent[2]!.batch!.topic).toMatchObject({ kind: "topic", name: null });
  });

  /** @scenario "A topic item's result is its topic name, with the window's cost shared" */
  it("shares the window's cost equally across its items", async () => {
    await run();

    expect(sent.every((item) => item.batch?.topic?.kind === "topic")).toBe(true);
    const shares = sent.map((item) =>
      item.batch?.topic?.kind === "topic" ? item.batch.topic.costUsd : undefined,
    );
    expect(shares.every((share) => Math.abs(share! - 0.001) < 1e-12)).toBe(true);
  });

  /** @scenario "An item with no text is skipped" */
  it("sends an item with no text as having none, and groups only the rest", async () => {
    empty = new Set(["trace-000001"]);

    await run();

    expect(topics.calls[0]!.texts).toHaveLength(299);
    expect(sent[1]!.batch!.topic).toEqual({ kind: "no_text" });
  });

  /** @scenario "A first window with too few items skips each item and says why" */
  it("sends each item with the count and the minimum when there are too few texts", async () => {
    matching = traceIds(6);
    topics.answerWith(async () => ({ kind: "too_few_texts", count: 6, minimum: 10, costUsd: 0 }));

    await run();

    expect(sent).toHaveLength(6);
    expect(sent.map((item) => item.batch?.topic)).toEqual(
      sent.map(() => ({ kind: "too_few_texts", count: 6, minimum: 10 })),
    );
    expect(costRows).toEqual([]);
  });

  /** @scenario "Too few texts after a model change writes the embeddings' cost" */
  it("writes the cost of the embeddings already spent when the skip comes after them", async () => {
    matching = traceIds(6);
    topics.answerWith(async () => ({
      kind: "too_few_texts",
      count: 6,
      minimum: 10,
      costUsd: 0.02,
    }));

    await run();

    expect(costRows.map(({ amount }) => amount)).toEqual([0.02]);
  });

  /** @scenario "An organization nobody confirmed spends nothing on topics" */
  it("asks the topic module nothing and leaves each item to its run's skip", async () => {
    confirmed = false;

    await run();

    expect(topics.calls).toHaveLength(0);
    expect(sent).toHaveLength(300);
    expect(sent.every((item) => item.batch?.topic === undefined)).toBe(true);
  });

  /** @scenario "A topic window reads at most 5,000 items" */
  it("groups and sends 5,000 of 7,000 items and reads limited", async () => {
    matching = traceIds(7_000);

    await run();

    expect(topics.calls[0]!.texts).toHaveLength(5_000);
    expect(sent).toHaveLength(5_000);
    expect(await recorded()).toEqual([
      expect.objectContaining({ status: "limited", sent: 5_000, matched: 7_000 }),
    ]);
  });

  /** @scenario "A spent daily cap stops a topic window before anything is embedded" */
  it("asks the topic module nothing and reads capped", async () => {
    spent = true;

    await run();

    expect(topics.calls).toHaveLength(0);
    expect(sent).toHaveLength(0);
    expect(await recorded()).toEqual([expect.objectContaining({ status: "capped" })]);
  });

  /** @scenario "A provider budget of either model stops a topic window before anything is embedded" */
  it.each([
    ["embeddings", "openai/text-embedding-3-small"],
    ["naming", "anthropic/claude-haiku"],
  ])("asks the topic module nothing when the %s model's budget is spent", async (_role, model) => {
    spentModel = model;

    await run();

    expect(topics.calls).toHaveLength(0);
    expect(sent).toHaveLength(0);
    expect(await recorded()).toEqual([expect.objectContaining({ status: "capped" })]);
  });

  /** @scenario "A project with no topic models still has its other budgets asked" */
  it("asks once without a model when the project has none set", async () => {
    models = {};

    await run();

    expect(checks).toEqual([{ asksEveryBudget: false }, {}]);
  });

  /** @scenario "A topic window's calls name the online evaluation they are made for" */
  it("asks the budgets before the page and before the grouping, and names the evaluation to the topic module", async () => {
    await run();

    expect(checks).toEqual([
      { asksEveryBudget: false },
      { model: "openai/text-embedding-3-small", otherModels: ["anthropic/claude-haiku"] },
    ]);
    expect(topics.calls).toEqual([
      expect.objectContaining({ monitorId: MONITOR, monitorName: expect.any(String) }),
    ]);
  });

  /** @scenario "A topic window writes its cost once" */
  it("writes one cost row under the window's own key and its day", async () => {
    await run();

    expect(costRows).toEqual([
      {
        idempotencyKey: expect.stringMatching(new RegExp(`^${PROJECT}:topics:${MONITOR}:\\d+$`)),
        amount: 0.3,
        capDay: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      },
    ]);
  });

  /** @scenario "A topic window's cost row is written when the first write fails" */
  it("writes the cost row on a second try", async () => {
    ledgerFailures = 1;

    await run();

    expect(costRows.map((row) => row.amount)).toEqual([0.3]);
  });

  /** @scenario "A grouping that fails fails the window with its reason" */
  it("fails the window with the reason and sends no item", async () => {
    topics.answerWith(async () => {
      throw new ModelNotConfiguredError({
        featureKey: "analytics.topic_clustering_embeddings",
        role: "EMBEDDINGS" as never,
        featureDisplayName: "Topic clustering embeddings",
        projectId: PROJECT,
      });
    });

    await run();

    expect(sent).toHaveLength(0);
    const [window] = await recorded();
    expect(window).toMatchObject({
      status: "failed",
      matched: 300,
      error: TOPIC_WINDOW_FAILURE.noEmbeddingsModel,
    });
  });

  /** @scenario "A model lookup that fails fails the window as the grouping's failure" */
  it("fails the window as topic clustering when the models cannot be looked up", async () => {
    lookupFailure = new Error("connection lost");

    await run();

    expect(topics.calls).toHaveLength(0);
    expect(sent).toHaveLength(0);
    const [window] = await recorded();
    expect(window).toMatchObject({ status: "failed", error: TOPIC_WINDOW_FAILURE.unexplained });
  });

  /** @scenario "A grouping that fails after its embeddings writes what they cost" */
  it("writes the cost of the embeddings spent, then fails the window with the reason", async () => {
    topics.answerWith(async () => ({
      kind: "failed",
      costUsd: 0.02,
      error: new ModelNotConfiguredError({
        featureKey: "analytics.topic_clustering_llm",
        role: "FAST",
        featureDisplayName: "Topic clustering",
        projectId: PROJECT,
      }),
    }));

    await run();

    expect(sent).toHaveLength(0);
    expect(costRows.map((row) => row.amount)).toEqual([0.02]);
    const [window] = await recorded();
    expect(window).toMatchObject({ status: "failed", error: TOPIC_WINDOW_FAILURE.noNamingModel });
  });

  describe("when a model refuses or does not answer", () => {
    const aiFailure = ({ role, retryable }: { role: "EMBEDDINGS" | "FAST"; retryable: boolean }) =>
      new AiCallFailedError({
        featureKey:
          role === "EMBEDDINGS"
            ? "analytics.topic_clustering_embeddings"
            : "analytics.topic_clustering_llm",
        role,
        featureDisplayName: "Topic clustering",
        originalErrorMessage: "403 You have insufficient permissions for this operation",
        retryable,
      });

    /** @scenario "A failed topic window names the model that failed" */
    it.each([
      [
        "a key that cannot embed",
        aiFailure({ role: "EMBEDDINGS", retryable: false }),
        "embeddingsRefused",
      ],
      [
        "a naming model that refuses the call",
        aiFailure({ role: "FAST", retryable: false }),
        "namingRefused",
      ],
      [
        "a busy or unavailable embeddings provider",
        aiFailure({ role: "EMBEDDINGS", retryable: true }),
        "embeddingsBusy",
      ],
      [
        "a busy or unavailable naming model",
        aiFailure({ role: "FAST", retryable: true }),
        "namingBusy",
      ],
      [
        "a content filter on the texts",
        new AiContentFilteredError({
          featureKey: "analytics.topic_clustering_llm",
          role: "FAST",
          featureDisplayName: "Topic clustering",
        }),
        "contentFiltered",
      ],
      ["an unexpected error", new Error("socket hang up"), "unexplained"],
    ] as const)("fails the window naming %s", async (_case, failure, reason) => {
      topics.answerWith(async () => ({ kind: "failed", costUsd: 0.02, error: failure }));

      await run();

      expect(sent).toHaveLength(0);
      const [window] = await recorded();
      expect(window).toMatchObject({ status: "failed", error: TOPIC_WINDOW_FAILURE[reason] });
    });
  });
});
