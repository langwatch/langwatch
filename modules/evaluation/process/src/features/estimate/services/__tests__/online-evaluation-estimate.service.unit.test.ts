import {
  AnalyticsApi,
  LangWatchQLNotPermittedError,
  LangWatchQLRateLimitedError,
  type LangWatchQLPassInput,
  type LangWatchQLProtections,
  type LangWatchQLQueryResult,
  type LangWatchQLStatementDescription,
  QueryScanLimitExceededError,
} from "@langwatch/analytics-contract";
import { AuthzApi } from "@langwatch/authz-contract";
import { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import {
  EvaluationApi,
  onlineEvaluationEstimateAsksOf,
  type OnlineEvaluationEstimateInput,
} from "@langwatch/evaluation-contract";
import {
  type DecisionQuestion,
  EvaluatorApi,
  type EvaluatorEngine,
} from "@langwatch/evaluator-contract";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  estimateInstantEvalRequestTokens,
  INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG,
  INSTANT_EVALS_HOSTED_DISABLED_FLAG,
  INSTANT_EVALS_ROUTED_EVERY_CALL_FLAG,
  INSTANT_EVALS_ROUTED_FLAG,
  type InstantEvalJudgeApi,
  instantEvalCostUsd,
  instantEvalPriceUsd,
  SEARCH_ROUTE,
} from "@langwatch/instant-eval-judge-contract";
import {
  DECISION_MODELS,
  type DecisionModelResolution,
  estimateModelCost,
  isOwnDecisionModelId,
  LANGWATCH_EVALS_MODEL_ID,
  LANGWATCH_JUDGE_MODEL_ID,
  getLangWatchListedCallUsd,
  type ModelCost,
  type ModelCostEstimateInput,
  ModelProviderApi,
} from "@langwatch/model-provider-contract";
import { MonitorApi, type MonitorMatchPlan } from "@langwatch/monitor-contract";
import { monitorProcessModule } from "@langwatch/monitor-process";
import { NotificationService } from "@langwatch/notification-contract";
import { bootInstalledProcess } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { testPeer } from "@langwatch/process/testing";
import { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";
import { UserApi } from "@langwatch/user-contract";
import { WorkflowApi } from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import { MemoryOnlineEvaluationEstimateCacheRepository } from "../../../../repositories/memory/memory.online-evaluation-estimate-cache.repository.ts";
import { decisionExtraQuestionsOf } from "../../../../rules/evaluation-decision-questions.rules.ts";
import {
  buildInstantEvalJudgeRequest,
  instantEvalJudgeTextRoomBytes,
} from "../../../../rules/instant-eval-judge-question.rules.ts";
import { EvaluationJudgeRouteService } from "../../../../services/evaluation-judge-route.service.ts";
import { EvaluationJudgeRoutingService } from "../../../../services/evaluation-judge-routing.service.ts";
import { OnlineEvaluationReaderService } from "../../../../services/online-evaluation-reader.service.ts";
import { EvaluationDraftPreconditionService } from "../../../execution/services/evaluation-draft-precondition.service.ts";
import {
  EvaluationEditorFlagService,
  ONLINE_EVALUATIONS_EDITOR_FLAG,
} from "../../../execution/services/evaluation-editor-flag.service.ts";
import {
  LLM_JUDGE_ANSWER_TOKENS,
  LLM_JUDGE_FRAMING_TOKENS,
  priceEstimateCall,
} from "../../rules/online-evaluation-estimate-pricing.rules.ts";
import { ESTIMATE_MATCH_COUNT_LIMIT } from "../../rules/online-evaluation-estimate.rules.ts";
import { OnlineEvaluationEstimateService } from "../online-evaluation-estimate.service.ts";

const OWN_DECISION_MODEL =
  DECISION_MODELS.find(({ id }) => isOwnDecisionModelId(id))?.id ?? "no own decision model";
/** The verdict question a yes or no check on this prompt sends. */
const POLITE = {
  id: "judge",
  kind: "boolean",
  instructions: "Is it polite?",
  criteria: ["the instructions call for true", "the instructions call for false"],
} as const;
const NOW = Temporal.Instant.from("2026-12-13T10:00:00Z");
const VIEWER = {
  canSeeCosts: true,
  canSeeCapturedInput: true,
  catalogue: { permissions: ["traces:view"] },
} as const;

type Condition = MonitorMatchPlan["conditions"][number];

function condition(text: string, kind: Condition["kind"] = "attribute"): Condition {
  return { text, kind, reads: [], runsOn: "arriving_trace", dependsOn: null, filter: null };
}

function planOf(
  conditions: Condition[],
  variables: string[] = [],
  appFunction: string | null = null,
): MonitorMatchPlan {
  return {
    version: 2,
    mode: "streaming",
    conditions,
    end: null,
    reads: [],
    dependsOn: [],
    variables: variables.map((text, index) => ({
      name: `v${index}`,
      appFunction,
      text,
      source: null,
    })),
  };
}

function resultOf(rows: Record<string, unknown>[]): LangWatchQLQueryResult {
  return {
    columns: [],
    rows,
    statistics: { elapsedMs: 1, rowsRead: rows.length, bytesRead: 0, rowsReturned: rows.length },
    diagnostics: [],
    followsTimeWindow: false,
    followsGranularity: false,
  };
}

/** Answers the estimate's LangWatchQL passes from fixed figures, recording every statement. */
function analyticsOf({
  traffic = 700,
  matched = 1_400,
  turns = 0,
  sampleRows = [{ TraceId: "t1", input: "x".repeat(4_000), output: "" }],
  protections = VIEWER,
  refuse,
  failSizing = false,
  failTurns,
  rateLimitAfter = Number.POSITIVE_INFINITY,
}: {
  traffic?: number;
  matched?: number;
  /** Every trace of the matched conversations, for the conversation-level turns count. */
  turns?: number;
  sampleRows?: Record<string, unknown>[];
  protections?: LangWatchQLProtections;
  refuse?: Error;
  failSizing?: boolean;
  /** What the turns count throws, in place of answering. */
  failTurns?: Error;
  /** Executions the project's LangWatchQL rate limit admits before it refuses. */
  rateLimitAfter?: number;
} = {}) {
  const passes: LangWatchQLPassInput[] = [];
  const sizings: string[] = [];
  const bounded: string[] = [];
  const members: string[] = [];
  const credentials: Parameters<AnalyticsApi["resolveApiKeyProtections"]>[0][] = [];
  const analytics = createApiFixture<AnalyticsApi>({
    assertLangWatchQLWithinBounds: async ({ projectId }) => {
      if (bounded.length >= rateLimitAfter) {
        throw new LangWatchQLRateLimitedError({ retryAfterSeconds: 30 });
      }
      bounded.push(projectId);
    },
    resolveRunCaller: async ({ projectId, userId }) => {
      members.push(userId);
      return { project: { id: projectId, lwqlKey: "key" }, protections };
    },
    resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "key" }),
    resolveApiKeyProtections: async (input) => {
      credentials.push(input);
      return protections;
    },
    executeLangWatchQLPass: async (input) => {
      passes.push(input);
      if (refuse) throw refuse;
      if (input.pass.kind === "keys") {
        return resultOf(sampleRows.map((row) => ({ TraceId: row.TraceId })));
      }
      if (input.pass.kind === "page") {
        sizings.push(input.sql);
        if (failSizing) throw new Error("ClickHouse went away");
        return resultOf(sampleRows);
      }
      if (input.sql.includes(" IN (SELECT ")) {
        if (failTurns) throw failTurns;
        return resultOf([{ total: String(turns) }]);
      }
      const isTraffic = input.sql.includes("WHERE OccurredAt");
      return resultOf([{ total: String(isTraffic ? traffic : matched) }]);
    },
  });
  return {
    analytics,
    counts: () => passes.filter((pass) => pass.pass.kind === "count").map((pass) => pass.sql),
    passes,
    sizings,
    bounded,
    members,
    credentials,
  };
}

function serviceOf({
  analytics = analyticsOf(),
  plan = planOf([condition("Attributes['team'] = 'support'")]),
  issues,
  editorOn = true,
  cache = MemoryOnlineEvaluationEstimateCacheRepository.create(),
  price = () => 0,
  estimateCost,
  costs = [],
  managed = false,
  nowMs,
  monitors: monitorsOverride,
  flagsOn = [],
  decisionModel = { kind: "langwatch" },
  searchCall = async () => ({ outcome: "routed", ceilingNanoUsd: 1_000 }),
  isScenarioJudgeConfigured = true,
  judgeEstimate = async ({ route }) =>
    route ? { outcome: "estimated", priceUsd: 0.0042, judgedTokens: 321 } : { outcome: "unrouted" },
  inputs = {},
}: {
  /** Each trace's captured input, which a kept condition reads. */
  inputs?: Record<string, string>;
  analytics?: ReturnType<typeof analyticsOf>;
  plan?: MonitorMatchPlan;
  issues?: { field: "query"; code: string; message: string }[];
  editorOn?: boolean;
  cache?: MemoryOnlineEvaluationEstimateCacheRepository;
  price?: (input: { model: string; promptTokens: number; completionTokens: number }) => number;
  /** The whole price cascade, in place of `price`, which reads no project rule. */
  estimateCost?: (input: ModelCostEstimateInput) => number;
  /** The project's cost rules, or the failure reading them answers. */
  costs?: ModelCost[] | Error;
  /** Whether LangWatch supplies the judge model's provider to the organization. */
  managed?: boolean;
  nowMs?: { value: number };
  /** The monitor module itself, in place of the scripted description. */
  monitors?: Pick<MonitorApi, "describeQuery">;
  /** The judge flags the project's organization has on, beside the editor's. */
  flagsOn?: string[];
  decisionModel?: DecisionModelResolution | Error;
  searchCall?: InstantEvalJudgeApi["routedSearchCall"];
  judgeEstimate?: InstantEvalJudgeApi["routedJudgeEstimate"];
  /** Whether this installation's route table can answer LangWatch Judge. */
  isScenarioJudgeConfigured?: boolean;
} = {}) {
  const described: Parameters<MonitorApi["describeQuery"]>[0][] = [];
  const monitors = createApiFixture<MonitorApi>({
    describeQuery: async (input) => {
      described.push(input);
      return issues ? { valid: false, issues } : { valid: true, matchPlan: plan };
    },
  });
  const routedCalls: Parameters<InstantEvalJudgeApi["routedSearchCall"]>[0][] = [];
  const estimatedCalls: Parameters<InstantEvalJudgeApi["routedJudgeEstimate"]>[0][] = [];
  const resolvedModels: Parameters<ModelProviderApi["resolveDecisionModel"]>[0][] = [];
  const projects = createApiFixture<ProjectApi>({
    findOrganizationId: async () => "organization_1",
  });
  const judgeRouting = EvaluationJudgeRoutingService.create({
    flags: createApiFixture<FeatureFlagApi>({
      isEnabled: async (flagKey) => flagsOn.includes(flagKey),
    }),
  });
  const service = OnlineEvaluationEstimateService.create({
    analytics: analytics.analytics,
    readers: OnlineEvaluationReaderService.create({
      analytics: analytics.analytics,
      traces: createApiFixture<TraceApi>({}),
    }),
    monitors: monitorsOverride ?? monitors,
    modelProviders: createApiFixture<ModelProviderApi>({
      estimateCost: (input) =>
        estimateCost
          ? estimateCost(input)
          : price({
              model: input.model ?? "",
              promptTokens: input.promptTokens ?? 0,
              completionTokens: input.completionTokens ?? 0,
            }),
      listCosts: async () => {
        if (costs instanceof Error) throw costs;
        return costs;
      },
      resolveDecisionModel: async (input) => {
        resolvedModels.push(input);
        if (decisionModel instanceof Error) throw decisionModel;
        return decisionModel;
      },
      isManagedProvider: ({ organizationId, provider }) =>
        managed && organizationId === "organization_1" && provider === "openai",
    }),
    routes: EvaluationJudgeRouteService.create({
      judges: createApiFixture<InstantEvalJudgeApi>({
        routedSearchCall: async (input) => {
          routedCalls.push(input);
          return searchCall(input);
        },
      }),
      judgeRouting,
    }),
    judgeRouting,
    judges: createApiFixture<InstantEvalJudgeApi>({
      isScenarioJudgeConfigured: async () => isScenarioJudgeConfigured,
      routedJudgeEstimate: async (input) => {
        estimatedCalls.push(input);
        return judgeEstimate(input);
      },
    }),
    projects,
    editorFlag: EvaluationEditorFlagService.create({
      flags: createApiFixture<FeatureFlagApi>({
        isEnabled: async (flagKey) => editorOn && flagKey === ONLINE_EVALUATIONS_EDITOR_FLAG,
      }),
      projects,
    }),
    preconditions: EvaluationDraftPreconditionService.create({
      traces: createApiFixture<TraceApi>({
        findSummary: async ({ traceId }) =>
          ({
            attributes: {},
            models: [],
            occurredAt: 0,
            totalDurationMs: 0,
            containsErrorStatus: false,
            computedInput: inputs[traceId] ?? null,
            computedOutput: null,
          }) as never,
        getEvaluationSpans: async () => [],
        getEvaluationEvents: async () => [],
      }),
    }),
    cache,
    now: () => (nowMs ? Temporal.Instant.fromEpochMilliseconds(nowMs.value) : NOW),
  });
  return { service, described, cache, routedCalls, estimatedCalls, resolvedModels };
}

