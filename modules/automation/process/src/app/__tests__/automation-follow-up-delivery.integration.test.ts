/**
 * @vitest-environment node
 * A worker with the automation module installed, over memory: an evaluation result goes in
 * through the module's own peer subscriber, settles, and leaves as dataset rows and webhooks.
 * Spec: modules/automation/specs/follow-up-delivery-end-to-end.feature
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { AnnotationApi } from "@langwatch/annotation-contract";
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  AutomationApi,
  type AutomationServerConfig,
  type CreateTriggerCommand,
} from "@langwatch/automation-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { Dataset, DatasetApi } from "@langwatch/dataset-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import {
  EVALUATION_REPORTED_EVENT_TYPE,
  type EvaluationApi,
  type EvaluationRunData,
} from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import {
  createTenantId,
  type Event,
  type EventSubscriberDefinition,
  EventSourcing,
  InMemoryProcessStore,
} from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { NotificationService } from "@langwatch/notification-contract";
import { createApp } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import type { ProjectApi } from "@langwatch/project-contract";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import type { SlackApi } from "@langwatch/slack-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowEpochMs, Temporal, toDate } from "@langwatch/time";
import {
  SPAN_RECEIVED_EVENT_TYPE,
  type TraceApi,
  type TraceRecord,
} from "@langwatch/trace-contract";
import type { UserApi } from "@langwatch/user-contract";
import type { WebhookApi, WebhookSendRequest } from "@langwatch/webhook-contract";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { contentRestriction } from "../../__tests__/fixtures/content-restriction.fixture.ts";
import {
  SETTLEMENT_PROJECT,
  settlementSummary,
} from "../../__tests__/fixtures/settlement.fixtures.ts";
import { failingResultsPlan, followUpMonitor } from "../../__tests__/testing.ts";
import { automationProcessModule } from "../../automation.module.ts";
import { AutomationPersistCapService } from "../../features/runaway/services/persist-cap.service.ts";

const PROJECT = "project-1";
const MONITOR = "monitor-judge";
const TRACES = ["trace-a", "trace-b", "trace-c"];

const CONFIG: AutomationServerConfig = {
  emailHourlyCap: 100,
  tenantDailyCap: 10_000,
  persistDailyCapFree: 50,
  persistDailyCapPaid: 500,
  persistDailyCapEnterprise: 5_000,
  publicBaseUrl: "https://app.langwatch.test",
  slackApiBase: "https://slack.com/api",
  slackWebhookBase: "https://hooks.slack.com",
  allowInsecureLocalUrls: false,
};

const datasetOf = (columns: string[]) => async (): Promise<Dataset> =>
  ({
    id: "dataset-1",
    name: "bad replies",
    columnTypes: columns.map((name) => ({ name, type: "string" })),
  }) as Dataset;

/** The trace as its owner returns it: the question and the reply, on one LLM span. */
function traceWith(traceId: string): TraceRecord {
  return {
    trace_id: traceId,
    project_id: PROJECT,
    metadata: { labels: ["checkout"] },
    input: { value: `question of ${traceId}` },
    output: { value: `reply of ${traceId}` },
    timestamps: { started_at: 100, inserted_at: 100, updated_at: 100 },
    spans: [
      {
        span_id: `span-${traceId}`,
        trace_id: traceId,
        type: "llm",
        input: { type: "text", value: `question of ${traceId}` },
        output: { type: "text", value: `reply of ${traceId}` },
        timestamps: { started_at: 100, finished_at: 200 },
      },
    ],
  } as TraceRecord;
}

/** A failing LLM-judge result of the monitor on `traceId`, as evaluation stores it. */
function failingRun(traceId: string): EvaluationRunData {
  const at = nowEpochMs();
  return {
    evaluationId: `eval-${traceId}`,
    evaluatorId: MONITOR,
    evaluatorType: "langevals/llm_boolean",
    evaluatorName: "Is the reply good",
    traceId,
    isGuardrail: false,
    status: "processed",
    score: null,
    passed: false,
    label: null,
    details: "the reply is bad",
    inputs: null,
    error: null,
    errorDetails: null,
    origin: "online",
    createdAt: at,
    updatedAt: at,
    LastEventOccurredAt: at,
    archivedAt: null,
    scheduledAt: at,
    startedAt: at,
    completedAt: at,
    costId: null,
  } as EvaluationRunData;
}

