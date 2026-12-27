/**
 * The evaluation module installed as a worker hosts it, over its memory repositories. Log and
 * trace are not installed: each one's recorded fact is appended as its contract defines it.
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { AnnotationApi } from "@langwatch/annotation-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { DatasetApi } from "@langwatch/dataset-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { EvaluationApi, type EvaluationRunData } from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import {
  createTenantId,
  defineAggregate,
  definePipeline,
  EventSourcing,
  InMemoryProcessStore,
} from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import {
  CANONICAL_LOG_RECORD_RECEIVED_EVENT_TYPE,
  CANONICAL_LOG_RECORD_RECEIVED_EVENT_VERSION_LATEST,
  type CanonicalLogRecord,
  canonicalLogRecordReceivedEventSchema,
} from "@langwatch/log-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { NotificationService } from "@langwatch/notification-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { createApp } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import type { ProjectApi } from "@langwatch/project-contract";
import type { StoredObjectApi } from "@langwatch/stored-object-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { spanReceivedEventSchema, type TraceApi } from "@langwatch/trace-contract";
import type { UserApi } from "@langwatch/user-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { onTestFinished, vi } from "vitest";

import { ownProof } from "../../__tests__/support/authorization-proofs.fixture.ts";
import { ErasedTraces } from "../../__tests__/support/erased-traces.fixture.ts";
import {
  EVALUATION_TEST_CONFIG,
  installableEvaluation,
} from "../../app/__tests__/evaluation.fixture.ts";
import {
  createFoldState,
  createSpanReceivedEvent,
  OCCURRED_AT,
  TENANT_ID,
} from "./trace-span-event.fixtures.ts";

export const RESULT_TRACE_ID = "aaaa0000000000000000000000000001";

/** Every attribute the convention defines for a result, and the response id beside them. */
export const RESULT = {
  "gen_ai.evaluation.name": "studio.probe",
  "gen_ai.evaluation.score.value": "0.5",
  "gen_ai.evaluation.score.label": "relevant",
  "gen_ai.evaluation.explanation": "It answers the question.",
  "gen_ai.response.id": "chatcmpl-123",
};

export function resultLogRecord({
  attributes = RESULT,
  ...overrides
}: Partial<CanonicalLogRecord> & { attributes?: Record<string, string> } = {}): CanonicalLogRecord {
  return {
    tenantId: TENANT_ID,
    organizationId: "organization-1",
    recordId: "a".repeat(64),
    resourceSchemaUrl: "",
    resourceAttributesJson: "[]",
    resourceAttributesFlatJson: "{}",
    resourceAttributeKeys: [],
    resourceDroppedAttributesCount: 0,
    scopeSchemaUrl: "",
    scopeName: "scope",
    scopeVersion: "",
    scopeAttributesJson: "[]",
    scopeAttributeKeys: [],
    scopeDroppedAttributesCount: 0,
    wireTraceId: RESULT_TRACE_ID,
    wireSpanId: "bbbb000000000001",
    correlationTraceId: RESULT_TRACE_ID,
    correlationSpanId: "bbbb000000000001",
    correlationSource: "wire",
    timeUnixNano: "1700000000500000000",
    observedTimeUnixNano: "1700000000500000000",
    timeUnixMs: OCCURRED_AT,
    severityNumber: 9,
    severityText: "INFO",
    bodyType: "empty",
    bodyJson: "null",
    bodyText: null,
    attributesJson: "[]",
    attributesFlatJson: JSON.stringify(attributes),
    attributeKeys: Object.keys(attributes),
    droppedAttributesCount: 0,
    flags: 0,
    eventName: "gen_ai.evaluation.result",
    providerKind: "generic",
    providerEventKind: "",
    providerEventSequence: "",
    providerSessionId: "",
    providerConversationId: "",
    providerPromptId: "",
    piiRedactionLevel: "STRICT",
    canonicalPayload: "{}",
    canonicalSizeBytes: 2,
    occurredAt: OCCURRED_AT,
    acceptedAt: OCCURRED_AT,
    ...overrides,
  };
}

