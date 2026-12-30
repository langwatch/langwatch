/**
 * @vitest-environment node
 * Calls to the legacy evaluate route, reported, folded and written to the migrated evaluation_runs
 * table, then read by the online evaluation results, for a project with two online evaluations.
 * @see modules/evaluation/specs/online-evaluation-results.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { bindMiddlewareContext, createRestRuntime } from "@langwatch/api/rest";
import { ClickHouseQueryClient, type QueryDriver, TenantGuard } from "@langwatch/clickhouse-client";
import {
  EVALUATION_COMMAND_TYPES,
  evaluationReportedEventSchema,
  type EvaluationApi,
  type EvaluationRunData,
  type ReportEvaluationCommandData,
} from "@langwatch/evaluation-contract";
import { createTenantId, type FoldProjectionStore } from "@langwatch/eventing";
import { generate } from "@langwatch/ksuid";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ownProof } from "../../__tests__/support/authorization-proofs.fixture.ts";
import { lateEvaluateCallsOverMemory } from "../../__tests__/support/late-evaluate-calls.fixtures.ts";
import {
  deleteSeededTenantRows,
  startMigratedClickHouse,
} from "../../__tests__/support/monitor-performance.fixtures.ts";
import { EvaluationRunFoldProjection } from "../../eventing/evaluation-run.projection.ts";
import { authorizedClickHouseFor } from "../../repositories/clickhouse/__tests__/support/authorized-clickhouse.support.ts";
import { ClickHouseEvaluationSession } from "../../repositories/clickhouse/clickhouse.evaluation-session.store.ts";
import { EvaluationRunClickHouseReadRepository } from "../../repositories/clickhouse/evaluation-run-read.repository.ts";
import { EvaluationRunClickHouseWriteRepository } from "../../repositories/clickhouse/evaluation-run-write.repository.ts";
import { ClickHouseOnlineEvaluationResultsRepository } from "../../repositories/clickhouse/online-evaluation-results.repository.ts";
import { EvaluationCommandService } from "../../services/evaluation-command.service.ts";
import { evaluationsLegacyRest, guardrailCallCredential } from "../evaluations-legacy.rest.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const suffix = generate("test").toString();
const tenantId = `test-legacy-evaluate-origin-${suffix}`;
const traceId = `trace-${suffix}`;
const FIRST = `monitor-first-${suffix}`;
const SECOND = `monitor-second-${suffix}`;
const HOUR_MS = 60 * 60 * 1000;

/** The route over a project whose slug `first` names the first online evaluation. */
function doorOverTwoEvaluations() {
  const reported: ReportEvaluationCommandData[] = [];
  const app = createApiFixture<EvaluationApi>({
    ...lateEvaluateCallsOverMemory(),
    guardrailCallsFailClosed: async () => false,
    findModelForFeature: async () => null,
    listCustomEvaluators: async () => [],
    findMonitorBySlug: async ({ slug }) =>
      slug === "first"
        ? {
            id: FIRST,
            name: "First",
            checkType: "langevals/llm_boolean",
            parameters: {},
            enabled: true,
            evaluatorVersion: 1,
            verdictEngine: null,
          }
        : null,
    reportEvaluation: async (data) => {
      reported.push(data);
    },
    recordEvaluationCost: async () => ({ id: "cost-1" }),
    runEvaluator: async () => ({ status: "processed", passed: true, score: 1 }),
  } as Partial<EvaluationApi>);
  const rest = createRestRuntime({
    authorization: restTestAuthorization(),
    identity: {
      authorize: () => ({ permitted: true }) as never,
      authenticate: () => ({
        actor: { type: "user", id: "user-1" },
        scope: { tier: "project", id: tenantId },
      }),
    },
  });
  const mounted = rest.mount(evaluationsLegacyRest.router(), {
    middlewareContext: [
      bindMiddlewareContext(guardrailCallCredential, () => ({ principal: null })),
    ],
    app: () => app,
    onError: (error, context) => context.json({ error: String(error) }, 500),
  });
  const call = (path: string, body: Record<string, unknown>) =>
    mounted.fetch(
      new Request(`http://api.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          data: { input: "hi", output: "hello" },
          trace_id: traceId,
          ...body,
        }),
      }),
    );
  return { call, reported };
}

/** The run a report command folds into, as the pipeline stores it. */
async function runOf(command: ReportEvaluationCommandData): Promise<EvaluationRunData> {
  const Report = EvaluationCommandService.create().report;
  const validated = Report.schema.validate(command);
  if (!validated.success) throw new Error("the report command was refused");
  const [event] = await new Report().handle({
    tenantId: createTenantId(command.tenantId),
    aggregateId: command.evaluationId,
    type: EVALUATION_COMMAND_TYPES.REPORT,
    data: validated.data,
  });
  const store: FoldProjectionStore<EvaluationRunData> = {
    get: async () => ({ kind: "empty" as const }),
    store: async () => {},
  };
  const projection = EvaluationRunFoldProjection.create({ store });
  const now = Date.now();
  return {
    ...projection.handleEvaluationReported(
      evaluationReportedEventSchema.parse(event),
      projection.init(),
    ),
    scheduledAt: now,
    createdAt: now,
    updatedAt: now,
    LastEventOccurredAt: now,
  };
}

let clickHouse: ClickHouseClient;
let routeRuns: ReportEvaluationCommandData[] = [];

function resultsRepository() {
  const driver: QueryDriver = {
    async execute<Row>(request: Parameters<QueryDriver["execute"]>[0]) {
      const result = await clickHouse.query({
        query: request.sql,
        format: "JSONEachRow",
        ...(request.params === undefined ? {} : { query_params: request.params }),
        ...(request.settings === undefined ? {} : { clickhouse_settings: request.settings }),
      });
      return { rows: await result.json<Row>() };
    },
    async insert() {
      throw new Error("the results read never writes");
    },
    async command() {
      throw new Error("the results read never runs a command");
    },
  };
  const client = new ClickHouseQueryClient({ tenantGuard: new TenantGuard(), driver });
  return ClickHouseOnlineEvaluationResultsRepository.create({
    resolveClient: async (tenant) => new ClickHouseEvaluationSession(client, tenant),
    resolveQueryClient: async () => client,
  });
}

describe.skipIf(!clickHouseUrl)("the legacy evaluate route over two online evaluations", () => {
  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
    const { call, reported } = doorOverTwoEvaluations();
    const naming = { evaluator_id: SECOND };
    for (const [path, body] of [
      ["/api/evaluations/first/evaluate", naming],
      ["/api/evaluations/first/evaluate", { ...naming, as_guardrail: true }],
      ["/api/guardrails/first/evaluate", naming],
    ] as const) {
      const response = await call(path, body);
      if (response.status !== 200) throw new Error(`${path} answered ${response.status}`);
    }
    routeRuns = [...reported];

    const writes = EvaluationRunClickHouseWriteRepository.create({
      resolveClient: async () => clickHouse as never,
    });
    const onlineRun: ReportEvaluationCommandData = {
      tenantId,
      evaluationId: `eval-online-${suffix}`,
      evaluatorId: FIRST,
      evaluatorType: "langevals/llm_boolean",
      traceId,
      isGuardrail: false,
      status: "processed",
      passed: true,
      origin: "online",
      occurredAt: Date.now(),
    };
    for (const command of [...routeRuns, onlineRun]) {
      await writes.upsert({ data: await runOf(command), tenantId });
    }
  }, 120_000);

  afterAll(async () => {
    if (clickHouse) await deleteSeededTenantRows({ client: clickHouse, tenantId });
  });

  describe("when it is called on the first evaluation's slug naming the second's id", () => {
    /** @scenario "Calls on one evaluation's slug that name another evaluation's id never count" */
    it("stores every run, evaluate and guardrail calls alike, with origin evaluate", async () => {
      expect(routeRuns.map((run) => [run.evaluatorId, run.isGuardrail])).toEqual([
        [SECOND, false],
        [FIRST, true],
        [FIRST, true],
      ]);

      const reads = EvaluationRunClickHouseReadRepository.create({
        clickhouse: authorizedClickHouseFor(clickHouse),
      });
      const stored = await reads.findByTraceId({
        authorization: ownProof({ projectId: tenantId }),
        traceId,
      });
      const byId = new Map(stored.map((run) => [run.evaluationId, run.origin]));

      expect(routeRuns.map((run) => byId.get(run.evaluationId))).toEqual([
        "evaluate",
        "evaluate",
        "evaluate",
      ]);
    });

    /** @scenario "Calls on one evaluation's slug that name another evaluation's id never count" */
    it("counts none of them for either evaluation, only the first's online run", async () => {
      const buckets = await resultsRepository().findBuckets({
        tenantId,
        monitorIds: [FIRST, SECOND],
        startMs: Date.now() - 24 * HOUR_MS,
        endMs: Date.now() + HOUR_MS,
        granularity: "day",
        timeZone: "UTC",
        byVersion: false,
      });
      const runsOf = (monitorId: string) =>
        buckets
          .filter((bucket) => bucket.monitorId === monitorId)
          .reduce((sum, bucket) => sum + bucket.runs, 0);

      expect([runsOf(FIRST), runsOf(SECOND)]).toEqual([1, 0]);
    });
  });
});
