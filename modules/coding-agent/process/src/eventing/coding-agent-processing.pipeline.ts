import {
  admitsCodingAgentSpan,
  type CodingAgentProjectionPersistence,
  CODING_AGENT_CONTRIBUTION_COALESCE_MAX_BATCH,
  type CodingAgentProcessingEvent,
  spanFactsContributedEventSchema,
  logFactsContributedEventSchema,
  metricFactsContributedEventSchema,
  parseSpanFactsLiftedPayload,
  SPAN_FACTS_LIFTED_PAYLOAD_TYPE,
} from "@langwatch/coding-agent-contract";
import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type Projection,
  type RegisteredCommand,
  type RetentionPolicyResolver,
  type StaticPipelineDefinition,
  type LaneAlias,
} from "@langwatch/eventing";
import {
  GITHUB_INSTALLATION_CONNECTED_EVENT_TYPE,
  githubInstallationConnectedEventDataSchema,
} from "@langwatch/github-contract";
import {
  CANONICAL_LOG_RECORD_RECEIVED_EVENT_TYPE,
  canonicalLogRecordSchema,
} from "@langwatch/log-contract";
import {
  canonicalMetricDataPointSchema,
  METRIC_DATA_POINT_RECEIVED_EVENT_TYPE,
} from "@langwatch/metric-contract";
import {
  admitEventsOfKeptTraces,
  type ErasedTraceLookup,
  SPAN_RECEIVED_EVENT_TYPE,
  spanReceivedEventDataSchema,
  type SpanReceivedEventData,
  type TraceApi,
} from "@langwatch/trace-contract";
import { z } from "zod";

import type { CodingAgentModule } from "../app/coding-agent.app.ts";
import type { CodingAgentPullRequestMappingBackfill } from "../features/pull-requests/services/coding-agent-pull-request-mapping-backfill.service.ts";
import type { CodingAgentSessionFoldCacheRepository } from "../repositories/coding-agent-session-fold-cache.repository.ts";
import type { CodingAgentRepositories } from "../repositories/coding-agent.repositories.ts";
import type { CodingAgentSessionContextMemoRepository } from "../repositories/session-context-memo.repository.ts";
import type { RepositoryKeyOf } from "../rules/coding-agent-repository-key.rules.ts";
import type { CodingAgentClock } from "../services/coding-agent-clock.service.ts";
import type { CodingAgentCostMetrics } from "../services/coding-agent-cost-metrics.service.ts";
import {
  EventingCodingAgentSessionEventsAppendService,
  EventingCodingAgentTraceSessionAppendService,
  EventingSessionMetricSeriesAppendService,
} from "../services/coding-agent-projection-append.service.ts";
import type { CodingAgentReceivedFactsService } from "../services/coding-agent-received-facts.service.ts";
import type { CodingAgentSessionFactsService } from "../services/coding-agent-session-facts.service.ts";
import type { CodingAgentProjectActivity } from "../services/coding-agent-session-seen.service.ts";
import { CodingAgentSessionSeenService } from "../services/coding-agent-session-seen.service.ts";
import { EventingCodingAgentSessionStoreService } from "../services/coding-agent-session-store.service.ts";
import { EventingContributeLogFactsService } from "../services/contribute-log-facts.service.ts";
import { EventingContributeMetricFactsService } from "../services/contribute-metric-facts.service.ts";
import { EventingContributeSpanFactsService } from "../services/contribute-span-facts.service.ts";
import type { CodingAgentCostEstimator } from "../services/model-catalog-cost-estimator.service.ts";
import { createCodingAgentCostDriftSubscriber } from "./coding-agent-cost-drift.subscriber.ts";
import { CodingAgentSessionEventsMapProjection } from "./coding-agent-session-events.projection.ts";
import {
  CodingAgentSessionFoldProjection,
  type CodingAgentSessionState,
} from "./coding-agent-session.projection.ts";
import { CodingAgentTraceSessionsMapProjection } from "./coding-agent-trace-sessions.projection.ts";
import type { CodingAgentPullRequestMapping } from "./pull-request-mapping.subscriber.ts";
import { createPullRequestMappingSubscriber } from "./pull-request-mapping.subscriber.ts";
import { SessionMetricSeriesMapProjection } from "./session-metric-series.projection.ts";