/** The reported event evaluation writes for that result. */
function reportedEvent(traceId: string): Event {
  const at = nowEpochMs();
  return {
    id: `event-${traceId}`,
    aggregateId: `eval-${traceId}`,
    aggregateType: "evaluation",
    tenantId: createTenantId(PROJECT),
    createdAt: at,
    occurredAt: at,
    type: EVALUATION_REPORTED_EVENT_TYPE,
    version: "2026-01-01",
    data: {
      status: "processed",
      traceId,
      evaluatorId: MONITOR,
      evaluatorType: "langevals/llm_boolean",
      evaluatorName: "Is the reply good",
      isGuardrail: false,
      passed: false,
      reason: "the reply is bad",
      origin: "online",
    },
  };
}

/** The peer lane each delivered event type reaches. */
const LANES: Record<string, string> = {
  [EVALUATION_REPORTED_EVENT_TYPE]: "evaluationReportedTriggerMatch",
  [SPAN_RECEIVED_EVENT_TYPE]: "traceSpanTriggerMatch",
};

/** The span event trace writes when the trace arrives. */
function spanEvent(traceId: string): Event {
  const at = nowEpochMs();
  return {
    id: `span-event-${traceId}`,
    aggregateId: traceId,
    aggregateType: "trace",
    tenantId: createTenantId(PROJECT),
    createdAt: at,
    occurredAt: at,
    type: SPAN_RECEIVED_EVENT_TYPE,
    version: "2026-01-01",
    data: {},
  };
}

type Peers = Readonly<{
  webhook?: WebhookApi;
  dataset: DatasetApi;
  analytics?: AnalyticsApi;
  trace: TraceApi;
  evaluation: EvaluationApi;
}>;

/** A booted worker; its own peer subscriber delivers evaluation results into the pipeline. */
async function bootWorker(peers: Peers) {
  AutomationPersistCapService.resetPlanCache();
  const processStore = InMemoryProcessStore.createForTesting();
  const eventing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    processStore,
    executionTarget: "worker",
    consumersEnabled: true,
  });
  const resolver = SecretsResolver.over(
    SecretsChain.start({ environment: { NEXTAUTH_SECRET: "session-secret" } }).withEnv(),
  );
  const runtime = await createApp({
    role: "worker",
    secrets: (owner, declared) => resolver.scopeTo(owner, declared),
  })
    .withModules([automationProcessModule])
    .withConfig({ automation: CONFIG })
    .withStores(memoryStores())
    .withEventing(eventing)
    .provide({
      "data-retention": createApiFixture<DataRetentionApi>({}),
      "feature-flag": createApiFixture<FeatureFlagApi>({
        resolveEnabledState: async () => "on",
      }),
      analytics: peers.analytics ?? createApiFixture<AnalyticsApi>(),
      monitor: createApiFixture<MonitorApi>({
        getAllByIds: async ({ monitorIds }) =>
          monitorIds.includes(MONITOR) ? [followUpMonitor({ id: MONITOR })] : [],
      }),
      evaluator: createApiFixture<EvaluatorApi>(),
      entitlement: createApiFixture<EntitlementApi>({
        getActivePlan: async () =>
          ({
            planSource: "subscription",
            type: "LAUNCH",
            name: "Launch",
            free: false,
            maxTriggerPersistDispatchesPerDay: 1_000,
          }) as Awaited<ReturnType<EntitlementApi["getActivePlan"]>>,
      }),
      project: createApiFixture<ProjectApi>({
        getOrganizationId: async () => "organization-1",
        findOrganizationId: async () => "organization-1",
        findById: async (id) => (id === PROJECT ? SETTLEMENT_PROJECT : null),
      }),
      "audit-log": createApiFixture<AuditLogApi>(),
      trace: peers.trace,
      evaluation: peers.evaluation,
      dataset: peers.dataset,
      annotation: createApiFixture<AnnotationApi>(),
      authz: createApiFixture<AuthzApi>({ findClosedPersonalProjects: async () => new Set() }),
      notification: createApiFixture<NotificationService>(),
      slack: createApiFixture<SlackApi>(),
      webhook: peers.webhook ?? createApiFixture<WebhookApi>(),
      user: createApiFixture<UserApi>(),
    })
    .boot();
  onTestFinished(() => runtime.stop());
  await runtime.start();

  const subscribers = new Map<string, EventSubscriberDefinition>();
  const pipeline = eventing.definitions.find(({ metadata }) => metadata.name === "automations");
  pipeline?.open((definition) => {
    for (const projection of definition.globalProjections ?? []) {
      projection.register(
        createApiFixture<Parameters<typeof projection.register>[0]>({
          registerEventSubscriber: (subscriber) =>
            void subscribers.set(subscriber.name, subscriber as EventSubscriberDefinition),
        }),
      );
    }
  });
  const deliver = async (event: Event) => {
    const lane = subscribers.get(`automations.${LANES[event.type]}`);
    if (!lane) throw new Error(`the worker registers no lane for ${event.type}`);
    await lane.handle(event, { tenantId: PROJECT, aggregateId: event.aggregateId });
  };
  return { automations: runtime.service(AutomationApi), deliver };
}