function inputOf(
  overrides: Partial<OnlineEvaluationEstimateInput> = {},
): OnlineEvaluationEstimateInput {
  return {
    projectId: "project_1",
    level: "trace",
    query: "SELECT * FROM traces WHERE Attributes['team'] = 'support'",
    engine: { kind: "code" },
    ...overrides,
  };
}

const BY = { id: "user_1" };

function validOf<T extends { valid: boolean }>(estimate: T): Extract<T, { valid: true }> {
  if (!estimate.valid) throw new Error(`expected a valid estimate: ${JSON.stringify(estimate)}`);
  return estimate as Extract<T, { valid: true }>;
}

const BATCH_QUERY =
  "SELECT TraceId FROM traces WHERE Attributes['team'] = 'support' " +
  "AND OccurredAt >= {dashboard_context_period_start:DateTime64(3)} " +
  "AND OccurredAt < {dashboard_context_period_end:DateTime64(3)}";

/** The statement the editor builds for Batch, judging each conversation. */
const BATCH_CONVERSATION_QUERY =
  "SELECT TraceId, ConversationId FROM conversations " +
  "WHERE LastTraceAt >= {dashboard_context_period_start:DateTime64(3)} " +
  "AND LastTraceAt < {dashboard_context_period_end:DateTime64(3)}";

function periodBound(name: "greaterOrEquals" | "less", parameter: string) {
  return {
    text: `LastTraceAt ${name === "less" ? "<" : ">="} {${parameter}:DateTime64(3)}`,
    expression: {
      kind: "call" as const,
      name,
      arguments: [
        { kind: "column" as const, name: "LastTraceAt" },
        { kind: "parameter" as const, name: parameter, type: "DateTime64(3)" },
      ],
    },
  };
}

const BATCH_CONVERSATION_DESCRIPTION: LangWatchQLStatementDescription = {
  valid: true,
  view: "conversations",
  conditions: [
    periodBound("greaterOrEquals", "dashboard_context_period_start"),
    periodBound("less", "dashboard_context_period_end"),
  ],
  selections: [
    { text: "TraceId", alias: null, appFunction: null },
    { text: "ConversationId", alias: null, appFunction: null },
  ],
  parameters: [
    { name: "dashboard_context_period_start", type: "DateTime64(3)" },
    { name: "dashboard_context_period_end", type: "DateTime64(3)" },
  ],
  hasLimit: false,
};

/** What analytics answers for the batch draft: the team condition and the period parameters. */
const BATCH_DESCRIPTION: LangWatchQLStatementDescription = {
  valid: true,
  view: "traces",
  conditions: [
    {
      text: "Attributes['team'] = 'support'",
      expression: {
        kind: "call",
        name: "equals",
        arguments: [
          {
            kind: "call",
            name: "arrayElement",
            arguments: [
              { kind: "column", name: "Attributes" },
              { kind: "literal", value: "team" },
            ],
          },
          { kind: "literal", value: "support" },
        ],
      },
    },
    {
      text: "OccurredAt >= {dashboard_context_period_start:DateTime64(3)}",
      expression: {
        kind: "call",
        name: "greaterOrEquals",
        arguments: [
          { kind: "column", name: "OccurredAt" },
          { kind: "parameter", name: "dashboard_context_period_start", type: "DateTime64(3)" },
        ],
      },
    },
    {
      text: "OccurredAt < {dashboard_context_period_end:DateTime64(3)}",
      expression: {
        kind: "call",
        name: "less",
        arguments: [
          { kind: "column", name: "OccurredAt" },
          { kind: "parameter", name: "dashboard_context_period_end", type: "DateTime64(3)" },
        ],
      },
    },
  ],
  selections: [{ text: "TraceId", alias: null, appFunction: null }],
  parameters: [
    { name: "dashboard_context_period_start", type: "DateTime64(3)" },
    { name: "dashboard_context_period_end", type: "DateTime64(3)" },
  ],
  hasLimit: false,
};

/** The installed monitor module over memory, query fields on, describing scripted statements. */
function bootMonitors(descriptions: Record<string, LangWatchQLStatementDescription>) {
  return bootInstalledProcess({
    role: "api",
    modules: [monitorProcessModule],
    config: { monitor: { publicBaseUrl: "https://app.langwatch.test" } },
    stores: memoryStores(),
    peers: [
      testPeer({ token: AuthzApi, instance: createApiFixture<AuthzApi>() }),
      testPeer({ token: EvaluatorApi, instance: createApiFixture<EvaluatorApi>() }),
      testPeer({
        token: FeatureFlagApi,
        instance: createApiFixture<FeatureFlagApi>({
          isEnabled: async (flagKey) => flagKey === "release_online_evaluations_editor",
        }),
      }),
      testPeer({ token: EvaluationApi, instance: createApiFixture<EvaluationApi>() }),
      testPeer({ token: WorkflowApi, instance: createApiFixture<WorkflowApi>() }),
      testPeer({
        token: ProjectApi,
        instance: createApiFixture<ProjectApi>({
          findOrganizationId: async () => "organization_1",
        }),
      }),
      testPeer({
        token: AnalyticsApi,
        instance: createApiFixture<AnalyticsApi>({
          describeLangWatchQLStatement: async ({ sql }) => {
            const description = descriptions[sql];
            if (!description) throw new Error(`No description for ${sql}`);
            return description;
          },
        }),
      }),
      testPeer({ token: DataPrivacyApi, instance: createApiFixture<DataPrivacyApi>() }),
      testPeer({ token: ModelProviderApi, instance: createApiFixture<ModelProviderApi>() }),
      testPeer({ token: UserApi, instance: createApiFixture<UserApi>() }),
      testPeer({ token: NotificationService, instance: createApiFixture<NotificationService>() }),
    ],
  });
}