const metricPointIdOf = canonicalMetricDataPointSchema.pick({ pointId: true });
const connectedAtOf = githubInstallationConnectedEventDataSchema.pick({ occurredAt: true });
const spanIdOf = z.object({ span: spanReceivedEventDataSchema.shape.span.pick({ spanId: true }) });

/** Only spans a coding agent claims by name and scope mint a job (main's dispatch filter). */
function isCodingAgentSpan(data: SpanReceivedEventData): boolean {
  return admitsCodingAgentSpan({
    name: data.span.name,
    scopeName: data.instrumentationScope?.name ?? null,
  });
}

export interface CodingAgentProcessingPipelineDeps {
  traceCanonicalisation: Pick<TraceApi, "classifyClaudeCall">;
  modelProviders: CodingAgentCostEstimator;
  costMetrics: CodingAgentCostMetrics;
  projections: CodingAgentProjectionPersistence;
  projects: CodingAgentProjectActivity;
  clock: CodingAgentClock;
  /** The platform default a tenant with no retention override is stamped with, read per write. */
  defaultRetentionDays: () => number;
  /** Each tenant's retention, stamped in place of the default (§9); absent, the default stands. */
  retention?: RetentionPolicyResolver;
  /** Raises the session-stored fact for each stored session; absent, none is raised. */
  sessionFacts?: Pick<CodingAgentSessionFactsService, "record">;
  /** Keys a stored session's repo for the fact; absent, no fact names a repo. */
  repositoryKeyOf?: RepositoryKeyOf;
  sessionContextMemo: CodingAgentSessionContextMemoRepository;
  sessionFoldCache: CodingAgentSessionFoldCacheRepository;
  /** Absent where there is no GitHub connection to ask: no mapping subscriber is mounted. */
  github?: CodingAgentPullRequestMapping;
  /** Relinks an organization's sessions when GitHub records a connect; absent, no lane mounts. */
  installationBackfill?: CodingAgentPullRequestMappingBackfill;
  /** Which traces were deleted forever: no fact of one is stored or folded (ADR-217 §9). */
  erasedTraces: ErasedTraceLookup;
  /** Lifts what log and metric received into this pipeline's contribution commands. */
  receivedFacts: Pick<
    CodingAgentReceivedFactsService,
    "contributeReceivedSpan" | "contributeReceivedLogRecord" | "contributeReceivedMetricPoint"
  >;
}

/**
 * The session-keyed coding-agent pipeline from ADR-056. Source subscribers
 * contribute bounded span/log/metric facts; projections persist the fold,
 * trace map, metric series and events. GitHub mapping is the only post-fold effect.
 */
export class EventingCodingAgentProcessingAdapter {
  private constructor(private readonly deps: CodingAgentProcessingPipelineDeps) {}

  static create(deps: CodingAgentProcessingPipelineDeps): EventingCodingAgentProcessingAdapter {
    return new EventingCodingAgentProcessingAdapter(deps);
  }