function followUp(
  id: string,
  action: CreateTriggerCommand["action"],
  actionParams: CreateTriggerCommand["actionParams"],
  query = `SELECT TraceId, Passed, Reason FROM evaluations WHERE EvaluatorId = '${MONITOR}' AND Passed = 0`,
): CreateTriggerCommand {
  return {
    id,
    projectId: PROJECT,
    name: `Judge says bad: ${action}`,
    action,
    actionParams,
    query,
    monitorId: MONITOR,
    matchPlan: failingResultsPlan(MONITOR),
    notificationCadence: "immediate",
    traceDebounceMs: 0,
    lastRunAt: toDate(Temporal.Instant.fromEpochMilliseconds(0)),
  };
}

function tracesHolding(traceIds: readonly string[], extra: Partial<TraceApi> = {}): TraceApi {
  return createApiFixture<TraceApi>({
    findSummary: async ({ traceId }) => {
      if (!traceIds.includes(traceId)) return null;
      const at = nowEpochMs();
      return settlementSummary(traceId, { occurredAt: at, createdAt: at, updatedAt: at });
    },
    getById: async ({ traceId }) => traceWith(traceId),
    deriveEvents: async () => [],
    hideRestrictedContent: contentRestriction({ restricted: false }),
    findTraceLabels: async () => [],
    ...extra,
  });
}

function evaluationsHolding(
  runs: readonly EvaluationRunData[],
  extra: Partial<EvaluationApi> = {},
) {
  return createApiFixture<EvaluationApi>({
    findRunsByTraceId: async ({ traceId }) => runs.filter((run) => run.traceId === traceId),
    findRunByEvaluationId: async ({ evaluationId }) =>
      runs.find((run) => run.evaluationId === evaluationId) ?? null,
    resolveRunInputs: async () => ({}),
    ...extra,
  });
}

describe("given an online LLM judge with two follow-up actions, add to dataset and call a webhook", () => {
  describe("when the judge labels three replies bad", () => {
    /** @scenario "Every failing trace of a judged evaluation lands in the dataset and calls the webhook once" */
    it("appends one row per trace and calls the webhook once per trace", async () => {
      const appended: Parameters<DatasetApi["batchCreateRecords"]>[0][] = [];
      const requests: WebhookSendRequest[] = [];
      const runs = TRACES.map(failingRun);
      const worker = await bootWorker({
        trace: tracesHolding(TRACES),
        evaluation: evaluationsHolding(runs),
        dataset: createApiFixture<DatasetApi>({
          findBySlugOrId: datasetOf(["TraceId", "Passed", "Reason"]),
          batchCreateRecords: async (input) => {
            appended.push(input);
            return [];
          },
        }),
        webhook: createApiFixture<WebhookApi>({
          sendRequest: async (request) => {
            requests.push(request);
            return { dispatchId: request.dispatchId, status: 200 } as Awaited<
              ReturnType<WebhookApi["sendRequest"]>
            >;
          },
        }),
        analytics: createApiFixture<AnalyticsApi>({
          resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "key" }),
          resolveProjectProtections: async () =>
            ({}) as Awaited<ReturnType<AnalyticsApi["resolveProjectProtections"]>>,
          assertLangWatchQLWithinBounds: async () => {},
          validateLangWatchQL: () => ({ parameters: [], appFunctions: [] }),
          hydrateLangWatchQLTextPage: async ({ traceIds }) => ({
            rows: traceIds.map((traceId) => ({
              TraceId: traceId,
              Passed: 0,
              Reason: "the reply is bad",
            })),
            isComplete: true,
          }),
        }),
      });
      await worker.automations.create(
        followUp("follow-up-dataset", "ADD_TO_DATASET", { datasetId: "dataset-1" }),
      );
      await worker.automations.create(
        followUp("follow-up-webhook", "SEND_WEBHOOK", {
          url: "https://hooks.acme.test/bad-replies",
          method: "POST",
        }),
      );

      for (const traceId of TRACES) {
        await worker.deliver(reportedEvent(traceId));
        // At-least-once: the same result is delivered again.
        await worker.deliver(reportedEvent(traceId));
      }

      await vi.waitFor(
        () => {
          expect(appended.flatMap(({ entries }) => entries)).toHaveLength(TRACES.length);
          expect(requests).toHaveLength(TRACES.length);
        },
        { timeout: 20_000, interval: 100 },
      );
      // Nothing more arrives once the settle windows have drained.
      await new Promise((resolve) => setTimeout(resolve, 1_500));

      const rows = appended.flatMap(({ entries }) => entries);
      expect(new Set(rows.map((row) => row.TraceId))).toEqual(new Set(TRACES));
      expect(new Set(rows.map((row) => row.id)).size).toBe(TRACES.length);
      expect(requests).toHaveLength(TRACES.length);
      const tracesPerCall = requests.map((request) => [
        ...new Set(JSON.stringify(request.body).match(/trace-[abc]/g) ?? []),
      ]);
      expect(tracesPerCall.map((ids) => ids.length)).toEqual([1, 1, 1]);
      expect(new Set(tracesPerCall.map((ids) => ids[0])).size).toBe(TRACES.length);
    });
  });
});

