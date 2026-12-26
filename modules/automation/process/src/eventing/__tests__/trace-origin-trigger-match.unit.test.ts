/**
 * @vitest-environment node
 * When a trace's origin resolution is matched against the trace's stored origin, on the lane the
 * automations pipeline registers and with the queue's own due time: the job's score plus its delay.
 * Spec: modules/automation/specs/automation-peer-subscribers.feature
 */
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import type { TriggerMatchRecordedEventData } from "@langwatch/automation-contract";
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import {
  createTenantId,
  defineAggregate,
  definePipeline,
  EventSourcing,
  EventUtils,
} from "@langwatch/eventing";
import {
  type EventSourcedQueueDefinition,
  EventStoreMemory,
  InMemoryProcessStore,
} from "@langwatch/eventing/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import {
  ORIGIN_RESOLVED_EVENT_TYPE,
  ORIGIN_RESOLVED_EVENT_VERSION_LATEST,
  type OriginResolvedEvent,
  originResolvedEventSchema,
} from "@langwatch/trace-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  inertBatchAlerts,
  inertFollowUps,
  inertPeerReactions,
} from "../../__tests__/fixtures/pipeline-test-harness.ts";
import {
  settlementSummary,
  settlementTrigger,
} from "../../__tests__/fixtures/settlement.fixtures.ts";
import {
  fixedQueryFlag,
  labelRemovalOver,
  monitorGateOver,
  recordingMicrobatchQueue,
} from "../../__tests__/testing.ts";
import type { AutomationGraphActivity } from "../../features/graph-alert/services/automation-graph-activity.service.ts";
import type { AutomationMatchRecordMetricsSink } from "../../features/runaway/services/automation-match-record-metrics.service.ts";
import {
  AutomationSettlementMatchConfirmationService,
  type AutomationSettlementTraceFilters,
} from "../../features/settlement/services/automation-settlement-match-confirmation.service.ts";
import type { AutomationTriggerMatchRecorder } from "../../features/settlement/services/automation-trigger-match-dispatcher.service.ts";
import type { AutomationTraceTriggerCatalogueRepository } from "../../repositories/automation-trace-trigger-catalogue.repository.ts";
import { INITIAL_SETTLEMENT_STATE } from "../../rules/trigger-settlement-state.rules.ts";
import { addPending } from "../../rules/trigger-settlement.rules.ts";
import {
  AutomationEvaluationSubscriberService,
  type AutomationEvaluationTraceSummary,
} from "../../services/automation-evaluation-subscriber.service.ts";
import type { AutomationEvaluationTriggerFilter } from "../../services/automation-evaluation-trigger-filter.service.ts";
import { type AutomationsPipelineDeps, createAutomationsPipeline } from "../automation.pipeline.ts";

const NOW = 1_800_000_000_000;
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const PROJECT = "project-1";
const TRACE = "trace-1";

type QueuePayload = Record<string, unknown>;

/** The shared queue on a clock the test moves: a job runs at its score plus its delay. */
class ClockedQueue {
  #definition: EventSourcedQueueDefinition<QueuePayload> | undefined;
  readonly #staged: { payload: QueuePayload; dueAt: number }[] = [];

  serve(definition: EventSourcedQueueDefinition<QueuePayload>) {
    this.#definition = definition;
    return {
      send: async (payload: QueuePayload, options?: { delay?: number }) => {
        this.#staged.push({
          payload,
          dueAt: (this.#definition?.score?.(payload) ?? Date.now()) + (options?.delay ?? 0),
        });
      },
      sendBatch: async (payloads: QueuePayload[], options?: { delay?: number }) => {
        for (const payload of payloads) {
          this.#staged.push({
            payload,
            dueAt: (this.#definition?.score?.(payload) ?? Date.now()) + (options?.delay ?? 0),
          });
        }
      },
      close: async () => {},
      waitUntilReady: async () => {},
    };
  }

  /** Runs every staged job at its own time, earliest first, moving the clock forward to it. */
  async runAll(): Promise<void> {
    while (this.#staged.length > 0) {
      this.#staged.sort((left, right) => left.dueAt - right.dueAt);
      const job = this.#staged.shift()!;
      vi.setSystemTime(Math.max(Date.now(), job.dueAt));
      await this.#definition?.process(job.payload, { attempt: 1 });
    }
  }
}

const summaryWithOrigin = (origin: string | undefined) =>
  settlementSummary(TRACE, {
    occurredAt: NOW - 5 * MINUTE,
    createdAt: NOW - 5 * MINUTE,
    LastEventOccurredAt: NOW - 5 * MINUTE,
    attributes: origin ? { "langwatch.origin": origin } : {},
  });

const onApplicationTraces = settlementTrigger("SEND_EMAIL", {
  filters: { "traces.origin": ["application"] },
  traceDebounceMs: 30 * SECOND,
});