  build(): StaticPipelineDefinition<
    CodingAgentProcessingEvent,
    Record<string, Projection>,
    RegisteredCommand
  > {
    const deps = this.deps;
    const sessionSeen = CodingAgentSessionSeenService.create({
      projects: deps.projects,
      clock: deps.clock,
    });
    const sessionStore = deps.sessionFoldCache.cached<CodingAgentSessionState>(
      EventingCodingAgentSessionStoreService.create({
        persistence: deps.projections,
        defaultRetentionDays: deps.defaultRetentionDays,
        repositoryKeyOf: deps.repositoryKeyOf,
        // The facts read the project stamp, so they record before the stamp moves. A stamp from
        // helper threads alone does not block the first; the facts service tells the two apart.
        onSessionsStored: async (sessions) => {
          await deps.sessionFacts?.record(sessions);
          await sessionSeen.record(sessions.map((session) => session.tenantId));
        },
      }),
    );

    const github = deps.github;
    const contextMemo = deps.sessionContextMemo;
    const builder = definePipeline({
      name: "coding_agent_processing",
      aggregate: defineAggregate({
        type: "coding_agent_session",
      }),
    })
      .withEvents([
        spanFactsContributedEventSchema,
        logFactsContributedEventSchema,
        metricFactsContributedEventSchema,
      ])
      .withEventAdmission(admitEventsOfKeptTraces(deps.erasedTraces))
      .withClickHouseFoldProjection(
        CodingAgentSessionFoldProjection.create({
          store: sessionStore,
          traceCanonicalisation: deps.traceCanonicalisation,
          modelProviders: deps.modelProviders,
        }),
      )
      .withClickHouseMapProjection(
        CodingAgentTraceSessionsMapProjection.create({
          store: EventingCodingAgentTraceSessionAppendService.create({
            persistence: deps.projections,
            defaultRetentionDays: deps.defaultRetentionDays,
          }),
        }),
      )
      .withClickHouseMapProjection(
        SessionMetricSeriesMapProjection.create({
          store: EventingSessionMetricSeriesAppendService.create({
            persistence: deps.projections,
            defaultRetentionDays: deps.defaultRetentionDays,
          }),
        }),
      )
      .withClickHouseMapProjection(
        CodingAgentSessionEventsMapProjection.create({
          store: EventingCodingAgentSessionEventsAppendService.create({
            persistence: deps.projections,
            defaultRetentionDays: deps.defaultRetentionDays,
          }),
          modelProviders: deps.modelProviders,
        }),
      )
      .withEventSubscriber(
        "codingAgentCostDrift",
        createCodingAgentCostDriftSubscriber({
          metrics: deps.costMetrics,
          modelProviders: deps.modelProviders,
          traceCanonicalisation: deps.traceCanonicalisation,
        }),
      )
      .withPeerSubscriber("codingAgentSpanFactsDispatch", {
        eventType: SPAN_RECEIVED_EVENT_TYPE,
        data: spanReceivedEventDataSchema,
        options: {
          delay: 2_000,
          deduplication: {
            // Span ids are unique only within a trace, so the key carries the trace too.
            makeId: (event) =>
              `coding-agent-span-facts:${event.tenantId}:${String(event.aggregateId)}:${spanIdOf.parse(event.data).span.spanId}`,
            ttlMs: 60_000,
          },
          enqueue: { filter: isCodingAgentSpan },
        },
        handle: (data, context) =>
          deps.receivedFacts.contributeReceivedSpan({
            tenantId: String(context.tenantId),
            occurredAt: context.occurredAt,
            data,
          }),
      })
      .withPeerSubscriber("codingAgentLogFactsDispatch", {
        eventType: CANONICAL_LOG_RECORD_RECEIVED_EVENT_TYPE,
        data: canonicalLogRecordSchema,
        options: {
          deduplication: {
            makeId: (event) =>
              `coding-agent-log-facts:${event.tenantId}:${String(event.aggregateId)}`,
            ttlMs: 60_000,
          },
        },
        handle: (record) => deps.receivedFacts.contributeReceivedLogRecord(record),
      })
      .withPeerSubscriber("codingAgentMetricFactsDispatch", {
        eventType: METRIC_DATA_POINT_RECEIVED_EVENT_TYPE,
        data: canonicalMetricDataPointSchema,
        options: {
          deduplication: {
            makeId: (event) =>
              `coding-agent-metric-facts:${event.tenantId}:${metricPointIdOf.parse(event.data).pointId}`,
            ttlMs: 60_000,
          },
        },
        handle: (point) => deps.receivedFacts.contributeReceivedMetricPoint(point),
      })
      .withLaneAliases(MAIN_FACTS_DISPATCH_ALIASES)
      // ADR-066 pillar 2: coalesce contributions preserving order; sharding would break
      // order-dependent model-call derivations. The log lane fills the session-context
      // memo from a declaration; the span lane only reads it.
      .withCommandInstance({
        name: "contributeSpanFacts",
        handlerClass: EventingContributeSpanFactsService,
        instance: EventingContributeSpanFactsService.create({ contextMemo }),
        options: { coalesceMaxBatch: CODING_AGENT_CONTRIBUTION_COALESCE_MAX_BATCH },
      })
      .withCommandInstance({
        name: "contributeLogFacts",
        handlerClass: EventingContributeLogFactsService,
        instance: EventingContributeLogFactsService.create({ contextMemo }),
        options: { coalesceMaxBatch: CODING_AGENT_CONTRIBUTION_COALESCE_MAX_BATCH },
      })
      .withCommandInstance({
        name: "contributeMetricFacts",
        handlerClass: EventingContributeMetricFactsService,
        instance: EventingContributeMetricFactsService.create(),
        options: {
          coalesceMaxBatch: CODING_AGENT_CONTRIBUTION_COALESCE_MAX_BATCH,
        },
      });

    const mapped = github
      ? builder.withProjectionSubscriber(
          "pullRequestMapping",
          createPullRequestMappingSubscriber(github),
        )
      : builder;
    const backfill = deps.installationBackfill;
    // The backfill re-asks idempotent branch mappings, so a redelivered connect is harmless.
    const configured = backfill
      ? mapped.withPeerSubscriber("codingAgentInstallationBackfill", {
          eventType: GITHUB_INSTALLATION_CONNECTED_EVENT_TYPE,
          data: githubInstallationConnectedEventDataSchema,
          options: {
            deduplication: {
              makeId: (event) =>
                `coding-agent-installation-backfill:${event.tenantId}:${String(event.aggregateId)}:${connectedAtOf.parse(event.data).occurredAt}`,
              ttlMs: 60_000,
            },
          },
          handle: ({ organizationId }) => backfill.backfillPullRequestMappings({ organizationId }),
        })
      : mapped;

    return (deps.retention ? configured.withRetention(deps.retention) : configured).build();
  }
}