const LABELLED = "trace-labelled";
const UNLABELLED = "trace-unlabelled";

describe("given an automation on a label and a failed evaluation result that adds mapped rows to a dataset", () => {
  describe("when a matching trace and one without the label arrive and the evaluation fails on both", () => {
    /** @scenario "A trace matching a label and a failed evaluation lands as one mapped dataset row" */
    it("appends one row with the mapped columns for the matching trace only", async () => {
      const appended: Parameters<DatasetApi["batchCreateRecords"]>[0][] = [];
      const traceIds = [LABELLED, UNLABELLED];
      const runs = traceIds.map(failingRun);
      const worker = await bootWorker({
        trace: tracesHolding(traceIds, {
          matchesTraceFilters: ({ filters, foldState }) =>
            JSON.stringify(filters["metadata.labels"]) === JSON.stringify(["checkout"]) &&
            foldState.traceId === LABELLED,
        }),
        evaluation: evaluationsHolding(runs, {
          matchesEvaluationFilters: ({ filters, evaluations }) => {
            const wanted = filters["evaluations.passed"] as Record<string, string[]>;
            return (evaluations ?? []).some(
              (run) => wanted[run.evaluatorId]?.includes(String(run.passed)) ?? false,
            );
          },
        }),
        dataset: createApiFixture<DatasetApi>({
          findBySlugOrId: datasetOf(["question", "answer"]),
          batchCreateRecords: async (input) => {
            appended.push(input);
            return [];
          },
        }),
      });
      await worker.automations.create({
        id: "label-and-failed",
        projectId: PROJECT,
        name: "Checkout replies the judge failed",
        action: "ADD_TO_DATASET",
        actionParams: {
          datasetId: "dataset-1",
          datasetMapping: {
            mapping: { question: { source: "input" }, answer: { source: "output" } },
            expansions: [],
          },
        },
        filters: {
          "metadata.labels": ["checkout"],
          "evaluations.passed": { [MONITOR]: ["false"] },
        },
        traceDebounceMs: 0,
        lastRunAt: toDate(Temporal.Instant.fromEpochMilliseconds(0)),
      });

      for (const traceId of traceIds) {
        await worker.deliver(spanEvent(traceId));
        await worker.deliver(reportedEvent(traceId));
      }

      await vi.waitFor(() => expect(appended).toHaveLength(1), { timeout: 20_000, interval: 100 });
      await new Promise((resolve) => setTimeout(resolve, 1_500));

      expect(appended).toHaveLength(1);
      expect(appended[0]?.entries).toEqual([
        {
          id: `label-and-failed-${LABELLED}-0`,
          question: `question of ${LABELLED}`,
          answer: `reply of ${LABELLED}`,
        },
      ]);
    });
  });
});