/** Alerts sent for a trace whose origin is written now and stored `foldLagMs` later. */
async function alertsSentWhenOriginIsStoredAfter(foldLagMs: number): Promise<string[]> {
  const findSummary = async () =>
    summaryWithOrigin(Date.now() >= NOW + foldLagMs ? "application" : undefined);
  const matches: (TriggerMatchRecordedEventData & { occurredAt: number })[] = [];
  const reactions = AutomationEvaluationSubscriberService.create({
    monitorGate: monitorGateOver([]),
    labels: labelRemovalOver(),
    triggers: createApiFixture<AutomationTraceTriggerCatalogueRepository>({
      findActiveTraceTriggersForProject: async () => [onApplicationTraces],
    }),
    graphActivity: createApiFixture<AutomationGraphActivity>(),
    traces: createApiFixture<AutomationEvaluationTraceSummary>({ findSummary }),
    evaluationFilters: createApiFixture<AutomationEvaluationTriggerFilter>({
      readsEvaluations: () => false,
    }),
    triggerMatches: createApiFixture<AutomationTriggerMatchRecorder>({
      send: async (match) => void matches.push(match),
    }),
    matchRecordMetrics: createApiFixture<AutomationMatchRecordMetricsSink>({
      countRecorded: () => undefined,
    }),
    queryFlag: fixedQueryFlag(false),
    microbatchQueue: recordingMicrobatchQueue(),
    runs: createApiFixture<EvaluationApi>(),
  });

  const queue = new ClockedQueue();
  const runtime = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    processStore: InMemoryProcessStore.createForTesting(),
    queueFactory: (definition) => queue.serve(definition),
  });
  const traces = runtime.register(
    definePipeline({ name: "trace_processing", aggregate: defineAggregate({ type: "trace" }) })
      .withEvents([originResolvedEventSchema])
      .build(),
  );
  runtime.register(
    createAutomationsPipeline({
      auditLog: createApiFixture<AuditLogApi>(),
      settlement: createApiFixture<AutomationsPipelineDeps["settlement"]>(),
      scheduledIntents: createApiFixture<AutomationsPipelineDeps["scheduledIntents"]>(),
      retention: createApiFixture<AutomationsPipelineDeps["retention"]>(),
      triggerSentRetention: createApiFixture<AutomationsPipelineDeps["triggerSentRetention"]>(),
      reports: createApiFixture<AutomationsPipelineDeps["reports"]>(),
      reportRuns: createApiFixture<AutomationsPipelineDeps["reportRuns"]>(),
      peerReactions: {
        ...inertPeerReactions,
        handleTraceActivity: (input) => reactions.handleTraceActivity(input),
      },
      followUps: inertFollowUps,
      batchAlerts: inertBatchAlerts,
    }),
  );

  // The deferred fallback names the origin five minutes on, dated at the trace's start (ADR-087).
  const tenantId = createTenantId(PROJECT);
  await traces.service.storeEvents(
    [
      EventUtils.createEvent<OriginResolvedEvent>({
        aggregateType: "trace",
        aggregateId: TRACE,
        tenantId,
        type: ORIGIN_RESOLVED_EVENT_TYPE,
        version: ORIGIN_RESOLVED_EVENT_VERSION_LATEST,
        data: { origin: "application", reason: "deferred_fallback" },
        occurredAt: NOW - 5 * MINUTE,
        idempotencyKey: `resolve-origin:${PROJECT}:${TRACE}`,
      }),
    ],
    { tenantId },
  );
  await queue.runAll();
  await runtime.close();

  const confirmation = AutomationSettlementMatchConfirmationService.create({
    evaluations: createApiFixture(),
    traces: createApiFixture(),
    evaluationFilters: createApiFixture(),
    spans: createApiFixture(),
    queryFlag: fixedQueryFlag(false),
    traceFilters: createApiFixture<AutomationSettlementTraceFilters>({
      matchesTraceFilters: ({ foldState }) =>
        foldState.attributes?.["langwatch.origin"] === "application",
    }),
  });
  const sent: string[] = [];
  for (const match of matches) {
    // The match is checked against the stored trace once its settle window ends.
    const { nextBoundary } = addPending(INITIAL_SETTLEMENT_STATE, match, match.occurredAt);
    vi.setSystemTime(Math.max(Date.now(), nextBoundary ?? 0));
    const isConfirmed = await confirmation.confirms({
      trigger: onApplicationTraces,
      projectId: PROJECT,
      traceId: match.traceId,
      foldState: await findSummary(),
    });
    if (isConfirmed) sent.push(`${match.triggerId}:${match.traceId}`);
  }
  return sent;
}

describe("a trigger with a condition on origin", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  describe("given a trace whose origin is named five minutes after it started", () => {
    describe("when the summary stores the origin a few seconds after it is written", () => {
      /** @scenario "A late application mark is matched once the summary has had its settle window" */
      it("alerts on the trace", async () => {
        expect(await alertsSentWhenOriginIsStoredAfter(5 * SECOND)).toEqual(["trigger-1:trace-1"]);
      });
    });

    describe("when the summary has stored the origin at once", () => {
      /** @scenario "A late application mark is matched once the summary has had its settle window" */
      it("alerts on the trace", async () => {
        expect(await alertsSentWhenOriginIsStoredAfter(0)).toEqual(["trigger-1:trace-1"]);
      });
    });
  });
});