/** The modules evaluation calls. None of them plays a part in a reported result. */
function peers({ erasedTraces }: { erasedTraces: ErasedTraces }) {
  return {
    authz: createApiFixture<AuthzApi>({
      authorizeInternal: async ({ projectId }) => ownProof({ projectId }),
    }),
    workflow: createApiFixture<WorkflowApi>(),
    trace: createApiFixture<TraceApi>({
      findSummary: async () => createFoldState({ traceId: RESULT_TRACE_ID }),
      findErasedTraceIds: erasedTraces.findErasedTraceIds,
    }),
    "model-provider": createApiFixture<ModelProviderApi>(),
    "feature-flag": createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
    evaluator: createApiFixture<EvaluatorApi>(),
    monitor: createApiFixture<MonitorApi>({ getEnabledOnMessageMonitors: async () => [] }),
    "stored-object": createApiFixture<StoredObjectApi>(),
    dataset: createApiFixture<DatasetApi>(),
    "instant-eval-judge": createApiFixture<InstantEvalJudgeApi>(),
    analytics: createApiFixture<AnalyticsApi>({
      findEvaluationAnalytics: async () => null,
      upsertEvaluationAnalytics: async () => undefined,
      upsertEvaluationAnalyticsBatch: async () => undefined,
      appendEvaluationAnalyticsRollup: async () => undefined,
      appendEvaluationAnalyticsRollupBatch: async () => undefined,
    }),
    project: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
    organization: createApiFixture<OrganizationApi>(),
    notification: createApiFixture<NotificationService>(),
    "data-privacy": createApiFixture<DataPrivacyApi>(),
    entitlement: createApiFixture<EntitlementApi>(),
    annotation: createApiFixture<AnnotationApi>(),
    user: createApiFixture<UserApi>(),
    "data-retention": createApiFixture<DataRetentionApi>({
      getPlatformDefaultRetentionDays: () => 30,
      getResolvedForProject: async () => ({ traces: 30, scenarios: 30, experiments: 30 }),
    }),
  };
}

/**
 * Evaluation under fake time, starting when the results were accepted. Every delivery is a new
 * event, as a re-sent export's is, so only the evaluation id keeps a result from doubling.
 */
export async function installedEvaluation(
  /** Peers a test plays a part with, in place of the ones above. */
  overrides: Partial<ReturnType<typeof peers>> = {},
) {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: OCCURRED_AT });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const erasedTraces = new ErasedTraces();
  const eventStore = EventStoreMemory.createForTesting();
  const eventing = new EventSourcing({
    eventStore,
    processStore: InMemoryProcessStore.createForTesting(),
    executionTarget: "worker",
    consumersEnabled: true,
  });
  const log = eventing.register(
    definePipeline({ name: "log_stand_in", aggregate: defineAggregate({ type: "log" }) })
      .withEvents([canonicalLogRecordReceivedEventSchema])
      .build(),
  );
  const trace = eventing.register(
    definePipeline({ name: "trace_stand_in", aggregate: defineAggregate({ type: "trace" }) })
      .withEvents([spanReceivedEventSchema])
      .build(),
  );
  const runtime = await createApp({ role: "worker" })
    .withModules([installableEvaluation])
    .withConfig({ evaluation: EVALUATION_TEST_CONFIG })
    .withStores(memoryStores())
    .withEventing(eventing)
    .provide({ ...peers({ erasedTraces }), ...overrides })
    .boot();
  onTestFinished(() => runtime.stop());

  const tenantId = createTenantId(TENANT_ID);
  let deliveries = 0;
  const nextEventId = () => `event-${++deliveries}`;
  /** The memory queue answers a delivery once every lane ran it, each after its own delay. */
  const settle = async (delivery: Promise<void>) => {
    let isSettled = false;
    const settled = delivery.finally(() => {
      isSettled = true;
    });
    while (!isSettled) {
      await vi.advanceTimersByTimeAsync(1_000);
      await new Promise((resolve) => setImmediate(resolve));
    }
    await settled;
  };

  return {
    async hearLog(record: CanonicalLogRecord): Promise<void> {
      await settle(
        log.service.storeEvents(
          [
            {
              id: nextEventId(),
              aggregateId: record.recordId,
              aggregateType: "log",
              tenantId,
              createdAt: record.acceptedAt,
              occurredAt: record.occurredAt,
              type: CANONICAL_LOG_RECORD_RECEIVED_EVENT_TYPE,
              version: CANONICAL_LOG_RECORD_RECEIVED_EVENT_VERSION_LATEST,
              data: record,
            },
          ],
          { tenantId },
        ),
      );
    },
    async hearSpan(span: OtlpSpan): Promise<void> {
      await settle(
        trace.service.storeEvents(
          [createSpanReceivedEvent(span, { id: nextEventId(), aggregateId: RESULT_TRACE_ID })],
          { tenantId },
        ),
      );
    },
    deleteTraceForever: () =>
      erasedTraces.deleteForever({ projectId: TENANT_ID, traceId: RESULT_TRACE_ID }),
    /** The evaluations stored on the trace, by evaluator name. */
    async runs(): Promise<EvaluationRunData[]> {
      const runs = await runtime
        .service(EvaluationApi)
        .findRunsByTraceId({ tenantId: TENANT_ID, traceId: RESULT_TRACE_ID });
      return runs.toSorted((a, b) => (a.evaluatorName ?? "").localeCompare(b.evaluatorName ?? ""));
    },
  };
}