/** The definition this module registers, named so its eventing declaration can hold one. */
export type CodingAgentProcessingPipeline = ReturnType<
  EventingCodingAgentProcessingAdapter["build"]
>;

/**
 * The registration: the app builds the definition once, and the senders are
 * bound back to it once the runtime has built them. The api only sends.
 */
export const codingAgentEventing = defineEventingModule({
  pipeline: "coding_agent_processing",
  build: ({ app, eventStore }: EventingSetup<CodingAgentRepositories, CodingAgentModule>) =>
    app.eventingPipeline(eventStore === undefined ? {} : { eventStore }),
  connect: ({ app, commands }) => app.connectCommands(commands),
});

/**
 * Main's dispatch lanes on trace, log and metric, consumed here until 3.21.0 is cut (round 49 E4).
 * Main staged a coding-agent span as its lifted facts, which are this command's data, or whole.
 */
const MAIN_FACTS_DISPATCH_ALIASES: readonly LaneAlias[] = [
  {
    from: "trace_processing:subscriber:codingAgentSpanFactsDispatch",
    to: { jobType: "command", lane: "contributeSpanFacts" },
    eventTypes: [SPAN_FACTS_LIFTED_PAYLOAD_TYPE],
    data: (stored) => {
      const lifted = parseSpanFactsLiftedPayload(stored);
      return lifted ? { ...lifted.data, tenantId: lifted.tenantId } : stored;
    },
  },
  {
    from: "trace_processing:subscriber:codingAgentSpanFactsDispatch",
    to: { jobType: "subscriber", lane: "codingAgentSpanFactsDispatch" },
    eventTypes: [SPAN_RECEIVED_EVENT_TYPE],
  },
  {
    from: "log_processing:subscriber:codingAgentLogFactsDispatch",
    to: { jobType: "subscriber", lane: "codingAgentLogFactsDispatch" },
  },
  {
    from: "metric_processing:subscriber:codingAgentMetricFactsDispatch",
    to: { jobType: "subscriber", lane: "codingAgentMetricFactsDispatch" },
  },
];
