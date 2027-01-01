/**
 * @vitest-environment node
 * The preview and test routes over the runtime a process mounts them on, with the
 * services the page runs: only the query engine, the judge and the peers are stood in for.
 * @see modules/evaluation/specs/online-evaluation-test-api.feature
 * @see modules/evaluation/specs/evaluator-test-api.feature
 */
import type { AnalyticsApi, LangWatchQLPassInput } from "@langwatch/analytics-contract";
import { ConfirmationRequiredError } from "@langwatch/api";
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
  recordProjectCredential,
  type RestConfirmationGate,
} from "@langwatch/api/rest";
import { PermissionDeniedError, sealAuthorization } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DatasetApi, DatasetPage } from "@langwatch/dataset-contract";
import type {
  EvaluationApi,
  EvaluationCostRecord,
  EvaluationRunData,
  OnlineEvaluationEstimate,
  OnlineEvaluationRestDatasetTestResult,
  OnlineEvaluationRestPreview,
  OnlineEvaluationRestTestResult,
} from "@langwatch/evaluation-contract";
import type { EvaluatorApi, SingleEvaluationResult } from "@langwatch/evaluator-contract";
import type { OnlineEvaluationBudgetCheck } from "@langwatch/gateway-contract";
import {
  type MonitorApi,
  type MonitorMatchPlan,
  MonitorNotFoundError,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { nowInstant } from "@langwatch/time";
import type { Protections, TraceApi } from "@langwatch/trace-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { describe, expect, it, vi } from "vitest";

import { buildMonitor } from "../../__tests__/support/evaluation-execution.fixtures.ts";
import { MemoryEvaluationTopicsChannel } from "../../channels/memory/memory.evaluation-topics.channel.ts";
import { MemoryProviderSpendChannel } from "../../channels/memory/memory.provider-spend.channel.ts";
import { EvaluationDraftPreconditionService } from "../../features/execution/services/evaluation-draft-precondition.service.ts";
import { EvaluationStoredVerdictService } from "../../features/execution/services/evaluation-stored-verdict.service.ts";
import type { EvaluationVerdictRunService } from "../../features/execution/services/evaluation-verdict-run.service.ts";
import { OnlineEvaluationKeyRunnerService } from "../../features/execution/services/online-evaluation-key-runner.service.ts";
import { OnlineEvaluationKeyTestService } from "../../features/execution/services/online-evaluation-key-test.service.ts";
import {
  OnlineEvaluationTestRunJudgeService,
  type OnlineEvaluationTestRunJudgeDeps,
} from "../../features/execution/services/online-evaluation-test-run-judge.service.ts";
import { OnlineEvaluationTestSpendingService } from "../../features/execution/services/online-evaluation-test-spending.service.ts";
import { OnlineEvaluationTestSubjectService } from "../../features/execution/services/online-evaluation-test-subject.service.ts";
import { MemoryEvaluationRepositories } from "../../repositories/memory/memory.evaluation.repositories.ts";
import { DRAFT_TEST_CONCURRENCY } from "../../rules/evaluation-draft-test.rules.ts";
import { EvaluationConfiguredJudgeService } from "../../services/evaluation-configured-judge.service.ts";
import { OnlineEvaluationReaderService } from "../../services/online-evaluation-reader.service.ts";
import { evaluatorTestRest } from "../evaluator-test.rest.ts";
import { onlineEvaluationReaderCredential } from "../online-evaluation-estimate.rest.ts";
import { onlineEvaluationTestRest } from "../online-evaluation-test.rest.ts";

const PROJECT = "project_1";
const KEY = "key_1";
const NOW_MS = nowInstant().epochMilliseconds;
const HOUR_MS = 60 * 60 * 1000;
/** The fields the tests read, over every answer of these routes. */
type AnswerBody = Pick<OnlineEvaluationRestPreview, "hasMore"> &
  Pick<OnlineEvaluationRestTestResult, "traces" | "totalCostUsd" | "contentHidden" | "window"> &
  Pick<OnlineEvaluationRestDatasetTestResult, "rows" | "agreement"> &
  Readonly<{ code: string }>;

const SAVED_QUERY = "SELECT TraceId, ComputedInput AS input FROM traces";
const OTHER_QUERY = "SELECT TraceId, ComputedInput AS input FROM traces WHERE TraceCount > 1";
const JUDGE = {
  evaluatorType: "langevals/llm_boolean",
  settings: { model: "openai/gpt-5-mini", prompt: "Is the customer angry?" },
};
const CREDENTIAL = {
  kind: "apiKey",
  apiKeyId: KEY,
  userId: null,
  organizationId: "organization_1",
  projectId: PROJECT,
  teamId: "team_1",
} as const;
const SEES_ALL: Protections = {
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
};
const PLAN: MonitorMatchPlan = {
  version: 2,
  mode: "streaming",
  conditions: [],
  end: null,
  reads: ["trace"],
  dependsOn: [],
  variables: [{ name: "input", appFunction: null, text: "ComputedInput", source: "trace_input" }],
};
const PROOF = sealAuthorization({
  actor: { type: "user", id: "user_1" },
  principal: { type: "user", id: "user_1" },
  scope: { organizationId: "organization_1" },
  grants: [{ projectId: PROJECT, permissions: ["traces:view"], via: [], kind: "own" }],
  expiresAt: NOW_MS + HOUR_MS,
  purpose: { kind: "operator", entry: "EvaluationStoredVerdictService.savedEvaluation" },
});

type DraftRun = Parameters<EvaluationVerdictRunService["runDraft"]>[0];
type Judge = (input: DraftRun) => Promise<SingleEvaluationResult>;

const passesFor =
  (amount: number): Judge =>
  async () => ({ status: "processed", passed: true, cost: { amount, currency: "USD" } });

const evaluatorRow = ({ version = 3, ...overrides }: Record<string, unknown> = {}) => ({
  id: "evaluator_1",
  projectId: PROJECT,
  config: { evaluatorType: JUDGE.evaluatorType, settings: JUDGE.settings },
  version,
  ...overrides,
});

/** The saved evaluation "angry", with these changes to it and to its evaluator. */
const angryWith = ({
  evaluator,
  ...changes
}: Record<string, unknown> & { evaluator?: Record<string, unknown> } = {}) =>
  buildMonitor({
    id: "angry",
    name: "Angry customers",
    projectId: PROJECT,
    evaluatorId: "evaluator_1",
    checkType: JUDGE.evaluatorType,
    query: SAVED_QUERY,
    evaluator: evaluatorRow(evaluator),
    ...changes,
  });

const MONITORS = [
  angryWith(),
  buildMonitor({ id: "before-queries", projectId: PROJECT, checkType: JUDGE.evaluatorType }),
  buildMonitor({
    id: "workflow",
    projectId: PROJECT,
    evaluatorId: "evaluator_2",
    query: SAVED_QUERY,
    evaluator: evaluatorRow({ id: "evaluator_2", type: "workflow", workflowId: "workflow_1" }),
  }),
  buildMonitor({
    id: "code",
    projectId: PROJECT,
    evaluatorId: "evaluator_3",
    query: SAVED_QUERY,
    evaluator: evaluatorRow({ id: "evaluator_3", type: "code" }),
  }),
];

const tracesNamed = (count: number): Record<string, string> =>
  Object.fromEntries(
    Array.from({ length: count }, (_, index) => [`trace-${index}`, `question ${index}`]),
  );

const DATASET_PAGE: DatasetPage = {
  id: "dataset_1",
  name: "Answers",
  columnTypes: ["question", "expected"].map((name) => ({ name, type: "string" })),
  datasetRecords: [
    { question: "Where is my order?", expected: "true" },
    { question: "Refund me now!", expected: "false" },
  ].map((entry, index) => ({
    id: `row-${index}`,
    datasetId: "dataset_1",
    projectId: PROJECT,
    entry,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  })),
  count: 2,
  page: 1,
  limit: 20,
  totalPages: 1,
};

/** The query engine over these traces, hiding their text from a reader who may not see it. */
function analyticsOver({
  traces,
  protections,
  statements,
  newest,
}: {
  traces: Record<string, string>;
  protections: Protections;
  statements: string[];
  newest: boolean[];
}) {
  const shown = {
    canSeeCapturedInput: protections.canSeeCapturedInput,
    canSeeCapturedOutput: protections.canSeeCapturedOutput,
    catalogue: { permissions: [] },
  };
  return createApiFixture<AnalyticsApi>({
    resolveApiKeyRunCaller: async () => ({ id: PROJECT, lwqlKey: "key" }),
    resolveApiKeyProtections: async () => shown,
    describeLangWatchQLStatement: async () => ({
      valid: true,
      view: "traces",
      conditions: [],
      selections: [
        { text: "TraceId", alias: null, appFunction: null },
        { text: "ComputedInput", alias: "input", appFunction: null },
      ],
      parameters: [],
      hasLimit: false,
    }),
    validateLangWatchQL: () => ({ parameters: [], appFunctions: [] }),
    assertLangWatchQLWithinBounds: async () => undefined,
    executeLangWatchQLPass: async (input: LangWatchQLPassInput) => {
      statements.push(input.sql);
      newest.push("newestSinceMs" in input.pass);
      const limit = input.pass.kind === "keys" ? input.pass.limit : 0;
      return {
        columns: [{ name: "TraceId", type: "String" }],
        rows: Object.keys(traces)
          .slice(0, limit)
          .map((TraceId) => ({ TraceId })),
      } as never;
    },
    hydrateLangWatchQLTextPage: async ({ traceIds, protections: asked }) => ({
      rows: traceIds.map((TraceId) => ({
        TraceId,
        input: asked.canSeeCapturedInput ? traces[TraceId] : "[hidden]",
      })),
      isComplete: true,
    }),
  });
}

/** The routes over a project with these traces, this judge and what the key may do. */
async function mount({
  traces = tracesNamed(2),
  judge = passesFor(0.02),
  protections = SEES_ALL,
  editorOn = true,
  denied,
  costPerCallUsd = null,
  isCostKnown = true,
  saved = MONITORS,
  onSavedRead = () => {},
  onEvaluatorRead = () => ({}),
  budget = { decision: "allow" },
  stored = [],
  storedReads = async () => PROOF,
  defaultModel = async () => "openai/gpt-5-mini",
  standIns = async () => [],
  publishedVersion = () => "published_1",
  key,
}: {
  traces?: Record<string, string>;
  judge?: Judge;
  protections?: Protections;
  editorOn?: boolean;
  /** A permission the key does not hold. */
  denied?: string;
  costPerCallUsd?: number | null;
  /** Whether LangWatch learns what a call on the judge's model costs. */
  isCostKnown?: boolean | ((engine: { kind: string }) => boolean);
  /** The saved evaluations, which a test may change between two requests. */
  saved?: MonitorWithEvaluator[];
  /** Runs after each read of a saved evaluation, as a save in between does. */
  onSavedRead?: () => void;
  /** What each read of a saved evaluator finds changed. */
  onEvaluatorRead?: () => Record<string, unknown>;
  budget?: OnlineEvaluationBudgetCheck;
  stored?: EvaluationRunData[];
  /** The proof the stored answers are read with, which a failing read does not give. */
  storedReads?: AuthzApi["authorizeInternal"];
  defaultModel?: () => Promise<string | null>;
  /** The judges that answer in place of a retired evaluator. */
  standIns?: OnlineEvaluationTestRunJudgeDeps["retiredJudges"]["judgesOf"];
  /** The version the workflow has published now. */
  publishedVersion?: () => string | null;
  /** The key every request carries, and where its clicks are kept. */
  key?: { isLangy: boolean; clicks: RestConfirmationGate };
} = {}) {
  const statements: string[] = [];
  /** Whether each pass read the newest matches first. */
  const newest: boolean[] = [];
  const judged: DraftRun[] = [];
  const costs: EvaluationCostRecord[] = [];
  const versionsRead: unknown[] = [];
  const repositories = MemoryEvaluationRepositories.create();
  for (const data of stored) await repositories.runs.upsert({ tenantId: PROJECT, data });
  const stores = vi.spyOn(repositories.runs, "upsert");
  const analytics = analyticsOver({ traces, protections, statements, newest });
  const flag = { isOn: async () => editorOn };
  const readers = OnlineEvaluationReaderService.create({
    analytics,
    traces: createApiFixture<TraceApi>({ resolveApiKeyProtections: async () => protections }),
  });
  const monitors = createApiFixture<MonitorApi>({
    describeQuery: async () => ({ valid: true, matchPlan: PLAN }) as never,
    findById: async ({ id }) => saved.find((candidate) => candidate.id === id),
    getById: async ({ id }) => {
      const found = saved.find((candidate) => candidate.id === id);
      if (!found) throw new MonitorNotFoundError(id);
      onSavedRead();
      return found;
    },
  });
  const tests = OnlineEvaluationKeyTestService.create({
    flag,
    readers,
    subjects: OnlineEvaluationTestSubjectService.create({
      monitors,
      evaluators: createApiFixture<EvaluatorApi>({
        getById: async (input) => {
          versionsRead.push(input);
          const { evaluator } = buildMonitor({
            evaluator: evaluatorRow({ version: input.version, ...onEvaluatorRead() }),
          });
          if (!evaluator) throw new Error("The fixture has no evaluator");
          return evaluator;
        },
      }),
      judges: EvaluationConfiguredJudgeService.create({
        settingsRecovery: { isDisabled: async () => false },
      }),
    }),
    runJudges: OnlineEvaluationTestRunJudgeService.create({
      projectModels: { findModelToCall: defaultModel },
      retiredJudges: { judgesOf: standIns },
      workflows: createApiFixture<WorkflowApi>({
        findWorkflowFlags: async ({ workflowId }) => ({
          id: workflowId,
          name: "Order check",
          publishedId: publishedVersion(),
          isComponent: false,
          isEvaluator: true,
        }),
      }),
    }),
    spending: OnlineEvaluationTestSpendingService.create({
      budgets: MemoryProviderSpendChannel.create({ check: async () => budget }),
      estimates: {
        estimate: async () => ({ valid: true, costPerCallUsd }) as OnlineEvaluationEstimate,
        isCallCostKnown: async ({ engine }) =>
          typeof isCostKnown === "boolean" ? isCostKnown : isCostKnown(engine),
      },
    }),
    runner: OnlineEvaluationKeyRunnerService.create({
      flag,
      readers,
      monitors,
      analytics,
      preconditions: EvaluationDraftPreconditionService.create({
        traces: createApiFixture<TraceApi>({}),
      }),
      runner: {
        runDraft: (input) => {
          judged.push(input);
          return judge(input);
        },
      },
      execution: {
        readInputs: async () => ({ kind: "skipped", details: "Nothing to read" }),
        readTraceMedia: async () => ({}),
      },
      costs: {
        recordEntry: async (entry) => {
          costs.push(entry);
          return { id: entry.id };
        },
      },
      topics: MemoryEvaluationTopicsChannel.create(),
      retention: { getRetentionDays: async () => 0 },
      stored: EvaluationStoredVerdictService.create({
        runs: repositories.runs,
        monitors,
        authz: createApiFixture<AuthzApi>({ authorizeInternal: storedReads }),
      }),
      datasets: createApiFixture<DatasetApi>({ findDatasetPage: async () => DATASET_PAGE }),
    }),
  });
  const app = createApiFixture<EvaluationApi>({
    previewOnlineEvaluationForKey: (request) => tests.preview(request),
    previewKeyTestSpending: (request) => tests.startOf(request),
    testOnlineEvaluationForKey: (request) => tests.test(request),
    testOnlineEvaluationOnDatasetForKey: (request) => tests.testOnDataset(request),
    testEvaluatorForKey: (request) => tests.testEvaluator(request),
  });
  const runtime = createRestRuntime({
    authorization: restTestAuthorization(),
    audit: { record: () => {} },
    ...(key ? { confirmations: key.clicks } : {}),
    identity: {
      authenticate: ({ permissions, request }) => {
        if (key) {
          recordProjectCredential(request, {
            type: "apiKey",
            apiKeyId: KEY,
            userId: "user_1",
            organizationId: "organization_1",
            ingestSourceType: null,
            ingestionTemplateId: null,
            ...(key.isLangy ? { isLangySessionKey: true } : {}),
            project: { id: PROJECT, slug: "project-one", teamId: "team_1" } as never,
          });
        }
        const permission = permissions.find((candidate) => candidate === denied);
        if (permission) {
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
  const mounting = {
    app: () => app,
    credential: "project" as const,
    onError: canonicalErrorResponse,
    middlewareContext: [bindMiddlewareContext(onlineEvaluationReaderCredential, () => CREDENTIAL)],
  };
  const monitorsDoor = runtime.mount(onlineEvaluationTestRest.router(), mounting);
  const evaluatorsDoor = runtime.mount(evaluatorTestRest.router(), mounting);
  const sendTo = async (path: string, body: unknown, signal?: AbortSignal) => {
    const door = path.startsWith("evaluators/") ? evaluatorsDoor : monitorsDoor;
    const response = await door.fetch(
      new Request(`http://api.test/api/v1/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      }),
    );
    return { status: response.status, body: (await response.json()) as AnswerBody };
  };
  const send = (path: string, body: unknown, signal?: AbortSignal) =>
    sendTo(`monitors${path}`, body, signal);
  const testEvaluator = (body: unknown) => sendTo("evaluators/test", body);
  return { send, testEvaluator, statements, newest, judged, costs, versionsRead, stores };
}

const SPENT_BUDGET: OnlineEvaluationBudgetCheck = {
  decision: "stop",
  stop: {
    budget: { kind: "budget", id: "budget_1", name: "Monthly AI", scope: "ORGANIZATION" },
    limitUsd: 10,
    spentUsd: 10,
    resumesAt: null,
  },
};

const DATASET_BODY = {
  datasetId: "dataset_1",
  columns: { input: "question" },
  expectedColumn: "expected",
  limitUsd: 1,
};

describe("POST /api/v1/monitors/preview-traces", () => {
  /** @scenario "A key previews the traces a saved evaluation picks" */
  it("lists the traces with the evaluator's variables, and judges none", async () => {
    const { send, judged, costs } = await mount();

    const { status, body } = await send("/preview-traces", { monitorId: "angry" });

    expect(status).toBe(200);
    expect(body.traces).toEqual([
      { traceId: "trace-0", variables: { input: "question 0" } },
      { traceId: "trace-1", variables: { input: "question 1" } },
    ]);
    expect(body).not.toHaveProperty("contentHidden");
    expect([judged, costs]).toEqual([[], []]);
  });

  /** @scenario "A key previews a query that is not saved" */
  it("reads a query sent on its own", async () => {
    const { send, statements } = await mount();

    const { status, body } = await send("/preview-traces", { query: OTHER_QUERY, limit: 1 });

    expect(status).toBe(200);
    expect(body.traces).toHaveLength(1);
    expect(body.hasMore).toBe(true);
    expect([...new Set(statements)]).toEqual([OTHER_QUERY]);
  });

  /** @scenario "Without a window the newest matches are read" */
  it.each([
    ["/preview-traces", {}],
    ["/test", { limitUsd: 1 }],
  ])("reads the newest matches of the last 7 days on %s", async (path, fields) => {
    const { send, newest } = await mount();

    const { body } = await send(path, { monitorId: "angry", ...fields });

    expect(newest).not.toContain(false);
    expect(Date.parse(body.window.to) - Date.parse(body.window.from)).toBe(7 * 24 * HOUR_MS);
  });

  /** @scenario "A query sent beside a saved evaluation is the one previewed" */
  it("reads the query sent in place of the saved one", async () => {
    const { send, statements } = await mount();

    await send("/preview-traces", { monitorId: "angry", query: OTHER_QUERY });

    expect([...new Set(statements)]).toEqual([OTHER_QUERY]);
  });

  /** @scenario "A saved evaluation without a query asks for one" */
  it("asks for a query when the saved evaluation has none", async () => {
    const { send } = await mount();

    const { status, body } = await send("/preview-traces", { monitorId: "before-queries" });

    expect(status).toBe(422);
    expect(JSON.stringify(body)).toContain("online_evaluation_test_query_missing");
  });
});

describe("POST /api/v1/monitors/test", () => {
  /** @scenario "A key tests a saved evaluation and reads the verdicts and the cost" */
  it("answers each verdict with its cost, the total and one cost row a call", async () => {
    const { send, costs } = await mount();

    const { status, body } = await send("/test", { monitorId: "angry", limitUsd: 1 });

    expect(status).toBe(200);
    expect(body.traces).toEqual([
      expect.objectContaining({ traceId: "trace-0", passed: true, costUsd: 0.02 }),
      expect.objectContaining({ traceId: "trace-1", passed: true, costUsd: 0.02 }),
    ]);
    expect(body).toMatchObject({
      limitUsd: 1,
      totalCostUsd: 0.04,
      judgeCalls: 2,
      unknownCostCalls: 0,
      stoppedAtLimit: false,
      hasLateCosts: false,
    });
    expect(costs).toEqual([
      expect.objectContaining({
        costType: "EVALUATION_TEST",
        amount: 0.02,
        extraInfo: { trace_id: "trace-0", api_key_id: KEY },
      }),
      expect.objectContaining({ extraInfo: { trace_id: "trace-1", api_key_id: KEY } }),
    ]);
  });

  /** @scenario "A key tests a judge that is not saved" */
  it("judges with the evaluator the request describes", async () => {
    const { send, judged } = await mount({ traces: tracesNamed(1) });

    const { status } = await send("/test", {
      query: SAVED_QUERY,
      evaluator: JUDGE,
      limitUsd: 1,
    });

    expect(status).toBe(200);
    expect(judged).toEqual([expect.objectContaining(JUDGE)]);
  });

  /** @scenario "A key tests a saved evaluator at a version" */
  it("judges with the version asked for", async () => {
    const { send, judged, versionsRead } = await mount({ traces: tracesNamed(1) });

    await send("/test", {
      query: SAVED_QUERY,
      evaluatorId: "evaluator_1",
      evaluatorVersion: 2,
      limitUsd: 1,
    });

    expect(versionsRead).toEqual([{ id: "evaluator_1", projectId: PROJECT, version: 2 }]);
    expect(judged).toEqual([expect.objectContaining({ evaluatorVersion: 2 })]);
  });

  /** @scenario "A test runs the evaluator it names, not another on the same workflow" */
  it.each([
    ["/test", {}],
    ["/test/dataset", { datasetId: "dataset_1", columns: { input: "question" } }],
  ])("names the evaluator to the run on %s", async (path, fields) => {
    const { send, judged } = await mount();

    await send(path, { monitorId: "workflow", limitUsd: 1, ...fields });

    expect(judged).toHaveLength(2);
    expect(judged).toEqual(
      judged.map(() =>
        expect.objectContaining({ workflowId: "workflow_1", evaluatorId: "evaluator_2" }),
      ),
    );
  });

  /** @scenario "A test that can cost money is refused without a limit" */
  it("refuses before a trace is read, and says what to send", async () => {
    const { send, statements, judged } = await mount();

    const { status, body } = await send("/test", { monitorId: "angry" });

    expect(status).toBe(422);
    expect(JSON.stringify(body)).toContain("online_evaluation_test_limit_required");
    expect(JSON.stringify(body)).toContain("limitUsd");
    expect([statements, judged]).toEqual([[], []]);
  });

  /** @scenario "A workflow or custom code evaluator always needs a limit" */
  it.each([
    { monitorId: "workflow" },
    { monitorId: "code" },
    { query: SAVED_QUERY, evaluator: { evaluatorType: "code/1" } },
  ])("refuses %o without a limit", async (subject) => {
    const { send } = await mount();

    const { status, body } = await send("/test", subject);

    expect(status).toBe(422);
    expect(JSON.stringify(body)).toContain("online_evaluation_test_limit_required");
  });

  /** @scenario "A check that calls no model needs no limit" */
  it("runs a rule-based check without a limit, at no cost", async () => {
    const { send } = await mount({ judge: async () => ({ status: "processed", passed: true }) });

    const { status, body } = await send("/test", {
      query: SAVED_QUERY,
      evaluator: { evaluatorType: "langevals/exact_match" },
    });

    expect(status).toBe(200);
    expect(body).toMatchObject({ limitUsd: null, totalCostUsd: 0, unknownCostCalls: 0 });
  });

  /** @scenario "The judge calls stop at the spending limit" */
  it("starts no call the limit has no room for", async () => {
    const { send, judged } = await mount({ traces: tracesNamed(10), judge: passesFor(0.1) });

    const { body } = await send("/test", { monitorId: "angry", limit: 10, limitUsd: 0.35 });

    expect(judged).toHaveLength(3);
    expect(body.totalCostUsd).toBeCloseTo(0.3);
    expect(body).toMatchObject({ judgeCalls: 3, stoppedAtLimit: true });
    const left = body.traces.filter((trace) => trace.status === "skipped");
    expect(left).toHaveLength(7);
    expect(left[0]?.details).toContain("spending limit");
  });

  /** @scenario "A limit below the price of one call is refused" */
  it("refuses a limit no call fits in", async () => {
    const { send, judged } = await mount({ costPerCallUsd: 0.2 });

    const { status, body } = await send("/test", { monitorId: "angry", limitUsd: 0.05 });

    expect(status).toBe(422);
    expect(JSON.stringify(body)).toContain("online_evaluation_test_limit_too_low");
    expect(JSON.stringify(body)).toMatch(/0\.2 USD.*limitUsd of 0\.05/);
    expect(judged).toEqual([]);
  });

  /** @scenario "A cost that cannot be read is never answered as zero" */
  it("answers an unknown cost as unknown", async () => {
    const { send, costs } = await mount({
      traces: tracesNamed(3),
      judge: async () => ({ status: "processed", passed: true }),
    });

    const { body } = await send("/test", { monitorId: "workflow", limitUsd: 0.01 });

    expect(body.traces).toHaveLength(3);
    expect(body).toMatchObject({
      totalCostUsd: null,
      judgeCalls: 3,
      unknownCostCalls: 3,
      stoppedAtLimit: false,
    });
    expect(costs).toEqual([]);
  });

  /** @scenario "A judge on the organization's own decision model has an unknown cost" */
  it("never answers the 0 such a judge reports", async () => {
    const { send, costs } = await mount({
      traces: tracesNamed(3),
      judge: passesFor(0),
      isCostKnown: false,
    });

    const { body } = await send("/test", { monitorId: "angry", limitUsd: 1 });

    expect(body).toMatchObject({ totalCostUsd: null, judgeCalls: 3, unknownCostCalls: 3 });
    expect(body.traces.map((trace) => trace.costUsd)).toEqual([null, null, null]);
    expect(costs).toEqual([]);
  });

  /** @scenario "A paid call that failed is counted at its cost" */
  it("counts what a failed call was charged, with a cost row for each", async () => {
    const { send, costs } = await mount({
      judge: async () =>
        ({
          status: "error",
          error_type: "JudgeError",
          details: "No verdict in the answer",
          traceback: [],
          cost: { amount: 0.02, currency: "USD" },
        }) as SingleEvaluationResult,
    });

    const { body } = await send("/test", { monitorId: "angry", limitUsd: 1 });

    expect(body).toMatchObject({ totalCostUsd: 0.04, judgeCalls: 2, unknownCostCalls: 0 });
    expect(costs.map(({ amount }) => amount)).toEqual([0.02, 0.02]);
  });

  /** @scenario "An evaluator that was replaced is priced as the judge that answers for it" */
  it("reads whether the cost is known from the judge that stands in", async () => {
    const asked: unknown[] = [];
    const { send } = await mount({
      judge: passesFor(0),
      isCostKnown: ({ kind }) => kind !== "decision",
      standIns: async (input) => {
        asked.push(input);
        return [OWN_DECISION_JUDGE];
      },
    });

    const { body } = await send("/test", { query: SAVED_QUERY, evaluator: RETIRED, limitUsd: 1 });

    expect(asked).toEqual([
      { projectId: PROJECT, evaluatorType: RETIRED.evaluatorType, settings: {} },
    ]);
    expect(body).toMatchObject({ totalCostUsd: null, judgeCalls: 2, unknownCostCalls: 2 });
  });

  /** @scenario "A judge saved without a model runs on the default its price was read for" */
  it("hands the project's default model to the run", async () => {
    const { send, judged } = await mount({ defaultModel: async () => "openai/gpt-5.5" });
    const { model: _model, ...settings } = JUDGE.settings;

    await send("/test", { query: SAVED_QUERY, evaluator: { ...JUDGE, settings }, limitUsd: 1 });

    expect(judged[0]?.settings).toEqual({ ...settings, model: "openai/gpt-5.5" });
  });

  /** @scenario "Conditions sent for a batch refuse the test" */
  it.each([
    ["/preview-traces", {}],
    ["/test", { limitUsd: 1 }],
  ])("refuses conditions on %s of a batch", async (path, fields) => {
    const { send, judged } = await mount({
      saved: [angryWith({ level: "batch", schedule: BATCH_SCHEDULE })],
    });
    const preconditions = [{ field: "metadata.labels", rule: "contains", value: "vip" }];

    const { status, body } = await send(path, { monitorId: "angry", preconditions, ...fields });

    expect(status).toBe(422);
    expect(body.code).toBe("validation_error");
    expect(JSON.stringify(body)).toContain("in the query");
    expect(judged).toEqual([]);
  });

  /** @scenario "Saved conditions that cannot be read refuse the test" */
  it.each([
    ["/preview-traces", {}],
    ["/test", { limitUsd: 1 }],
  ])("refuses %s over conditions of an unreadable form", async (path, fields) => {
    const { send, judged } = await mount({
      saved: [
        angryWith({ preconditionsAfterQuery: true, preconditions: [{ field: "no such field" }] }),
      ],
    });

    const { status, body } = await send(path, { monitorId: "angry", ...fields });

    expect(status).toBe(422);
    expect(body.code).toBe("validation_error");
    expect(JSON.stringify(body)).toContain("saved conditions");
    expect(judged).toEqual([]);
  });

  /** @scenario "Conditions sent in place of unreadable saved ones are the ones read" */
  it("tests with the conditions sent, whatever form the saved ones have", async () => {
    const { send } = await mount({
      saved: [
        angryWith({ preconditionsAfterQuery: true, preconditions: [{ field: "no such field" }] }),
      ],
    });

    const answer = await send("/test", { monitorId: "angry", preconditions: [], limitUsd: 1 });

    expect(answer.status).toBe(200);
  });

  /** @scenario "A cost below zero is unknown" */
  it("never lowers the total with a cost below zero", async () => {
    const { send } = await mount({ judge: passesFor(-5) });

    const { body } = await send("/test", { monitorId: "workflow", limitUsd: 1 });

    expect(body).toMatchObject({ totalCostUsd: null, judgeCalls: 2, unknownCostCalls: 2 });
  });

  /** @scenario "A spent budget that blocks refuses the test" */
  it("refuses while a budget that blocks is spent, and names it", async () => {
    const { send, statements, judged } = await mount({
      budget: SPENT_BUDGET,
    });

    const { status, body } = await send("/test", { monitorId: "angry", limitUsd: 1 });

    expect(status).toBe(402);
    expect(JSON.stringify(body)).toContain("Monthly AI");
    expect([statements, judged]).toEqual([[], []]);
  });

  /** @scenario "A caller that hangs up starts no new judge calls" */
  it("lets running calls finish and starts no other", async () => {
    const caller = new AbortController();
    const { send, judged, costs } = await mount({
      traces: tracesNamed(2 * DRAFT_TEST_CONCURRENCY),
      costPerCallUsd: 0.01,
      judge: async (input) => {
        caller.abort();
        return passesFor(0.01)(input);
      },
    });

    const body = { monitorId: "angry", limit: 2 * DRAFT_TEST_CONCURRENCY, limitUsd: 1 };
    await send("/test", body, caller.signal).catch(() => undefined);

    expect(judged).toHaveLength(DRAFT_TEST_CONCURRENCY);
    expect(costs).toHaveLength(DRAFT_TEST_CONCURRENCY);
  });

  /** @scenario "A test leaves no evaluation result behind" */
  it("stores no evaluation result", async () => {
    const { send, stores } = await mount();

    await send("/test", { monitorId: "angry", limitUsd: 1 });

    expect(stores).not.toHaveBeenCalled();
  });

  /** @scenario "Content the project hides from a key is not judged" */
  it("hands the judge only what the key may read, and says so", async () => {
    const { send, judged } = await mount({
      traces: { "trace-a": "my card number" },
      protections: { ...SEES_ALL, canSeeCapturedInput: false },
    });

    const { body } = await send("/test", { monitorId: "angry", limitUsd: 1 });

    expect(JSON.stringify([judged, body])).not.toContain("my card number");
    expect(body.contentHidden).toBe(true);
  });
});

describe("what a test compares with", () => {
  const storedRun = ({ traceId, passed }: { traceId: string; passed: boolean }) =>
    ({
      evaluationId: `run-${traceId}`,
      evaluatorId: "angry",
      evaluatorType: JUDGE.evaluatorType,
      evaluatorName: null,
      evaluatorVersion: 3,
      traceId,
      isGuardrail: false,
      status: "processed",
      score: null,
      passed,
      label: null,
      details: null,
      inputs: null,
      error: null,
      errorDetails: null,
      createdAt: NOW_MS - HOUR_MS,
      updatedAt: NOW_MS - HOUR_MS,
      LastEventOccurredAt: NOW_MS - HOUR_MS,
      archivedAt: null,
      startedAt: NOW_MS - HOUR_MS,
      completedAt: NOW_MS - HOUR_MS,
      scheduledAt: NOW_MS - HOUR_MS,
      costId: null,
      origin: "online",
    }) satisfies EvaluationRunData;

  /** @scenario "A test of a saved evaluation compares with the results it stored" */
  it("sets each verdict beside the stored one", async () => {
    const { send } = await mount({
      stored: [
        storedRun({ traceId: "trace-0", passed: true }),
        storedRun({ traceId: "trace-1", passed: false }),
      ],
    });

    const { status, body } = await send("/test", { monitorId: "angry", limitUsd: 1 });

    expect(status).toBe(200);
    expect(body.agreement).toEqual({ matched: 1, compared: 2 });
    expect(body.traces.map((trace) => trace.agrees)).toEqual([true, false]);
    expect(body.traces.map((trace) => trace.previous?.passed)).toEqual([true, false]);
    expect(body).toMatchObject({ limitUsd: 1, totalCostUsd: 0.04, judgeCalls: 2 });
  });

  /** @scenario "A test with nothing to compare with answers the results alone" */
  it.each([
    ["no saved evaluation", { query: SAVED_QUERY, evaluator: JUDGE }],
    ["stored results that cannot be read", { monitorId: "angry" }],
  ])("leaves the comparison out with %s", async (_why, subject) => {
    const { send } = await mount({
      storedReads: async () => {
        throw new Error("The stored results cannot be read");
      },
    });

    const { status, body } = await send("/test", { ...subject, limitUsd: 1 });

    expect(status).toBe(200);
    expect(body).toMatchObject({ judgeCalls: 2, totalCostUsd: 0.04 });
    expect(body).not.toHaveProperty("agreement");
    expect(body.traces[0]).not.toHaveProperty("previous");
  });

  /** @scenario "A test on a dataset compares with the expected answers" */
  it("sets each verdict beside the dataset's expected answer", async () => {
    const { send, judged } = await mount();

    const { status, body } = await send("/test/dataset", {
      ...DATASET_BODY,
      evaluator: JUDGE,
    });

    expect(status).toBe(200);
    expect(judged).toHaveLength(2);
    expect(body.rows).toEqual([
      expect.objectContaining({ rowId: "row-0", expected: "true", agrees: true }),
      expect.objectContaining({ rowId: "row-1", expected: "false", agrees: false }),
    ]);
    expect(body).toMatchObject({
      rowCount: 2,
      agreement: { matched: 1, compared: 2 },
      totalCostUsd: 0.04,
    });
  });
});

describe("what a key may do", () => {
  const paid = { monitorId: "angry", limitUsd: 1 };

  /** @scenario "Each missing permission refuses the request" */
  it.each([
    ["/preview-traces", "evaluations:manage", { monitorId: "angry" }],
    ["/preview-traces", "traces:view", { monitorId: "angry" }],
    ["/test", "evaluations:manage", paid],
    ["/test", "traces:view", paid],
    ["/test", "cost:view", paid],
    ["/test/dataset", "evaluations:manage", { ...DATASET_BODY, evaluator: JUDGE }],
    ["/test/dataset", "datasets:view", { ...DATASET_BODY, evaluator: JUDGE }],
    ["/test/dataset", "cost:view", { ...DATASET_BODY, evaluator: JUDGE }],
  ])("refuses %s without %s", async (path, denied, body) => {
    const { send, judged } = await mount({ denied });

    expect((await send(path, body)).status).toBe(403);
    expect(judged).toEqual([]);
  });

  /** @scenario "An evaluation of another project is not found by a test" */
  it.each(["/preview-traces", "/test"])("answers 404 on %s", async (path) => {
    const { send } = await mount();

    const { status, body } = await send(path, { monitorId: "elsewhere" });

    expect(status).toBe(404);
    expect(JSON.stringify(body)).toContain("monitor_not_found");
  });

  /** @scenario "A test is refused while the editor is off" */
  it.each(["/preview-traces", "/test"])("refuses %s with the editor off", async (path) => {
    const { send } = await mount({ editorOn: false });

    const { status, body } = await send(path, { monitorId: "angry" });

    expect(status).toBe(403);
    expect(JSON.stringify(body)).toContain("online_evaluation_test_unavailable");
  });

  /** @scenario "A body that names no query or judge says what to send" */
  it.each([
    [{}, "Send monitorId for a saved online evaluation, or a query."],
    [{ query: SAVED_QUERY }, "Send evaluatorId for a saved evaluator"],
    [
      { query: SAVED_QUERY, evaluatorId: "evaluator_1", evaluator: JUDGE },
      "Send evaluatorId or evaluator, not both.",
    ],
    [
      { monitorId: "angry", evaluatorLabel: "production", evaluatorVersion: 2 },
      "Send evaluatorLabel or evaluatorVersion, not both.",
    ],
    [
      { query: SAVED_QUERY, evaluator: JUDGE, evaluatorVersion: 2 },
      "A label or a version needs a saved evaluator.",
    ],
    [
      { monitorId: "before-queries", query: SAVED_QUERY, evaluatorVersion: 2, limitUsd: 1 },
      "This online evaluation has no saved evaluator",
    ],
    [{ monitorId: "angry", conversationIds: ["thread_1"], limitUsd: 1 }, "Send traceIds"],
  ])("refuses %o", async (body, reason) => {
    const { send } = await mount();

    const answer = await send("/test", body);

    expect(answer.status).toBe(422);
    expect(JSON.stringify(answer.body)).toContain(reason);
  });
});

describe("POST /api/v1/evaluators/test", () => {
  const ROWS = [
    { id: "late", variables: { input: "Where is my order?" }, expected: "true" },
    { id: "refund", variables: { input: "Refund me now!" }, expected: "false" },
  ];
  const [ROW] = ROWS;

  /** @scenario "A key tests a saved evaluator on rows it sends" */
  it("answers each row beside its expected answer, and what the run cost", async () => {
    const { testEvaluator, judged, stores, statements } = await mount();

    const { status, body } = await testEvaluator({
      evaluatorId: "evaluator_1",
      rows: ROWS,
      limitUsd: 1,
    });

    expect(status).toBe(200);
    expect(body.rows).toEqual([
      expect.objectContaining({ rowId: "late", passed: true, expected: "true", agrees: true }),
      expect.objectContaining({ rowId: "refund", passed: true, expected: "false", agrees: false }),
    ]);
    expect(body).toMatchObject({
      agreement: { matched: 1, compared: 2 },
      limitUsd: 1,
      totalCostUsd: 0.04,
      judgeCalls: 2,
      unknownCostCalls: 0,
      stoppedAtLimit: false,
    });
    expect(JSON.stringify(judged)).toContain("Refund me now!");
    expect([stores.mock.calls, statements]).toEqual([[], []]);
  });

  /** @scenario "A key tests an evaluator that is not saved" */
  it("judges with the settings sent", async () => {
    const { testEvaluator, judged, versionsRead } = await mount();

    const { status } = await testEvaluator({ evaluator: JUDGE, rows: [ROW], limitUsd: 1 });

    expect(status).toBe(200);
    expect(JSON.stringify(judged)).toContain(JUDGE.settings.prompt);
    expect(versionsRead).toEqual([]);
  });

  /** @scenario "A key tests an evaluator at a version on rows" */
  it("reads the version asked for", async () => {
    const { testEvaluator, versionsRead } = await mount();

    await testEvaluator({
      evaluatorId: "evaluator_1",
      evaluatorVersion: 2,
      rows: [ROW],
      limitUsd: 1,
    });

    expect(versionsRead).toEqual([{ id: "evaluator_1", projectId: PROJECT, version: 2 }]);
  });

  /** @scenario "Rows sent without an id are named by their place" */
  it("names rows from 1", async () => {
    const { testEvaluator } = await mount();

    const { body } = await testEvaluator({
      evaluator: JUDGE,
      rows: ROWS.map(({ variables }) => ({ variables })),
      limitUsd: 1,
    });

    expect(body.rows.map((row) => row.rowId)).toEqual(["1", "2"]);
  });

  /** @scenario "Two rows with one id are refused" */
  it("refuses a repeated id", async () => {
    const { testEvaluator, judged } = await mount();

    const { status, body } = await testEvaluator({
      evaluator: JUDGE,
      rows: [ROW, ROW],
      limitUsd: 1,
    });

    expect(status).toBe(422);
    expect(JSON.stringify(body)).toContain("Give each row its own id.");
    expect(judged).toEqual([]);
  });

  /** @scenario "An evaluator test that can cost money is refused without a limit" */
  it("refuses a paid judge without limitUsd", async () => {
    const { testEvaluator, judged } = await mount();

    const { status, body } = await testEvaluator({ evaluatorId: "evaluator_1", rows: [ROW] });

    expect(status).toBe(422);
    expect(JSON.stringify(body)).toContain("limitUsd");
    expect(judged).toEqual([]);
  });

  /** @scenario "An evaluator test needs an evaluator" */
  it("asks for an evaluator", async () => {
    const { testEvaluator } = await mount();

    const { status, body } = await testEvaluator({ rows: [ROW], limitUsd: 1 });

    expect(status).toBe(422);
    expect(JSON.stringify(body)).toContain("Send evaluatorId for a saved evaluator");
  });

  /** @scenario "Each missing permission refuses an evaluator test" */
  it.each(["evaluations:manage", "traces:view", "cost:view"])(
    "refuses without %s",
    async (denied) => {
      const { testEvaluator, judged } = await mount({ denied });

      const { status } = await testEvaluator({ evaluator: JUDGE, rows: [ROW], limitUsd: 1 });

      expect(status).toBe(403);
      expect(judged).toEqual([]);
    },
  );
});

const BATCH_SCHEDULE = { cron: "0 9 * * *", timezone: "UTC" };
/** An evaluator that was retired, and the project's own decision model that answers for it. */
const RETIRED = { evaluatorType: "lingua/language_detection", settings: {} };
const OWN_DECISION_JUDGE = {
  evaluatorType: "langevals/llm_boolean",
  settings: { model: "own/decision", prompt: "Is it safe?" },
  engine: { kind: "decision", resultType: "pass_fail" } as const,
  hasModel: true,
};
const TOPICS = { evaluatorType: "langwatch/topic_clustering", settings: {} };

/** A topic evaluation of the last day's traces. */
const TOPIC_BATCH = {
  query: "SELECT TraceId FROM traces",
  level: "batch",
  schedule: BATCH_SCHEDULE,
  limitUsd: 1,
};

/** The saved evaluation's change to one setting of its judge. */
const settingsChange = (settings: Record<string, unknown>) => ({
  evaluator: { config: { ...JUDGE, settings: { ...JUDGE.settings, ...settings } } },
});

/** The cards asked for, and a click on Yes for every card asked so far. */
function clickableCards() {
  const cards: Record<string, unknown>[] = [];
  const asked: string[] = [];
  const unspent = new Set<string>();
  const clicks: RestConfirmationGate = {
    confirm: async ({ resource, action, targets }) => {
      const [target] = targets;
      if (!target) throw new Error("The request names nothing to confirm");
      if (unspent.delete(target.id)) return;
      cards.push({ resource, action, name: await target.name(), ...target.starts });
      asked.push(target.id);
      throw new ConfirmationRequiredError({ message: "Click first.", resource, action });
    },
  };
  return { cards, clicks, clickYes: () => asked.forEach((id) => unspent.add(id)) };
}

describe("given a key Langy works with", () => {
  /** @scenario "Langy's test waits for a click that names the limit" */
  it("judges only after a Yes, and once for each Yes", async () => {
    const { cards, clicks, clickYes } = clickableCards();
    const { send, judged } = await mount({ key: { isLangy: true, clicks } });
    const body = { monitorId: "angry", limit: 10, limitUsd: 0.5 };

    const refused = await send("/test", body);

    expect(refused).toMatchObject({ status: 409, body: { code: "langy_confirmation_required" } });
    expect(judged).toEqual([]);
    expect(cards).toEqual([
      {
        resource: "online evaluation",
        action: "test",
        name: "Angry customers",
        cost: "It judges at most 10 traces and stops at USD 0.5.",
      },
    ]);

    clickYes();
    expect((await send("/test", body)).status).toBe(200);
    expect(judged).toHaveLength(2);
    expect((await send("/test", body)).status).toBe(409);
    expect(judged).toHaveLength(2);
  });

  /** @scenario "Langy's test on a dataset waits for a click too" */
  it("asks before it judges a dataset's rows", async () => {
    const { cards, clicks } = clickableCards();
    const { send, judged } = await mount({ key: { isLangy: true, clicks } });

    const answer = await send("/test/dataset", { ...DATASET_BODY, evaluator: JUDGE, limit: 1 });

    expect(answer.status).toBe(409);
    expect(judged).toEqual([]);
    expect(cards).toEqual([
      {
        resource: "evaluator",
        action: "test",
        name: JUDGE.evaluatorType,
        cost: "It judges at most 1 dataset row and stops at USD 1.",
      },
    ]);
  });

  /** @scenario "Langy's evaluator test waits for a click" */
  it("asks before it tests an evaluator on rows", async () => {
    const { cards, clicks, clickYes } = clickableCards();
    const { testEvaluator, judged } = await mount({ key: { isLangy: true, clicks } });
    const body = {
      evaluator: JUDGE,
      rows: [{ variables: { input: "Where is my order?" } }, { variables: { input: "Refund!" } }],
      limitUsd: 1,
    };

    expect((await testEvaluator(body)).status).toBe(409);
    expect(judged).toEqual([]);
    expect(cards).toEqual([
      {
        resource: "evaluator",
        action: "test",
        name: JUDGE.evaluatorType,
        cost: "It judges at most 2 rows and stops at USD 1.",
      },
    ]);

    clickYes();
    expect((await testEvaluator(body)).status).toBe(200);
    expect(judged).toHaveLength(2);
  });

  /** @scenario "An evaluator that changes while its test is read is not judged" */
  it("judges no row once a free evaluator became a paid judge", async () => {
    const { cards, clicks } = clickableCards();
    const reads = [{ config: { evaluatorType: "langevals/exact_match", settings: {} } }];
    const { testEvaluator, judged } = await mount({
      key: { isLangy: true, clicks },
      onEvaluatorRead: () => reads.shift() ?? {},
    });

    const answer = await testEvaluator({
      evaluatorId: "evaluator_1",
      rows: [{ variables: { input: "Where is my order?" } }],
      limitUsd: 1,
    });

    expect(answer).toMatchObject({ status: 409, body: { code: "langy_confirmation_required" } });
    expect([cards, judged]).toEqual([[], []]);
  });

  /** @scenario "A topic evaluator is not tested on rows" */
  it("refuses topics on rows with no card", async () => {
    const { cards, clicks } = clickableCards();
    const { testEvaluator } = await mount({ key: { isLangy: true, clicks } });

    const { status, body } = await testEvaluator({
      evaluator: TOPICS,
      rows: [{ variables: { input: "Where is my order?" } }],
      limitUsd: 1,
    });

    expect(status).toBe(422);
    expect(JSON.stringify(body)).toContain("topics");
    expect(cards).toEqual([]);
  });

  /** @scenario "The card says the limit cannot stop a topic test" */
  it("says how many texts a topic test groups, whatever the limit", async () => {
    const { cards, clicks } = clickableCards();
    const { send } = await mount({ key: { isLangy: true, clicks } });

    await send("/test", { ...TOPIC_BATCH, evaluator: TOPICS, limit: 1 });

    expect(cards).toEqual([
      expect.objectContaining({
        cost: "It groups the texts of at most 100 traces into topics in one go, with no estimate first, so the limit of USD 1 cannot stop it.",
      }),
    ]);
  });

  /** @scenario "A Yes does not cover what the project changed since" */
  it.each([
    ["published version of a workflow", "workflow"],
    ["default model", "without-a-model"],
    ["judge that stands in for a retired evaluator", "retired"],
  ])("asks again once the %s changed after the Yes", async (_part, monitorId) => {
    const { cards, clicks, clickYes } = clickableCards();
    const { model: _model, ...settings } = JUDGE.settings;
    let isChanged = false;
    const now = (part: string) => (isChanged ? `${part}_2` : `${part}_1`);
    const { send, judged } = await mount({
      key: { isLangy: true, clicks },
      saved: [
        ...MONITORS,
        { ...angryWith({ evaluator: { config: { ...JUDGE, settings } } }), id: "without-a-model" },
        {
          ...angryWith({ checkType: RETIRED.evaluatorType, evaluator: { config: RETIRED } }),
          id: "retired",
        },
      ],
      publishedVersion: () => now("version"),
      defaultModel: async () => now("openai/model"),
      standIns: async () => [
        {
          ...OWN_DECISION_JUDGE,
          settings: { ...OWN_DECISION_JUDGE.settings, model: now("own/decision") },
        },
      ],
    });
    const body = { monitorId, limitUsd: 1 };
    await send("/test", body);
    clickYes();
    expect((await send("/test", body)).status).toBe(200);
    clickYes();
    const before = judged.length;

    isChanged = true;

    expect((await send("/test", body)).status).toBe(409);
    expect(judged).toHaveLength(before);
    expect(cards).toHaveLength(2);
  });

  /** @scenario "The card counts the traces picked by id" */
  it("counts the traces picked by id, not the limit", async () => {
    const { cards, clicks } = clickableCards();
    const { send } = await mount({ key: { isLangy: true, clicks } });
    const traceIds = ["trace-0", "trace-1", "trace-1"];

    await send("/test", { monitorId: "angry", traceIds, limit: 1, limitUsd: 1 });

    expect(cards).toEqual([
      expect.objectContaining({ cost: "It judges at most 2 traces and stops at USD 1." }),
    ]);
  });

  /** @scenario "A Yes does not cover what was changed since" */
  it.each([
    ["query", { query: OTHER_QUERY }],
    ["judge model", settingsChange({ model: "openai/gpt-5" })],
    ["judge prompt", settingsChange({ prompt: "Is the customer happy?" })],
    ["workflow version", { evaluator: { workflowVersionId: "version_2" } }],
  ])("asks again once the saved %s changed after the Yes", async (_part, change) => {
    const { cards, clicks, clickYes } = clickableCards();
    const saved = [angryWith({ evaluator: { workflowVersionId: "version_1" } })];
    const { send, judged } = await mount({ key: { isLangy: true, clicks }, saved });
    const body = { monitorId: "angry", limitUsd: 1 };
    await send("/test", body);
    clickYes();

    saved[0] = angryWith({ evaluator: { workflowVersionId: "version_1" }, ...change });
    const answer = await send("/test", body);

    expect(answer).toMatchObject({ status: 409, body: { code: "langy_confirmation_required" } });
    expect(judged).toEqual([]);
    expect(cards).toHaveLength(2);
  });

  /** @scenario "What changes while the request is read is not judged" */
  it("judges nothing once a free check became a paid judge", async () => {
    const { cards, clicks } = clickableCards();
    const free = { evaluatorType: "langevals/exact_match", settings: {} };
    const saved = [angryWith({ checkType: free.evaluatorType, evaluator: { config: free } })];
    const { send, judged } = await mount({
      key: { isLangy: true, clicks },
      saved,
      onSavedRead: () => (saved[0] = angryWith()),
    });

    const answer = await send("/test", { monitorId: "angry", limitUsd: 1 });

    expect(answer).toMatchObject({ status: 409, body: { code: "langy_confirmation_required" } });
    expect([cards, judged]).toEqual([[], []]);
  });

  /** @scenario "The card says when the limit cannot stop a run" */
  it.each([
    ["workflow", "workflow", true],
    ["code", "code", true],
    ["judge on a model with no readable cost", "angry", false],
  ])("says the cost of a %s cannot be read", async (_kind, monitorId, isCostKnown) => {
    const { cards, clicks } = clickableCards();
    const { send } = await mount({ key: { isLangy: true, clicks }, isCostKnown });

    await send("/test", { monitorId, limitUsd: 1 });

    expect(cards).toEqual([
      expect.objectContaining({
        cost: "It judges at most 5 traces. LangWatch cannot read its cost, so the limit of USD 1 cannot stop it.",
      }),
    ]);
  });

  /** @scenario "A paid run that would be refused shows no card" */
  it.each([
    ["without a limit", { monitorId: "angry" }, 422],
    ["of an unknown evaluation", { monitorId: "elsewhere", limitUsd: 1 }, 404],
    ["with a spent budget", { monitorId: "angry", limitUsd: 1 }, 402],
  ])("refuses a test %s with no card", async (_which, body, status) => {
    const { cards, clicks } = clickableCards();
    const { send } = await mount({
      key: { isLangy: true, clicks },
      ...(status === 402 ? { budget: SPENT_BUDGET } : {}),
    });

    expect((await send("/test", body)).status).toBe(status);
    expect(cards).toEqual([]);
  });

  /** @scenario "A paid run that would be refused shows no card" */
  it("refuses topics on a dataset with no card", async () => {
    const { cards, clicks } = clickableCards();
    const { send } = await mount({ key: { isLangy: true, clicks } });

    const answer = await send("/test/dataset", { ...DATASET_BODY, evaluator: TOPICS });

    expect(answer.status).toBe(422);
    expect(answer.body.code).toBe("online_evaluation_test_topics_unsupported");
    expect(cards).toEqual([]);
  });

  /** @scenario "What costs nothing asks for no click" */
  it("previews, and tests a check that calls no model, without a card", async () => {
    const { cards, clicks } = clickableCards();
    const { send } = await mount({
      key: { isLangy: true, clicks },
      judge: async () => ({ status: "processed", passed: true }),
    });

    const previewed = await send("/preview-traces", { monitorId: "angry" });
    const tested = await send("/test", {
      query: SAVED_QUERY,
      evaluator: { evaluatorType: "langevals/exact_match" },
    });

    expect([previewed.status, tested.status]).toEqual([200, 200]);
    expect(cards).toEqual([]);
  });

  /** @scenario "Another key tests without a click" */
  it("lets a person's own key test without a card", async () => {
    const { cards, clicks } = clickableCards();
    const { send } = await mount({ key: { isLangy: false, clicks } });

    expect((await send("/test", { monitorId: "angry", limitUsd: 1 })).status).toBe(200);
    expect(cards).toEqual([]);
  });
});