/** A project's cost rule for one model, per token. */
function costRule({
  model,
  input,
  output,
}: {
  model: string;
  input: number;
  output: number;
}): ModelCost {
  return {
    id: `cost_${model}`,
    organizationId: "organization_1",
    projectId: "project_1",
    scopeType: "PROJECT",
    scopeId: "project_1",
    model,
    regex: `^${model.replace(/[/.]/g, "\\$&")}$`,
    inputCostPerToken: input,
    outputCostPerToken: output,
    cacheReadCostPerToken: null,
    cacheCreationCostPerToken: null,
    cacheCreation1hCostPerToken: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}

/** A catalogue rate the project rule must win over. */
const CATALOGUE_GPT_5 = {
  model: "openai/gpt-5",
  regex: "^openai\\/gpt-5$",
  inputCostPerToken: 1e-5,
  outputCostPerToken: 4e-5,
};

describe("OnlineEvaluationEstimateService", () => {
  describe("when the project is quiet", () => {
    /** @scenario "A quiet project is counted over the last 7 days" */
    it("counts the last 7 days and divides by 7", async () => {
      const { service } = serviceOf();
      const estimate = validOf(await service.estimate(inputOf(), BY));
      expect(estimate.window.days).toBe(7);
      expect(estimate.window.start).toBe("2026-12-06T10:00:00Z");
      expect(estimate.matched).toEqual({ perDay: 200, isAtLeast: false });
      expect(estimate.calls).toEqual({ perDay: 200, isAtLeast: false });
      expect(estimate.traces).toEqual({ perDay: 700, isAtLeast: false });
      expect(estimate.isCached).toBe(false);
    });
  });

  /** @scenario "A busy project is counted over the last 24 hours" */
  it("counts the last 24 hours when the project sends more than 100,000 traces a day", async () => {
    const analytics = analyticsOf({ traffic: 100_001, matched: 300 });
    const { service } = serviceOf({ analytics });
    const estimate = validOf(await service.estimate(inputOf(), BY));
    expect(estimate.window.days).toBe(1);
    expect(estimate.traces).toEqual({ perDay: 100_000, isAtLeast: true });
    expect(estimate.matched.perDay).toBe(300);
    const [traffic] = analytics.passes;
    expect(traffic?.pass).toEqual({ kind: "count", limit: 100_001 });
    expect(analytics.passes[1]?.parameters).toEqual({
      online_estimate_from: "2026-12-12 10:00:00.000",
      online_estimate_to: "2026-12-13 10:00:00.000",
    });
  });

  /** @scenario "Sampling scales the calls but not the matches" */
  it("scales the calls by the sample", async () => {
    const { service } = serviceOf();
    const estimate = validOf(await service.estimate(inputOf({ sample: 0.25 }), BY));
    expect(estimate.matched.perDay).toBe(200);
    expect(estimate.calls.perDay).toBe(50);
  });

  /** @scenario "A count that reaches its cap reads as a floor" */
  it("reads a count past the match cap as a floor of the cap over the window", async () => {
    const analytics = analyticsOf({ matched: 1_000_001 });
    const { service } = serviceOf({ analytics });
    const estimate = validOf(await service.estimate(inputOf(), BY));
    expect(estimate.matched).toEqual({ perDay: 1_000_000 / 7, isAtLeast: true });
    expect(estimate.calls.isAtLeast).toBe(true);
    expect(analytics.passes[1]?.pass).toEqual({ kind: "count", limit: 1_000_001 });
  });

  /** @scenario "The cost estimate counts no model calls for the query engine" */
  it("counts the matches of a query engine draft but no model calls and no cost", async () => {
    const analytics = analyticsOf({ traffic: 700, matched: 14_000 });
    const { service } = serviceOf({ analytics, price: () => 0.001 });

    const estimate = validOf(await service.estimate(inputOf({ engine: { kind: "query" } }), BY));

    expect(estimate.matched).toEqual({ perDay: 2_000, isAtLeast: false });
    expect(estimate.calls).toEqual({ perDay: 0, isAtLeast: false });
    expect(estimate.costPerDayUsd).toBe(0);
  });

  /** @scenario "A project with no traffic estimates zero at the default size" */
  it("estimates zero matches at the default size when nothing was sent", async () => {
    const analytics = analyticsOf({ traffic: 0, matched: 0, sampleRows: [] });
    const { service } = serviceOf({ analytics, price: () => 0.001 });
    const estimate = validOf(
      await service.estimate(inputOf({ engine: { kind: "llm_judge", model: "openai/gpt-5" } }), BY),
    );
    expect(estimate.matched.perDay).toBe(0);
    expect(estimate.costPerDayUsd).toBe(0);
    expect(estimate.pricing.sizedFrom).toBe("default");
    expect(analytics.sizings).toEqual([]);
  });

  describe("when the draft names its engine", () => {
    /** @scenario "An LLM judge is priced at its model's rate" */
    it("prices an LLM judge at its model's rate for the sampled text plus the judge prompt", async () => {
      const seen: { model: string; promptTokens: number; completionTokens: number }[] = [];
      const { service } = serviceOf({
        price: (input) => {
          seen.push(input);
          return input.model === "openai/gpt-5" ? input.promptTokens * 1e-6 : 0;
        },
      });
      const estimate = validOf(
        await service.estimate(
          inputOf({ engine: { kind: "llm_judge", model: "openai/gpt-5", prompt: "abcd" } }),
          BY,
        ),
      );
      const promptTokens = Math.ceil((4_000 + 4) / 4) + LLM_JUDGE_FRAMING_TOKENS;
      expect(seen[0]).toEqual({
        model: "openai/gpt-5",
        promptTokens,
        completionTokens: LLM_JUDGE_ANSWER_TOKENS,
      });
      expect(estimate.pricing).toEqual({
        basis: "model_rate",
        tokensPerCall: promptTokens,
        sizedFrom: "sample",
      });
      expect(estimate.costPerCallUsd).toBeCloseTo(promptTokens * 1e-6);
      expect(estimate.costPerDayUsd).toBeCloseTo(promptTokens * 1e-6 * 200);
    });

    /** @scenario "A draft is priced on the side most sampled traces take" */
    it("leaves out a condition's side that most sampled traces do not take", async () => {
      const prompt = `Grade it.{% if v0 %}${"x".repeat(4_000)}{% endif %}`;
      const tokensWith = async (v0: string) => {
        const { service } = serviceOf({
          analytics: analyticsOf({ sampleRows: [{ TraceId: "t1", v0, v1: "y".repeat(400) }] }),
          plan: planOf([condition("Attributes['team'] = 'support'")], ["CapturedInput", "Models"]),
        });
        const engine = { kind: "llm_judge" as const, model: "openai/gpt-5", prompt };
        return validOf(await service.estimate(inputOf({ engine }), BY)).pricing.tokensPerCall;
      };

      expect(await tokensWith("")).toBe(Math.ceil(409 / 4) + LLM_JUDGE_FRAMING_TOKENS);
      expect(await tokensWith("abcd")).toBe(Math.ceil(4_413 / 4) + LLM_JUDGE_FRAMING_TOKENS);
    });

    /** @scenario "The same text is counted in the tokens each judge model bills" */
    it.each([
      { model: "anthropic/claude-opus-5-6", times: 1.54 },
      { model: "bedrock/eu.anthropic.claude-sonnet-5", times: 1.54 },
      { model: "anthropic/claude-opus-4-7", times: 1.54 },
      { model: "anthropic/claude-haiku-4-5-20251001", times: 1 },
      { model: "anthropic/claude-opus-4-20250514", times: 1 },
      { model: "anthropic/claude-3-5-sonnet-20241022", times: 1 },
      { model: "openai/gpt-5", times: 1 },
    ])("counts $times times the four-byte tokens on $model", ({ model, times }) => {
      const answered: number[] = [];
      const price = priceEstimateCall({
        engine: { kind: "llm_judge", model },
        textBytes: 8_000,
        priceModelCall: ({ completionTokens }) => answered.push(completionTokens),
      });

      expect(price.tokensPerCall).toBe(Math.ceil((2_000 + LLM_JUDGE_FRAMING_TOKENS) * times));
      expect(answered[0]).toBe(Math.ceil(LLM_JUDGE_ANSWER_TOKENS * times));
    });

    describe("when the sampled traces hold images and audio clips", () => {
      const refsOf = (...kinds: string[]) =>
        JSON.stringify(kinds.map((kind) => ({ kind, url: `/api/files/project_1/${kind}` })));
      const rowsOf = (input: string, output = "") => [
        {
          TraceId: "t1",
          input: "x".repeat(4_000),
          online_estimate_input_media: input,
          online_estimate_output_media: output,
        },
      ];
      const estimateOf = async (model: string, sampleRows: Record<string, unknown>[]) => {
        const seen: ModelCostEstimateInput[] = [];
        const { service } = serviceOf({
          analytics: analyticsOf({ sampleRows }),
          estimateCost: (input) => {
            seen.push(input);
            return 0.001;
          },
        });
        const engine = { kind: "llm_judge" as const, model };
        const estimate = validOf(await service.estimate(inputOf({ engine }), BY));
        return { call: seen[0], estimate };
      };
      const TEXT_TOKENS = 1_000 + LLM_JUDGE_FRAMING_TOKENS;
      const AUDIO = "gen_ai.usage.input_audio_tokens";

      /** @scenario "The images and audio an LLM judge reads are priced" */
      it("prices an image as input tokens and a clip as a minute of audio", async () => {
        const rows = rowsOf(refsOf("image", "audio", "video"), refsOf("image"));

        const { call, estimate } = await estimateOf("gemini/gemini-3.8-flash", rows);

        // The output names the input's image again, so the call carries it once.
        expect(call).toMatchObject({
          promptTokens: TEXT_TOKENS + 1_600,
          attrs: { [AUDIO]: 60 * 32 },
        });
        expect(estimate.pricing.tokensPerCall).toBe(TEXT_TOKENS + 1_600 + 1_920);
      });

      /** @scenario "The images and audio an LLM judge reads are priced" */
      it("leaves out what the model does not read", async () => {
        const rows = rowsOf(refsOf("image", "audio"));

        const hearsNothing = await estimateOf("openai/gpt-6-luna", rows);
        const readsText = await estimateOf("deepseek/deepseek-chat", rows);

        expect(hearsNothing.call?.promptTokens).toBe(TEXT_TOKENS + 1_600);
        expect(hearsNothing.call?.attrs).toEqual({});
        expect(readsText.call?.promptTokens).toBe(TEXT_TOKENS);
        expect(readsText.call?.attrs).toEqual({});
      });

      /** @scenario "The images and audio an LLM judge reads are priced" */
      it("counts less text where the files fill the model's window", () => {
        const engine = { kind: "llm_judge" as const, model: "openai/gpt-audio" };
        const priceOf = (clips: number) =>
          priceEstimateCall({
            engine,
            textBytes: 10_000_000,
            media: { images: 0, clips },
            priceModelCall: () => 1,
          });

        expect(priceOf(8).tokensPerCall).toBe(priceOf(0).tokensPerCall);
        expect(priceOf(0).tokensPerCall).toBeLessThan(128_000);
      });

      /** @scenario "The images and audio an LLM judge reads are priced" */
      it("counts no more files than one judge call carries", () => {
        const engine = { kind: "llm_judge" as const, model: "gemini/gemini-3.8-flash" };
        const media = { images: 30, clips: 10 };

        const price = priceEstimateCall({ engine, textBytes: 0, media, priceModelCall: () => 1 });

        expect(price.tokensPerCall).toBe(LLM_JUDGE_FRAMING_TOKENS + 6 * 1_600 + 2 * 1_920);
      });
    });

    /** @scenario "An LLM judge on an unknown model is not priced" */
    it("leaves an LLM judge on an unknown model unpriced but still counts it", async () => {
      const { service } = serviceOf({ price: () => 0 });
      const estimate = validOf(
        await service.estimate(
          inputOf({ engine: { kind: "llm_judge", model: "acme/house-model" } }),
          BY,
        ),
      );
      expect(estimate.costPerCallUsd).toBeNull();
      expect(estimate.costPerDayUsd).toBeNull();
      expect(estimate.pricing.basis).toBe("unpriced");
      expect(estimate.calls.perDay).toBe(200);
    });

    /** @scenario "An LLM judge is priced at the project's cost rule for its model" */
    it("prices an LLM judge at the project's own rule over the catalogue rate", async () => {
      const { service } = serviceOf({
        costs: [costRule({ model: "openai/gpt-5", input: 2e-6, output: 8e-6 })],
        estimateCost: (input) => estimateModelCost(input, [CATALOGUE_GPT_5]),
      });
      const estimate = validOf(
        await service.estimate(
          inputOf({ engine: { kind: "llm_judge", model: "openai/gpt-5", prompt: "abcd" } }),
          BY,
        ),
      );
      const promptTokens = Math.ceil((4_000 + 4) / 4) + LLM_JUDGE_FRAMING_TOKENS;
      expect(estimate.pricing.basis).toBe("model_rate");
      expect(estimate.costPerCallUsd).toBeCloseTo(
        promptTokens * 2e-6 + LLM_JUDGE_ANSWER_TOKENS * 8e-6,
      );
    });

    /** @scenario "An LLM judge is priced at the project's cost rule for its model" */
    it("prices a model only a project rule names, and a rule of zero at zero", async () => {
      const free = serviceOf({
        costs: [costRule({ model: "acme/house-model", input: 0, output: 0 })],
        estimateCost: (input) => estimateModelCost(input, []),
      });
      const estimate = validOf(
        await free.service.estimate(
          inputOf({ engine: { kind: "llm_judge", model: "acme/house-model" } }),
          BY,
        ),
      );
      expect(estimate.costPerCallUsd).toBe(0);
      expect(estimate.pricing.basis).toBe("model_rate");
    });

    /** @scenario "An LLM judge on a provider LangWatch supplies is priced at the catalogue rate" */
    it("prices a judge on a managed provider at the catalogue rate, not the project's rule", async () => {
      const { service } = serviceOf({
        costs: [costRule({ model: "openai/gpt-5", input: 2e-6, output: 8e-6 })],
        estimateCost: (input) => estimateModelCost(input, [CATALOGUE_GPT_5]),
        managed: true,
      });
      const estimate = validOf(
        await service.estimate(
          inputOf({ engine: { kind: "llm_judge", model: "openai/gpt-5", prompt: "abcd" } }),
          BY,
        ),
      );
      const promptTokens = Math.ceil((4_000 + 4) / 4) + LLM_JUDGE_FRAMING_TOKENS;
      expect(estimate.costPerCallUsd).toBeCloseTo(
        promptTokens * 1e-5 + LLM_JUDGE_ANSWER_TOKENS * 4e-5,
      );
    });

    /** @scenario "An LLM judge on a provider LangWatch supplies is priced at the catalogue rate" */
    it("leaves an unlisted judge model on a managed provider unpriced despite a project rule", async () => {
      const { service } = serviceOf({
        costs: [costRule({ model: "openai/acme-judge", input: 1e-3, output: 2e-3 })],
        estimateCost: (input) => estimateModelCost(input, []),
        managed: true,
      });
      const estimate = validOf(
        await service.estimate(
          inputOf({ engine: { kind: "llm_judge", model: "openai/acme-judge" } }),
          BY,
        ),
      );
      expect(estimate.costPerCallUsd).toBeNull();
      expect(estimate.pricing.basis).toBe("unpriced");
    });

    /** @scenario "A project cost rule that would price an LLM judge below zero is ignored" */
    it("prices a judge at the catalogue rate when the project's rule would make it negative", async () => {
      const { service } = serviceOf({
        costs: [costRule({ model: "openai/gpt-5", input: -1e-4, output: 8e-6 })],
        estimateCost: (input) => estimateModelCost(input, [CATALOGUE_GPT_5]),
      });
      const estimate = validOf(
        await service.estimate(
          inputOf({ engine: { kind: "llm_judge", model: "openai/gpt-5", prompt: "abcd" } }),
          BY,
        ),
      );
      const promptTokens = Math.ceil((4_000 + 4) / 4) + LLM_JUDGE_FRAMING_TOKENS;
      expect(estimate.costPerCallUsd).toBeCloseTo(
        promptTokens * 1e-5 + LLM_JUDGE_ANSWER_TOKENS * 4e-5,
      );
    });

    /** @scenario "Cost rules that cannot be read leave an LLM judge unpriced" */
    it("leaves an LLM judge unpriced when the project's cost rules cannot be read", async () => {
      const { service } = serviceOf({
        costs: new Error("database went away"),
        estimateCost: (input) => estimateModelCost(input, [CATALOGUE_GPT_5]),
      });
      const estimate = validOf(
        await service.estimate(
          inputOf({ engine: { kind: "llm_judge", model: "openai/gpt-5" } }),
          BY,
        ),
      );
      expect(estimate.costPerCallUsd).toBeNull();
      expect(estimate.pricing.basis).toBe("unpriced");
      expect(estimate.calls.perDay).toBe(200);
    });

    /** @scenario "Instant Evals is priced at the decision rate" */
    it("prices Instant Evals at the decision rate for the text and the questions", async () => {
      const { service } = serviceOf();
      const estimate = validOf(
        await service.estimate(
          inputOf({ engine: { kind: "decision", prompt: "Is it polite?", questions: 2 } }),
          BY,
        ),
      );
      const inputTokens = estimateInstantEvalRequestTokens({
        text: "x".repeat(4_000),
        questions: [POLITE, { id: "question_1", kind: "boolean", instructions: "Is it polite?" }],
      });
      expect(estimate.pricing.basis).toBe("decision_rate");
      expect(estimate.pricing.tokensPerCall).toBe(inputTokens);
      expect(estimate.costPerCallUsd).toBeCloseTo(
        instantEvalPriceUsd({ costUsd: instantEvalCostUsd({ inputTokens }) }),
      );
    });

    describe("given the routed Instant flag is on", () => {
      const flagsOn: string[] = [INSTANT_EVALS_ROUTED_FLAG];
      const yesNo = { kind: "decision", prompt: "Is it polite?" } as const;

      /** @scenario "A draft the judge would route is priced at the judge's own expected charge" */
      it("prices a yes or no judge at what the search route is expected to charge", async () => {
        const { service, routedCalls, estimatedCalls } = serviceOf({ flagsOn });
        const estimate = validOf(await service.estimate(inputOf({ engine: yesNo }), BY));
        const call = { text: "x".repeat(4_000), questions: [POLITE] };

        expect(estimate.pricing).toMatchObject({
          basis: "decision_rate",
          detail: "routed_judge_price",
          tokensPerCall: 321,
        });
        expect(estimate.costPerCallUsd).toBeCloseTo(0.0042, 10);
        expect(estimate.costPerDayUsd).toBeCloseTo(0.0042 * 200, 8);
        expect(routedCalls).toEqual([call]);
        expect(estimatedCalls).toEqual([{ route: SEARCH_ROUTE, ...call }]);
      });

      /** @scenario "The estimate asks the judge's route rule with the kinds the draft asks" */
      it("routes a score, a category and a reason where every call routes", async () => {
        const engine = {
          ...yesNo,
          resultType: "score",
          extraQuestions: [{ kind: "boolean", instructions: "Did it apologise?" }],
          reasons: [{ name: "rude" }],
        } satisfies OnlineEvaluationEstimateInput["engine"];
        const { service, routedCalls, estimatedCalls } = serviceOf({
          flagsOn: [INSTANT_EVALS_ROUTED_EVERY_CALL_FLAG],
        });
        const estimate = validOf(await service.estimate(inputOf({ engine }), BY));

        expect(estimate.pricing.detail).toBe("routed_judge_price");
        expect(routedCalls[0]?.coverage).toBe("every_call");
        expect(routedCalls[0]?.questions.map(({ kind }) => kind)).toEqual([
          "score",
          "boolean",
          "category",
        ]);
        expect(estimatedCalls[0]?.questions).toEqual(routedCalls[0]?.questions);
      });

      /** @scenario "With no hosted classifier every hosted draft is priced as routed, flags off" */
      it("prices a routed call with the flags off where the table is the only answer", async () => {
        const { service, estimatedCalls } = serviceOf({
          searchCall: async () => ({
            outcome: "routed",
            ceilingNanoUsd: 1_000,
            isOnlyAnswer: true,
          }),
        });
        const estimate = validOf(await service.estimate(inputOf({ engine: yesNo }), BY));

        expect(estimate.pricing.detail).toBe("routed_judge_price");
        expect(estimatedCalls[0]?.route).toEqual(SEARCH_ROUTE);
      });

      /** @scenario "With no hosted classifier every hosted draft is priced as routed, flags off" */
      it("asks the judge with no route when the route cannot be read", async () => {
        const { service, estimatedCalls } = serviceOf({
          searchCall: () => Promise.reject(new Error("leaf down")),
          judgeEstimate: async () => ({
            outcome: "estimated",
            priceUsd: 0.0042,
            judgedTokens: 321,
          }),
        });
        const estimate = validOf(await service.estimate(inputOf({ engine: yesNo }), BY));

        expect(estimatedCalls[0]).not.toHaveProperty("route");
        expect(estimate.costPerCallUsd).toBeCloseTo(0.0042, 10);
      });

      /** @scenario "Turning the routed Instant flag on or off reprices a cached draft" */
      it("reprices a cached draft each time the flag changes, over the cached counts", async () => {
        const cache = MemoryOnlineEvaluationEstimateCacheRepository.create();
        const ask = async (on: string[]) => {
          const { service } = serviceOf({ flagsOn: on, cache });
          return validOf(await service.estimate(inputOf({ engine: yesNo }), BY));
        };
        const before = await ask([]);
        const routed = await ask(flagsOn);
        const after = await ask([]);

        expect(before.pricing.basis).toBe("decision_rate");
        expect(routed).toMatchObject({
          isCached: true,
          matched: before.matched,
          pricing: { detail: "routed_judge_price" },
        });
        expect(routed.costPerCallUsd).toBeCloseTo(0.0042, 10);
        expect(after).toEqual({ ...before, isCached: true });
      });

      const own: DecisionModelResolution = {
        kind: "own",
        model: OWN_DECISION_MODEL,
        wire: "openai_decisions",
        providerModel: "own-model",
        endpoint: "https://api.openai.com/v1/decisions",
        authHeader: "bearer",
        apiKey: "customer-key",
      };
      const unroutedCalls: {
        name: string;
        setup: Parameters<typeof serviceOf>[0];
      }[] = [
        {
          name: "is one the route table does not route",
          setup: { searchCall: async () => ({ outcome: "unrouted" }) },
        },
        {
          name: "cannot read its decision model",
          setup: { decisionModel: new Error("database went away") },
        },
        {
          name: "cannot read the route table",
          setup: { searchCall: () => Promise.reject(new Error("leaf down")) },
        },
      ];
      /** @scenario "A decision call that would not be routed keeps the decision rate" */
      it.each(unroutedCalls)("keeps the decision rate when the call $name", async ({ setup }) => {
        const ask = async (options: Parameters<typeof serviceOf>[0]) =>
          validOf(await serviceOf(options).service.estimate(inputOf({ engine: yesNo }), BY));
        const unrouted = await ask({ flagsOn: [] });

        expect(unrouted.pricing.basis).toBe("decision_rate");
        expect(await ask({ flagsOn, ...setup })).toEqual(unrouted);
      });

      /** @scenario "A decision call that would not be routed keeps the decision rate" */
      it("resolves the picked own model as the judge does, and a hosted pick by the project", async () => {
        const { service, resolvedModels } = serviceOf({ flagsOn, decisionModel: own });
        await service.estimate(inputOf({ engine: { ...yesNo, model: own.model } }), BY);
        await service.estimate(
          inputOf({ engine: { ...yesNo, model: LANGWATCH_EVALS_MODEL_ID } }),
          BY,
        );

        expect(resolvedModels).toEqual([
          { projectId: "project_1", model: own.model },
          { projectId: "project_1" },
        ]);
      });

      /** @scenario "The routed Instant flag changes no other engine's estimate" */
      it.each([
        { kind: "llm_judge", model: "openai/gpt-5", prompt: "Is it polite?" },
        { kind: "code" },
        { kind: "query" },
        { kind: "specialised" },
      ] as const)("leaves the $kind engine as it was and asks no route", async (engine) => {
        const price = () => 0.002;
        const off = await serviceOf({ price }).service.estimate(inputOf({ engine }), BY);
        const { service, resolvedModels, routedCalls } = serviceOf({ price, flagsOn });

        expect(await service.estimate(inputOf({ engine }), BY)).toEqual(off);
        expect(resolvedModels).toEqual([]);
        expect(routedCalls).toEqual([]);
      });
    });

    describe("given the draft is on LangWatch Judge", () => {
      const engine = {
        kind: "decision",
        model: LANGWATCH_JUDGE_MODEL_ID,
        prompt: "Is it polite?",
      } as const;

      /** @scenario "A draft on LangWatch Judge is priced at its listed price" */
      /** @scenario "The same text is counted in the tokens each judge model bills" */
      it("prices the call at the listed price for its size, whatever the router says", async () => {
        const { service, estimatedCalls, routedCalls } = serviceOf({
          flagsOn: ["release_langwatch_judge_preview", "release_instant_evals_judge_router"],
        });
        const estimate = validOf(await service.estimate(inputOf({ engine }), BY));
        const inputTokens = estimate.pricing.tokensPerCall ?? 0;

        // 4,000 bytes of text at four bytes a token, then the question and the request's envelope.
        expect(inputTokens).toBeGreaterThan(1_000);
        expect(inputTokens).toBeLessThan(1_300);
        expect(estimate.pricing).toMatchObject({
          basis: "decision_rate",
          detail: "routed_judge_price",
        });
        expect(estimate.costPerCallUsd).toBe(
          getLangWatchListedCallUsd({ id: LANGWATCH_JUDGE_MODEL_ID, inputTokens }),
        );
        expect(estimatedCalls).toEqual([]);
        expect(routedCalls).toEqual([]);
      });

      /** @scenario "A draft no hosted model may answer has no price" */
      it.each([
        { flagsOn: [] as string[] },
        { flagsOn: ["release_langwatch_judge_preview", INSTANT_EVALS_HOSTED_DISABLED_FLAG] },
        { flagsOn: ["release_langwatch_judge_preview", INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG] },
        { flagsOn: ["release_langwatch_judge_preview"], isScenarioJudgeConfigured: false },
      ])("has no price where a run of it is refused, with $flagsOn", async (given) => {
        const { service } = serviceOf(given);
        const estimate = validOf(await service.estimate(inputOf({ engine }), BY));

        expect(estimate.pricing).toMatchObject({ basis: "unpriced", detail: "hosted_off" });
        expect(estimate.costPerDayUsd).toBeNull();
      });
    });

    describe("given the judge router flag is on and the draft is on LangWatch Evals", () => {
      const flagsOn: string[] = ["release_instant_evals_judge_router"];
      const engine = {
        kind: "decision",
        model: LANGWATCH_EVALS_MODEL_ID,
        prompt: "Is it polite?",
      } as const;

      /** @scenario "A draft the judge would route is priced at the judge's own expected charge" */
      it("prices the call at what the judge says it would charge", async () => {
        const { service, estimatedCalls, routedCalls } = serviceOf({ flagsOn });
        const estimate = validOf(await service.estimate(inputOf({ engine }), BY));

        expect(estimate.pricing).toMatchObject({
          basis: "decision_rate",
          detail: "routed_judge_price",
          tokensPerCall: 321,
        });
        expect(estimate.costPerCallUsd).toBeCloseTo(0.0042, 10);
        expect(estimate.costPerDayUsd).toBeCloseTo(0.0042 * 200, 8);
        expect(estimatedCalls).toEqual([
          { route: { job: "llm_judge" }, text: "x".repeat(4_000), questions: [POLITE] },
        ]);
        expect(routedCalls).toEqual([]);
      });

      /** @scenario "A draft the judge would route is priced at the judge's own expected charge" */
      it("hands the judge each question's kind, so it prices the slot the charge takes", async () => {
        const { service, estimatedCalls } = serviceOf({ flagsOn });
        const estimate = validOf(
          await service.estimate(
            inputOf({
              engine: {
                ...engine,
                resultType: "score",
                extraQuestions: [{ kind: "boolean", instructions: "Did it apologise?" }],
                reasons: [{ name: "rude" }],
              },
            }),
            BY,
          ),
        );

        expect(estimate.pricing.detail).toBe("routed_judge_price");
        expect(estimatedCalls[0]?.questions.map(({ kind }) => kind)).toEqual([
          "score",
          "boolean",
          "category",
        ]);
      });

      /** @scenario "A decision call is priced on each question's own words" */
      it.each([
        { name: "short questions beside a long prompt", prompt: 3_000, question: 20 },
        { name: "long questions beside a short prompt", prompt: 20, question: 1_900 },
      ])("asks the price of the request a run sends for $name", async (length) => {
        const prompt = `Read the {{conversation}}. ${"p".repeat(length.prompt)}`;
        const words = (at: number) => `${at} ${"q".repeat(length.question)}`;
        const questions: DecisionQuestion[] = [
          { id: "question_1", kind: "boolean", instructions: words(1) },
          { id: "question_2", kind: "score", instructions: words(2), range: { min: 1, max: 10 } },
          {
            id: "question_3",
            kind: "category",
            instructions: words(3),
            options: [
              { name: "refund", description: "They asked for their money back" },
              { name: "delivery", description: "" },
            ],
          },
          { id: "question_4", kind: "boolean", instructions: words(4) },
        ];
        const reasons = { options: [{ name: "rude", description: "It insults" }], askWhen: "fail" };
        const categories = [
          { name: "billing", description: "About an invoice" },
          { name: "other", description: "Anything else" },
        ];
        const stored = { kind: "decision", resultType: "category", questions, reasons } as const;
        const sent = buildInstantEvalJudgeRequest({
          judge: { evaluatorType: "langevals/llm_category", settings: { prompt, categories } },
          inputs: { named: [{ name: "conversation", text: "x".repeat(4_000) }] },
          extraQuestions: decisionExtraQuestionsOf({
            engine: stored as EvaluatorEngine,
            verdictInstructions: prompt,
          }),
        });
        if (sent.kind !== "ask") throw new Error("the run asks nothing");
        const { service, estimatedCalls } = serviceOf({ flagsOn });
        await service.estimate(
          inputOf({
            engine: {
              kind: "decision",
              model: LANGWATCH_EVALS_MODEL_ID,
              prompt,
              ...onlineEvaluationEstimateAsksOf({
                engine: stored as Extract<EvaluatorEngine, { kind: "decision" }>,
                settings: { categories },
              }),
            },
          }),
          BY,
        );

        expect(estimatedCalls[0]?.questions).toEqual(sent.questions);
      });

      /** @scenario "A score with one bound is priced on the scale a run asks" */
      it.each([
        { name: "only the highest", settings: { max: 5 }, range: { min: 0, max: 5 } },
        { name: "only the lowest", settings: { min: -3 }, range: { min: -3, max: 1 } },
      ])("fills in the bound left out where $name is set", async ({ settings, range }) => {
        const { service, estimatedCalls } = serviceOf({ flagsOn });
        const asks = onlineEvaluationEstimateAsksOf({ engine: { resultType: "score" }, settings });
        await service.estimate(inputOf({ engine: { ...engine, ...asks } }), BY);

        expect(estimatedCalls[0]?.questions).toMatchObject([{ kind: "score", range }]);
      });

      /** @scenario "No estimate writes out more levels than a judge asks" */
      it("prices a verdict on a very wide scale on ten levels, as a run asks it", async () => {
        const { service, estimatedCalls } = serviceOf({ flagsOn });
        const range = { min: 0, max: 1_000_000_000 };
        await service.estimate(inputOf({ engine: { ...engine, resultType: "score", range } }), BY);

        expect(estimatedCalls[0]?.questions).toMatchObject([
          { kind: "score", range: { min: 1, max: 10 } },
        ]);
      });

      /** @scenario "A draft that only counts its questions is priced with the prompt for each" */
      it("repeats the prompt for each question that is counted and not named", async () => {
        const { service, estimatedCalls } = serviceOf({ flagsOn });
        await service.estimate(inputOf({ engine: { ...engine, questions: 3 } }), BY);

        const repeated = { kind: "boolean", instructions: engine.prompt };
        expect(estimatedCalls[0]?.questions).toEqual([
          POLITE,
          { id: "question_1", ...repeated },
          { id: "question_2", ...repeated },
        ]);
      });

      /** @scenario "A draft no hosted model may answer has no price" */
      it.each([{ flagsOn: [] as string[] }, { flagsOn }])(
        "has no price where the hosted model is off for the organization, with $flagsOn",
        async ({ flagsOn: routing }) => {
          const { service, estimatedCalls, routedCalls } = serviceOf({
            flagsOn: [...routing, INSTANT_EVALS_HOSTED_DISABLED_FLAG],
          });
          const estimate = validOf(await service.estimate(inputOf({ engine }), BY));

          expect(estimate.pricing).toMatchObject({ basis: "unpriced", detail: "hosted_off" });
          expect(estimate.pricing.tokensPerCall).toBeGreaterThan(1_000);
          expect(estimate.costPerCallUsd).toBeNull();
          expect(estimate.costPerDayUsd).toBeNull();
          expect(estimatedCalls).toEqual([]);
          expect(routedCalls).toEqual([]);
        },
      );

      /** @scenario "A decision call is priced on the text the judge sends" */
      it("asks for the text cut to the room its questions leave", async () => {
        const { service, estimatedCalls } = serviceOf({
          flagsOn,
          analytics: analyticsOf({
            sampleRows: [{ TraceId: "t1", input: "x".repeat(300_000), output: "" }],
          }),
        });
        await service.estimate(inputOf({ engine }), BY);

        const roomBytes = instantEvalJudgeTextRoomBytes({ questions: [POLITE] });
        expect(roomBytes).toBeLessThan(100_000);
        expect(estimatedCalls[0]?.text).toHaveLength(roomBytes);
      });

      /** @scenario "A decision call is priced on the text the judge sends" */
      it("prices a language model that reads the whole text no higher than the room allows", async () => {
        const usdPerCharacter = 0.000_001;
        const { service } = serviceOf({
          flagsOn,
          analytics: analyticsOf({
            sampleRows: [{ TraceId: "t1", input: "x".repeat(300_000), output: "" }],
          }),
          judgeEstimate: async ({ text }) => ({
            outcome: "estimated",
            judgedTokens: text.length,
            priceUsd: text.length * usdPerCharacter,
          }),
        });
        const estimate = validOf(await service.estimate(inputOf({ engine }), BY));

        const roomBytes = instantEvalJudgeTextRoomBytes({ questions: [POLITE] });
        expect(estimate.costPerCallUsd).toBeCloseTo(roomBytes * usdPerCharacter, 9);
      });

      /** @scenario "A draft the judge would route is priced at the judge's own expected charge" */
      it("leaves the call unpriced where the judge knows no price for it", async () => {
        const { service } = serviceOf({
          flagsOn,
          judgeEstimate: async () => ({ outcome: "unpriced", judgedTokens: 321 }),
        });
        const estimate = validOf(await service.estimate(inputOf({ engine }), BY));

        expect(estimate.pricing).toMatchObject({ basis: "unpriced", tokensPerCall: 321 });
        expect(estimate.costPerCallUsd).toBeNull();
        expect(estimate.costPerDayUsd).toBeNull();
      });

      const unreadable: {
        name: string;
        judgeEstimate: InstantEvalJudgeApi["routedJudgeEstimate"];
      }[] = [
        {
          name: "says the call is not routed",
          judgeEstimate: async () => ({ outcome: "unrouted" }),
        },
        {
          name: "cannot be read",
          judgeEstimate: () => Promise.reject(new Error("judge went away")),
        },
      ];
      /** @scenario "A draft the judge would route is priced at the judge's own expected charge" */
      it.each(unreadable)(
        "keeps the decision rate when the judge $name",
        async ({ judgeEstimate }) => {
          const { service } = serviceOf({ flagsOn, judgeEstimate });
          const estimate = validOf(await service.estimate(inputOf({ engine }), BY));

          expect(estimate.pricing.basis).toBe("decision_rate");
        },
      );

      /** @scenario "A draft on the organization's own decision model is not priced at our rate" */
      it("leaves the project's own decision model unpriced, never at the hosted rate", async () => {
        const { service, estimatedCalls, routedCalls } = serviceOf({
          flagsOn,
          decisionModel: { kind: "own", model: OWN_DECISION_MODEL } as DecisionModelResolution,
        });
        const estimate = validOf(await service.estimate(inputOf({ engine }), BY));

        expect(estimate.pricing).toMatchObject({ basis: "unpriced", detail: "own_model" });
        expect(estimate.costPerCallUsd).toBeNull();
        expect(estimate.costPerDayUsd).toBeNull();
        expect(estimate.pricing.tokensPerCall).toBeGreaterThan(0);
        expect(estimatedCalls).toEqual([]);
        expect(routedCalls).toEqual([]);
      });

      /** @scenario "A draft on an own decision model that cannot run is not said to be billed" */
      it("leaves an own model whose key is unavailable unpriced and says it cannot run", async () => {
        const { service } = serviceOf({
          decisionModel: {
            kind: "own_unavailable",
            model: OWN_DECISION_MODEL,
            reason: "provider_missing",
          } as DecisionModelResolution,
        });
        const estimate = validOf(await service.estimate(inputOf({ engine }), BY));

        expect(estimate.pricing).toMatchObject({ basis: "unpriced", detail: "own_unavailable" });
        expect(estimate.costPerCallUsd).toBeNull();
        expect(estimate.costPerDayUsd).toBeNull();
      });
    });

    /** @scenario "With the routed Instant flag off a yes or no judge keeps the decision rate" */
    it("keeps the decision rate for a yes or no judge while the routed Instant flag is off", async () => {
      const { service, routedCalls, estimatedCalls } = serviceOf();
      const engine = { kind: "decision", prompt: "Is it polite?", questions: 2 } as const;
      const estimate = await service.estimate(inputOf({ engine }), BY);

      expect(validOf(estimate).pricing.basis).toBe("decision_rate");
      // The table is asked with the flags off too: it may name no hosted classifier.
      expect(routedCalls.map(({ coverage }) => coverage)).toEqual([undefined]);
      expect(estimatedCalls.map(({ route }) => route)).toEqual([undefined]);
    });

    /** @scenario "A code check costs nothing" */
    it("prices a code check at nothing and reads no sample", async () => {
      const analytics = analyticsOf();
      const { service } = serviceOf({ analytics });
      const estimate = validOf(await service.estimate(inputOf({ engine: { kind: "code" } }), BY));
      expect(estimate.costPerCallUsd).toBe(0);
      expect(estimate.costPerDayUsd).toBe(0);
      expect(estimate.pricing).toEqual({
        basis: "no_model_call",
        tokensPerCall: null,
        sizedFrom: null,
      });
      expect(analytics.passes.some((pass) => pass.pass.kind === "keys")).toBe(false);
      expect(analytics.sizings).toEqual([]);
    });

    /** @scenario "PII detection is priced at the PII model's rate per character" */
    it("prices PII detection at the PII model's published rate for the sampled text", async () => {
      const { service } = serviceOf();
      const estimate = validOf(await service.estimate(inputOf({ engine: { kind: "pii" } }), BY));
      expect(estimate.pricing.basis).toBe("model_rate");
      expect(estimate.pricing.tokensPerCall).toBeNull();
      expect(estimate.costPerCallUsd).toBeCloseTo(4_000 * 0.0000005);
    });

    /** @scenario "An agent or specialised evaluator is not priced" */
    it("leaves a specialised evaluator unpriced", async () => {
      const { service } = serviceOf();
      const estimate = validOf(
        await service.estimate(inputOf({ engine: { kind: "specialised" } }), BY),
      );
      expect(estimate.costPerCallUsd).toBeNull();
      expect(estimate.pricing.basis).toBe("unpriced");
    });
  });

  describe("when the draft was estimated before", () => {
    /** @scenario "The same WHERE written differently is answered from the cache" */
    it("answers the same conditions in another order and spacing from the cache", async () => {
      const analytics = analyticsOf();
      const first = serviceOf({
        analytics,
        plan: planOf([condition("a = 1"), condition("b  =  'x  y'")]),
      });
      await first.service.estimate(inputOf(), BY);
      const countsBefore = analytics.counts().length;
      const again = serviceOf({
        analytics,
        cache: first.cache,
        plan: planOf([condition("b = 'x  y'"), condition("a\n=\n1")]),
      });
      const estimate = validOf(await again.service.estimate(inputOf(), BY));
      expect(estimate.isCached).toBe(true);
      expect(estimate.matched.perDay).toBe(200);
      expect(analytics.counts().length).toBe(countsBefore);
    });

    /** @scenario "A cached estimate runs nothing against the rate limit" */
    it("counts nothing against the rate limit when the estimate is cached", async () => {
      const analytics = analyticsOf();
      const { service } = serviceOf({ analytics });
      await service.estimate(inputOf(), BY);
      const spent = analytics.bounded.length;
      const again = validOf(await service.estimate(inputOf(), BY));
      expect(again.isCached).toBe(true);
      expect(analytics.bounded).toHaveLength(spent);
    });

    /** @scenario "A changed condition is counted again and reuses the sampled size" */
    it("counts a changed condition again and reuses the call size", async () => {
      const analytics = analyticsOf();
      const engine = { kind: "llm_judge", model: "openai/gpt-5" } as const;
      const first = serviceOf({ analytics, plan: planOf([condition("a = 1")]) });
      await first.service.estimate(inputOf({ engine }), BY);
      const again = serviceOf({
        analytics,
        cache: first.cache,
        plan: planOf([condition("a = 2")]),
      });
      const estimate = validOf(await again.service.estimate(inputOf({ engine }), BY));
      expect(estimate.isCached).toBe(false);
      expect(analytics.counts().filter((sql) => sql.includes("(a = 2)"))).toHaveLength(1);
      expect(analytics.sizings).toHaveLength(1);
      expect(estimate.pricing.sizedFrom).toBe("sample");
    });

    /** @scenario "A changed filter is sampled again for a prompt with a condition" */
    it("samples the new filter's traces for a prompt with a condition", async () => {
      const prompt = `Grade it.{% if v0 %}${"x".repeat(4_000)}{% endif %}`;
      const engine = { kind: "llm_judge", model: "openai/gpt-5", prompt } as const;
      const columns = ["CapturedInput", "CapturedOutput"];
      const first = serviceOf({
        analytics: analyticsOf({ sampleRows: [{ TraceId: "t1", v0: "hi", v1: "" }] }),
        plan: planOf([condition("a = 1")], columns),
      });
      const again = serviceOf({
        analytics: analyticsOf({ sampleRows: [{ TraceId: "t2", v0: "", v1: "hi" }] }),
        cache: first.cache,
        plan: planOf([condition("a = 2")], columns),
      });
      const tokensOf = async ({ service }: typeof first) =>
        validOf(await service.estimate(inputOf({ engine }), BY)).pricing.tokensPerCall ?? 0;

      expect(await tokensOf(first)).toBeGreaterThan(1_000);
      expect(await tokensOf(again)).toBeLessThan(1_000);
    });

    /** @scenario "A cached count expires after 5 minutes" */
    it("counts again once 5 minutes have passed", async () => {
      const analytics = analyticsOf();
      const clock = { value: NOW.epochMilliseconds };
      const cache = MemoryOnlineEvaluationEstimateCacheRepository.create({
        nowMs: () => clock.value,
      });
      const { service } = serviceOf({ analytics, cache, nowMs: clock });
      await service.estimate(inputOf(), BY);
      clock.value += 4 * 60_000;
      expect(validOf(await service.estimate(inputOf(), BY)).isCached).toBe(true);
      clock.value += 60_000;
      expect(validOf(await service.estimate(inputOf(), BY)).isCached).toBe(false);
    });

    /** @scenario "Viewers with different protections never share a count" */
    it("counts again for a viewer who sees less", async () => {
      const sees = analyticsOf();
      const first = serviceOf({ analytics: sees });
      await first.service.estimate(inputOf(), BY);
      const seesLess = analyticsOf({ protections: { ...VIEWER, canSeeCosts: false } });
      const again = serviceOf({ analytics: seesLess, cache: first.cache });
      const estimate = validOf(await again.service.estimate(inputOf(), { id: "user_2" }));
      expect(estimate.isCached).toBe(false);
      expect(seesLess.counts()).toHaveLength(2);
    });

    /** @scenario "A viewer who cannot see tool calls never shares a count with one who can" */
    it("counts again for a viewer who cannot see tool calls", async () => {
      const first = serviceOf({ analytics: analyticsOf() });
      await first.service.estimate(inputOf(), BY);
      const toolsHidden = analyticsOf({
        protections: { ...VIEWER, contentCategories: { tools: { canSee: false } } },
      });
      const again = serviceOf({ analytics: toolsHidden, cache: first.cache });
      const estimate = validOf(await again.service.estimate(inputOf(), { id: "user_2" }));
      expect(estimate.isCached).toBe(false);
      expect(toolsHidden.counts()).toHaveLength(2);
    });

    /** @scenario "An unreachable cache still answers the estimate" */
    it("counts and answers when the cache cannot be reached", async () => {
      const analytics = analyticsOf();
      const cache = MemoryOnlineEvaluationEstimateCacheRepository.create({ refuse: true });
      const { service } = serviceOf({ analytics, cache });
      const estimate = validOf(await service.estimate(inputOf(), BY));
      expect(estimate.matched.perDay).toBe(200);
      expect(analytics.counts()).toHaveLength(2);
    });
  });

  describe("when the draft cannot be counted", () => {
    /** @scenario "An unparseable query answers its issues and runs no count" */
    it("answers the query issues and runs no count", async () => {
      const analytics = analyticsOf();
      const issues = [
        { field: "query" as const, code: "PARSE_FAILED", message: "Could not parse." },
      ];
      const { service } = serviceOf({ analytics, issues });
      expect(await service.estimate(inputOf({ query: "SELEC" }), BY)).toEqual({
        valid: false,
        issues,
      });
      expect(analytics.passes).toEqual([]);
    });

    /** @scenario "A query the viewer may not run answers the refusal as issues" */
    it("answers a LangWatchQL refusal as query issues", async () => {
      const refusal = new LangWatchQLNotPermittedError([
        {
          code: "GATED_COLUMN",
          clause: "filter",
          message: "You may not read CapturedInput.",
          hint: "Ask for content access.",
        },
      ]);
      const { service } = serviceOf({ analytics: analyticsOf({ refuse: refusal }) });
      expect(await service.estimate(inputOf(), BY)).toEqual({
        valid: false,
        issues: [
          { field: "query", code: "GATED_COLUMN", message: "You may not read CapturedInput." },
        ],
      });
    });

    /** @scenario "A count past the scan limit answers the refusal as an issue" */
    it("answers a scan-limit refusal as a query issue", async () => {
      const refusal = new QueryScanLimitExceededError();
      const { service } = serviceOf({ analytics: analyticsOf({ refuse: refusal }) });
      expect(await service.estimate(inputOf(), BY)).toEqual({
        valid: false,
        issues: [{ field: "query", code: "query_scan_limit_exceeded", message: refusal.message }],
      });
    });

    /** @scenario "A member over the LangWatchQL rate limit gets a refusal" */
    it("counts every pass against the rate limit and answers a limit hit as an issue", async () => {
      const analytics = analyticsOf({ rateLimitAfter: 1 });
      const { service } = serviceOf({ analytics });
      expect(await service.estimate(inputOf(), BY)).toEqual({
        valid: false,
        issues: [expect.objectContaining({ field: "query", code: "lwql_rate_limited" })],
      });
      expect(analytics.bounded).toEqual(["project_1"]);
      expect(analytics.passes).toHaveLength(1);
    });

    /** @scenario "A rate limit hit while sizing the call answers as an issue" */
    it("answers a rate limit hit by the sample read as an issue, not a default size", async () => {
      // Traffic and the match count pass the limit; the sample's first read is refused.
      const analytics = analyticsOf({ rateLimitAfter: 2 });
      const { service } = serviceOf({ analytics });
      const estimate = await service.estimate(
        inputOf({ engine: { kind: "llm_judge", model: "openai/gpt-5" } }),
        BY,
      );
      expect(estimate).toEqual({
        valid: false,
        issues: [expect.objectContaining({ field: "query", code: "lwql_rate_limited" })],
      });
      expect(analytics.passes).toHaveLength(2);
      expect(analytics.sizings).toEqual([]);
    });

    it("lets any other failure through", async () => {
      const { service } = serviceOf({ analytics: analyticsOf({ refuse: new Error("boom") }) });
      await expect(service.estimate(inputOf(), BY)).rejects.toThrow("boom");
    });

    /** @scenario "A failed sample read prices at the default size" */
    it("prices at the default size when reading the sample fails", async () => {
      const { service } = serviceOf({
        analytics: analyticsOf({ failSizing: true }),
        price: (input) => (input.model === "gpt-5" ? 0.002 : 0),
      });
      const estimate = validOf(
        await service.estimate(
          inputOf({ engine: { kind: "llm_judge", model: "openai/gpt-5" } }),
          BY,
        ),
      );
      expect(estimate.pricing.sizedFrom).toBe("default");
      expect(estimate.costPerCallUsd).toBe(0.002);
    });

    /** @scenario "The estimate is unavailable while the editor flag is off" */
    it("answers an issue and describes nothing while the editor flag is off", async () => {
      const analytics = analyticsOf();
      const { service, described } = serviceOf({ analytics, editorOn: false });
      const estimate = await service.estimate(inputOf(), BY);
      expect(estimate).toEqual({
        valid: false,
        issues: [expect.objectContaining({ code: "online_evaluations_editor_unavailable" })],
      });
      expect(described).toEqual([]);
      expect(analytics.passes).toEqual([]);
    });
  });

  /** @scenario "A conversation evaluation counts conversations, not traces" */
  it("counts conversation groups at conversation level", async () => {
    const analytics = analyticsOf();
    const { service } = serviceOf({ analytics });
    await service.estimate(inputOf({ level: "conversation" }), BY);
    expect(analytics.counts()[1]).toContain("GROUP BY");
  });

  /** A conversation-level LLM judge: the draft whose call reads every turn. */
  const CONVERSATION_JUDGE = inputOf({
    level: "conversation",
    engine: { kind: "llm_judge", model: "openai/gpt-5" },
  });

  describe("when a conversation-level call reads every turn", () => {
    /** @scenario "A conversation call is sized as every turn of the conversation" */
    it("sizes one call as the sampled trace times the turns a matched conversation holds", async () => {
      const seen: number[] = [];
      const analytics = analyticsOf({ matched: 1_400, turns: 4_200 });
      const { service } = serviceOf({
        analytics,
        price: ({ promptTokens }) => {
          seen.push(promptTokens);
          return promptTokens * 1e-6;
        },
      });
      const estimate = validOf(
        await service.estimate(
          inputOf({ level: "conversation", engine: { kind: "llm_judge", model: "openai/gpt-5" } }),
          BY,
        ),
      );
      const promptTokens = Math.ceil((4_000 * 3) / 4) + LLM_JUDGE_FRAMING_TOKENS;
      expect(estimate.pricing.tokensPerCall).toBe(promptTokens);
      expect(seen[0]).toBe(promptTokens);
      expect(analytics.counts().some((sql) => sql.includes(" IN (SELECT "))).toBe(true);
    });

    /** @scenario "The examples a judge reads are priced" */
    it("adds the examples once to a call of many turns", async () => {
      const { service } = serviceOf({
        analytics: analyticsOf({ matched: 1_400, turns: 4_200 }),
        price: ({ promptTokens }) => promptTokens * 1e-6,
      });
      const engine = { kind: "llm_judge", model: "openai/gpt-5", examplesBytes: 2_000 } as const;
      const estimate = validOf(
        await service.estimate(inputOf({ level: "conversation", engine }), BY),
      );
      expect(estimate.pricing.tokensPerCall).toBe(
        Math.ceil((4_000 * 3 + 2_000) / 4) + LLM_JUDGE_FRAMING_TOKENS,
      );
    });

    /** @scenario "A failed turns read sizes a conversation call as one trace" */
    it("sizes the call as one trace when the turns read fails", async () => {
      const analytics = analyticsOf({ turns: 4_200, failTurns: new Error("ClickHouse went away") });
      const { service } = serviceOf({
        analytics,
        price: ({ promptTokens }) => promptTokens * 1e-6,
      });
      const estimate = validOf(await service.estimate(CONVERSATION_JUDGE, BY));
      expect(estimate.pricing.tokensPerCall).toBe(Math.ceil(4_000 / 4) + LLM_JUDGE_FRAMING_TOKENS);
    });

    /** @scenario "A rate limit hit while counting the turns answers as an issue" */
    it("answers the rate limit when the turns read is refused", async () => {
      const analytics = analyticsOf({
        turns: 4_200,
        failTurns: new LangWatchQLRateLimitedError({ retryAfterSeconds: 30 }),
      });
      const { service } = serviceOf({ analytics });
      expect(await service.estimate(CONVERSATION_JUDGE, BY)).toMatchObject({
        valid: false,
        issues: [expect.objectContaining({ field: "query", code: "lwql_rate_limited" })],
      });
    });

    /** @scenario "A second ask reuses the counted turns" */
    it("reads the turns from the cache on a second ask", async () => {
      const first = serviceOf({
        analytics: analyticsOf({ matched: 1_400, turns: 4_200 }),
        price: ({ promptTokens }) => promptTokens * 1e-6,
      });
      const sized = validOf(await first.service.estimate(CONVERSATION_JUDGE, BY));
      const second = analyticsOf({ matched: 1_400, turns: 1_400 });
      const { service } = serviceOf({
        analytics: second,
        cache: first.cache,
        price: ({ promptTokens }) => promptTokens * 1e-6,
      });
      const again = validOf(await service.estimate(CONVERSATION_JUDGE, BY));
      expect(again.pricing.tokensPerCall).toBe(sized.pricing.tokensPerCall);
      expect(second.counts().some((sql) => sql.includes(" IN (SELECT "))).toBe(false);
    });

    /** @scenario "A conversation call whose turns count saturates is left unpriced" */
    it("leaves the call unpriced when the turns count reaches its limit", async () => {
      const analytics = analyticsOf({ matched: 500_000, turns: ESTIMATE_MATCH_COUNT_LIMIT + 1 });
      const { service } = serviceOf({
        analytics,
        price: ({ promptTokens }) => promptTokens * 1e-6,
      });
      const estimate = validOf(
        await service.estimate(
          inputOf({ level: "conversation", engine: { kind: "llm_judge", model: "openai/gpt-5" } }),
          BY,
        ),
      );
      expect(estimate.pricing.basis).toBe("unpriced");
      expect(estimate.costPerCallUsd).toBeNull();
      expect(estimate.costPerDayUsd).toBeNull();
    });

    /** @scenario "A conversation call whose turns count saturates is left unpriced" */
    it("leaves a hosted decision model call unpriced, not an own model's, when the turns saturate", async () => {
      const { service } = serviceOf({
        analytics: analyticsOf({ matched: 500_000, turns: ESTIMATE_MATCH_COUNT_LIMIT + 1 }),
      });
      const estimate = validOf(
        await service.estimate(
          inputOf({ level: "conversation", engine: { kind: "decision", prompt: "Is it polite?" } }),
          BY,
        ),
      );
      expect(estimate.pricing).toMatchObject({ basis: "unpriced", tokensPerCall: null });
      expect(estimate.costPerDayUsd).toBeNull();
    });

    /** @scenario "A conversation call is sized as every turn of the conversation" */
    it("counts no turns at trace level, nor for a code check", async () => {
      const trace = analyticsOf({ turns: 4_200 });
      await serviceOf({ analytics: trace }).service.estimate(
        inputOf({ engine: { kind: "llm_judge", model: "openai/gpt-5" } }),
        BY,
      );
      const code = analyticsOf({ turns: 4_200 });
      await serviceOf({ analytics: code }).service.estimate(inputOf({ level: "conversation" }), BY);
      for (const analytics of [trace, code]) {
        expect(analytics.counts().some((sql) => sql.includes(" IN (SELECT "))).toBe(false);
      }
    });
  });

  /** @scenario "A batch over conversations counts conversations, not traces" */
  it("counts a batch over conversations on the conversations view, one over traces on traces", async () => {
    const overConversations = analyticsOf();
    const conversations = await serviceOf({
      analytics: overConversations,
      plan: planOf([condition("TraceCount >= 2")]),
    }).service.estimate(
      inputOf({ level: "batch", query: "SELECT TraceId, ConversationId FROM conversations" }),
      BY,
    );
    const counted = overConversations.counts()[1];
    expect(counted).toContain("FROM conversations WHERE (TraceCount >= 2)");
    expect(counted).toContain("LastTraceAt >=");
    expect(counted).not.toContain("FROM traces");

    const overTraces = analyticsOf();
    const traces = await serviceOf({ analytics: overTraces }).service.estimate(
      inputOf({ level: "batch", query: "SELECT TraceId FROM traces" }),
      BY,
    );
    expect(overTraces.counts()[1]).not.toContain("GROUP BY");
    expect(conversations).toMatchObject({ valid: true, matchedUnit: "conversation" });
    expect(traces).toMatchObject({ valid: true, matchedUnit: "trace" });
  });

  /** @scenario "A batch over conversations counts conversations, not traces" */
  it("counts the editor's batch over conversations without its LastTraceAt window", async () => {
    const runtime = await bootMonitors({
      [BATCH_CONVERSATION_QUERY]: BATCH_CONVERSATION_DESCRIPTION,
    });
    try {
      const analytics = analyticsOf();
      const { service } = serviceOf({ analytics, monitors: runtime.service(MonitorApi) });
      const estimate = await service.estimate(
        inputOf({ level: "batch", query: BATCH_CONVERSATION_QUERY }),
        BY,
      );
      expect(estimate.valid).toBe(true);
      expect(analytics.counts()[1]).toContain("FROM conversations");
      expect(analytics.counts()[1]).not.toContain("dashboard_context_period");
    } finally {
      await runtime.stop();
    }
  });

  /** @scenario "A batch over conversations counts conversations, not traces" */
  it("reads the turns and sizes a call from the traces of the matched conversations", async () => {
    const analytics = analyticsOf({ turns: 6 });
    await serviceOf({ analytics, plan: planOf([condition("TraceCount >= 2")]) }).service.estimate(
      inputOf({
        level: "batch",
        query: "SELECT TraceId, ConversationId FROM conversations",
        engine: { kind: "llm_judge", model: "openai/gpt-5" },
      }),
      BY,
    );
    const statements = analytics.passes.map((pass) => pass.sql);
    const overMatched = statements.filter((sql) =>
      sql.includes("IN (SELECT ConversationId FROM conversations WHERE (TraceCount >= 2)"),
    );
    expect(overMatched.length).toBeGreaterThanOrEqual(2);
    expect(statements.filter((sql) => sql.includes("FROM traces WHERE (TraceCount"))).toEqual([]);
  });

  /** @scenario "A batch evaluation's period condition is left out of the count" */
  it("counts a batch draft without its period condition", async () => {
    const analytics = analyticsOf();
    const { service } = serviceOf({
      analytics,
      plan: planOf([
        condition("a = 1"),
        condition("OccurredAt >= {dashboard_context_period_start:DateTime64(3)}", "period"),
      ]),
    });
    await service.estimate(inputOf({ level: "batch" }), BY);
    expect(analytics.counts()[1]).not.toContain("dashboard_context_period_start");
  });

  /** @scenario "A batch draft is described with a nominal schedule" */
  it("describes a batch draft with a schedule so the query alone is judged", async () => {
    const { service, described } = serviceOf();
    const estimate = await service.estimate(inputOf({ level: "batch" }), BY);
    expect(estimate.valid).toBe(true);
    expect(described[0]?.schedule).toEqual({ cron: "0 0 * * *", timezone: "UTC", windowDays: 1 });
  });

  /** @scenario "A batch draft is described with a nominal schedule" */
  it("passes the monitor module's own batch checks with the nominal schedule", async () => {
    const runtime = await bootMonitors({ [BATCH_QUERY]: BATCH_DESCRIPTION });
    try {
      const { service } = serviceOf({ monitors: runtime.service(MonitorApi) });
      const estimate = await service.estimate(inputOf({ level: "batch", query: BATCH_QUERY }), BY);
      expect(estimate.valid).toBe(true);
    } finally {
      await runtime.stop();
    }
  });

  describe("when the call is sized", () => {
    const judge = { engine: { kind: "llm_judge", model: "openai/gpt-5" } } as const;

    /** @scenario "A variable that calls an app function is priced at the default size" */
    it("prices the default size without reading a variable that calls an app function", async () => {
      const analytics = analyticsOf();
      const { service } = serviceOf({
        analytics,
        plan: planOf(
          [condition("a = 1")],
          ["eval(CapturedInput, 'Is it polite?') AS polite"],
          "eval",
        ),
      });
      const estimate = validOf(await service.estimate(inputOf(judge), BY));
      expect(estimate.pricing.sizedFrom).toBe("default");
      expect(analytics.passes.some((pass) => pass.pass.kind === "keys")).toBe(false);
      expect(analytics.sizings).toEqual([]);
    });

    /** @scenario "The sampled text is read as a page that judges nothing" */
    it("reads the sampled variables as a page pass with eval functions off", async () => {
      const analytics = analyticsOf();
      const { service } = serviceOf({ analytics });
      await service.estimate(inputOf(judge), BY);
      const page = analytics.passes.find((pass) => pass.pass.kind === "page");
      expect(page?.pass).toEqual({ kind: "page", traceIds: ["t1"] });
      expect(page?.isInstantEvalsEnabled).toBe(false);
    });

    /** @scenario "Empty sampled text is priced at the default size" */
    it("prices the default size when the sampled text is empty", async () => {
      const analytics = analyticsOf({ sampleRows: [{ TraceId: "t1", input: "", output: "" }] });
      const { service } = serviceOf({ analytics });
      const estimate = validOf(await service.estimate(inputOf(judge), BY));
      expect(estimate.pricing.sizedFrom).toBe("default");
    });

    /** @scenario "A default size is cached like a sampled one" */
    it("does not sample again for a default size within its cache time", async () => {
      const analytics = analyticsOf({ traffic: 0, matched: 0, sampleRows: [] });
      const first = serviceOf({ analytics, plan: planOf([condition("a = 1")]) });
      await first.service.estimate(inputOf(judge), BY);
      const again = serviceOf({
        analytics,
        cache: first.cache,
        plan: planOf([condition("a = 2")]),
      });
      const estimate = validOf(await again.service.estimate(inputOf(judge), BY));
      expect(estimate.pricing.sizedFrom).toBe("default");
      expect(analytics.passes.filter((pass) => pass.pass.kind === "keys")).toHaveLength(1);
    });
  });

  /** @scenario "A cache that does not answer in time is a miss" */
  it("counts and answers when the cache never answers", async () => {
    const analytics = analyticsOf();
    const silent = MemoryOnlineEvaluationEstimateCacheRepository.create();
    const hanging = Object.assign(silent, {
      find: () => new Promise<unknown>(() => undefined),
      save: () => new Promise<void>(() => undefined),
    });
    const { service } = serviceOf({ analytics, cache: hanging });
    const estimate = validOf(await service.estimate(inputOf(), BY));
    expect(estimate.matched.perDay).toBe(200);
  });
});

describe("given a draft that kept conditions from its earlier setup", () => {
  const preconditions: OnlineEvaluationEstimateInput["preconditions"] = [
    { field: "input", rule: "contains", value: "order" },
  ];
  const inputs = { t1: "my order", t2: "hello", t3: "hi", t4: "order 12" };
  const sampleRows = Object.keys(inputs).map((TraceId) => ({ TraceId }));

  /** @scenario "The estimate counts only the matches the kept conditions let through" */
  it("counts the matches that meet them, once for the cache", async () => {
    const analytics = analyticsOf({ matched: 4, sampleRows });
    const { service } = serviceOf({ analytics, inputs });

    const estimate = validOf(await service.estimate(inputOf({ preconditions }), BY));
    const again = validOf(await service.estimate(inputOf({ preconditions }), BY));
    const without = validOf(await service.estimate(inputOf(), BY));

    expect(estimate.matched.perDay).toBeCloseTo(2 / 7);
    expect(estimate.calls.perDay).toBeCloseTo(2 / 7);
    expect(again.matched).toEqual(estimate.matched);
    expect(analytics.passes.filter((pass) => pass.pass.kind === "keys")).toHaveLength(1);
    expect(without.matched.perDay).toBeCloseTo(4 / 7);
  });

  /** @scenario "The estimate counts only the matches the kept conditions let through" */
  it("applies the share the checked matches give to the rest", async () => {
    const analytics = analyticsOf({ matched: 1_400, sampleRows });
    const { service } = serviceOf({ analytics, inputs });

    const estimate = validOf(await service.estimate(inputOf({ preconditions }), BY));

    expect(estimate.matched).toEqual({ perDay: 100, isAtLeast: false });
  });

  /** @scenario "An estimate scaled by the kept conditions is a minimum only when the count was" */
  it("keeps at least from a count that stopped at its limit, and says it when none was met", async () => {
    const capped = { matched: 1_000_001, sampleRows };
    const { service } = serviceOf({ analytics: analyticsOf(capped), inputs });
    const estimate = validOf(await service.estimate(inputOf({ preconditions }), BY));
    expect(estimate.matched).toEqual({ perDay: 1_000_000 / 7 / 2, isAtLeast: true });
    expect(estimate.calls.isAtLeast).toBe(true);

    const exact = serviceOf({ analytics: analyticsOf({ matched: 1_000_000, sampleRows }), inputs });
    const whole = validOf(await exact.service.estimate(inputOf({ preconditions }), BY));
    expect(whole.matched).toEqual({ perDay: 1_000_000 / 7 / 2, isAtLeast: false });

    const none = serviceOf({ analytics: analyticsOf(capped), inputs: {} });
    const unseen = validOf(await none.service.estimate(inputOf({ preconditions }), BY));
    expect(unseen.matched).toEqual({ perDay: 0, isAtLeast: true });
  });

  /** @scenario "A conversation's estimate checks the conditions on the conversations it counts" */
  it("checks one trace of each conversation, and none without one", async () => {
    const analytics = analyticsOf({ matched: 4, sampleRows });
    const { service } = serviceOf({ analytics, inputs });

    await service.estimate(inputOf({ level: "conversation", preconditions }), BY);

    const checked = analytics.passes.find(({ pass }) => pass.kind === "keys");
    expect(checked?.sql).toContain("!= '' GROUP BY");
    expect(checked?.sql).toBe(analytics.counts()[1]);
  });

  /** @scenario "The estimate of a condition no trace meets is zero" */
  it("counts nothing and reads no trace for a condition no trace meets", async () => {
    const analytics = analyticsOf({ matched: 1_400, sampleRows });
    const { service } = serviceOf({ analytics, inputs });
    const unmet: typeof preconditions = [
      { field: "traces.error", rule: "is", value: "query_only" },
    ];

    const estimate = validOf(await service.estimate(inputOf({ preconditions: unmet }), BY));

    expect(estimate.matched).toEqual({ perDay: 0, isAtLeast: false });
    expect(analytics.passes.some(({ pass }) => pass.kind === "keys")).toBe(false);

    const capped = serviceOf({
      analytics: analyticsOf({ matched: 1_000_001, sampleRows }),
      inputs,
    });
    const none = validOf(await capped.service.estimate(inputOf({ preconditions: unmet }), BY));
    expect(none.matched).toEqual({ perDay: 0, isAtLeast: false });
    expect(none.calls).toMatchObject({ perDay: 0, isAtLeast: false });
  });

  /** @scenario "A batch's estimate leaves the kept conditions out, as it runs" */
  it("counts every match at batch level", async () => {
    const analytics = analyticsOf({ matched: 1_400, sampleRows });
    const { service } = serviceOf({ analytics, inputs });

    const estimate = validOf(
      await service.estimate(inputOf({ level: "batch", preconditions }), BY),
    );

    expect(estimate.matched.perDay).toBe(200);
  });
});

describe("when the last price of a draft is read back", () => {
  const priced = {
    level: "trace",
    sample: 0.5,
    engine: { kind: "llm_judge", model: "openai/gpt-5" },
  } as const;
  const asker = { askerId: BY.id };

  /** @scenario "The last price is found again for exactly the same draft" */
  it("answers what the same person was quoted, and counts nothing", async () => {
    const analytics = analyticsOf();
    const { service } = serviceOf({ analytics, price: () => 0.001 });
    const estimate = validOf(await service.estimate(inputOf(priced), BY));
    const passes = analytics.passes.length;

    const spaced = inputOf({ ...priced, query: `${inputOf().query}  `, preconditions: [] });

    expect(estimate.costPerDayUsd).toBeGreaterThan(0);
    await expect(service.findLastPrices(spaced, asker)).resolves.toEqual([
      { costPerDayUsd: estimate.costPerDayUsd, isAtLeast: false },
    ]);
    expect(analytics.passes).toHaveLength(passes);
  });

  const otherDrafts: [string, Partial<OnlineEvaluationEstimateInput>][] = [
    ["query", { query: "SELECT * FROM traces WHERE Attributes['team'] = 'sales'" }],
    ["level", { level: "conversation" }],
    ["share", { sample: 1 }],
    ["judge model", { engine: { kind: "llm_judge", model: "openai/gpt-5-mini" } }],
    ["prompt", { engine: { ...priced.engine, prompt: "Is it polite?" } }],
    ["kept condition", { preconditions: [{ field: "input", rule: "contains", value: "order" }] }],
    ["project", { projectId: "project_2" }],
  ];

  /** @scenario "The last price is not found for any other draft" */
  it.each(otherDrafts)("answers nothing for another %s", async (_part, other) => {
    const { service } = serviceOf({ price: () => 0.001 });
    await service.estimate(inputOf(priced), BY);

    await expect(service.findLastPrices(inputOf({ ...priced, ...other }), asker)).resolves.toEqual(
      [],
    );
  });

  /** @scenario "The last price is only shown to who was quoted it" */
  it("answers a key's owner, and no other person", async () => {
    const { service } = serviceOf({ price: () => 0.001 });
    const credential = {
      kind: "apiKey",
      apiKeyId: "key_1",
      userId: "user_1",
      organizationId: "organization_1",
      projectId: "project_1",
      teamId: "team_1",
    } as const;
    await service.estimate(inputOf(priced), { credential });

    await expect(service.findLastPrices(inputOf(priced), asker)).resolves.toHaveLength(1);
    await expect(service.findLastPrices(inputOf(priced), { askerId: "user_2" })).resolves.toEqual(
      [],
    );
  });

  /** @scenario "An estimate answers when its price cannot be kept" */
  it("still answers a prompt too long to keep a price for", async () => {
    const { service } = serviceOf({ price: () => 0.001 });
    const engine = { ...priced.engine, prompt: "x".repeat(100_001) };

    const estimate = await service.estimate(inputOf({ ...priced, engine }), BY);

    expect(estimate.valid).toBe(true);
  });

  /** @scenario "A draft that could not be priced leaves no last price" */
  it("answers nothing for an evaluator that has no price", async () => {
    const { service } = serviceOf();
    const unpriced = inputOf({ engine: { kind: "specialised" } });
    await service.estimate(unpriced, BY);

    await expect(service.findLastPrices(unpriced, asker)).resolves.toEqual([]);
  });
});

describe("when an API key asks for the estimate", () => {
  /** @scenario "An API key's estimate counts what that key may read" */
  it("reads with the key's protections and resolves no member", async () => {
    const keyProtections = {
      canSeeCosts: false,
      catalogue: { permissions: ["traces:view"] },
    } as const;
    const analytics = analyticsOf({ protections: keyProtections });
    const { service } = serviceOf({ analytics });
    const credential = {
      kind: "apiKey",
      apiKeyId: "key_1",
      userId: null,
      organizationId: "organization_1",
      projectId: "project_1",
      teamId: "team_1",
    } as const;

    const estimate = validOf(await service.estimate(inputOf(), { credential }));

    expect(estimate.matched.perDay).toBe(200);
    expect(analytics.credentials).toEqual([{ projectId: "project_1", credential }]);
    expect(analytics.members).toEqual([]);
    expect(analytics.passes.map((pass) => pass.protections)).toEqual(
      analytics.passes.map(() => keyProtections),
    );
    expect(analytics.bounded).toHaveLength(analytics.passes.length);
  });
});
