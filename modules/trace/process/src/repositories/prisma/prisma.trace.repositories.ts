import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";

import { ClickHouseTraceBraidReadsRepository } from "../../features/braid/repositories/clickhouse/clickhouse.trace-braid-reads.repository.ts";
import { TraceLegacyReadClickHouseRepository } from "../../features/legacy/repositories/clickhouse/trace-legacy-read.repository.ts";
import { MANAGED_PROMPT_VERSION_REPLAY_STEP_ID } from "../../rules/managed-prompt-version-replay.rules.ts";
import { SPAN_ANALYTICS_REPLAY_STEP_ID } from "../../rules/trace-widget-columns.rules.ts";
import { ClickHouseTraceAttributeSpendRepository } from "../clickhouse/clickhouse.trace-attribute-spend.repository.ts";
import { ClickHouseTraceAttributedRollupRepository } from "../clickhouse/clickhouse.trace-attributed-rollup.repository.ts";
import { ClickHouseTraceCandidateRepository } from "../clickhouse/clickhouse.trace-candidate.repository.ts";
import { ClickHouseTraceClusteringSampleRepository } from "../clickhouse/clickhouse.trace-clustering-sample.repository.ts";
import { ClickHouseTraceErasureStorageRepository } from "../clickhouse/clickhouse.trace-erasure-storage.repository.ts";
import { ClickHouseTraceIndexMaterialisationRepository } from "../clickhouse/clickhouse.trace-index-materialisation.repository.ts";
import { ClickHouseTraceLabelRepository } from "../clickhouse/clickhouse.trace-label.repository.ts";
import { MemberTraceClickHouseClientRepository } from "../clickhouse/clickhouse.trace-member-client.repository.ts";
import { ClickHouseTraceModelSpendRepository } from "../clickhouse/clickhouse.trace-model-spend.repository.ts";
import { ClickHouseTraceRecordedSpanRepository } from "../clickhouse/clickhouse.trace-recorded-span.repository.ts";
import { ClickHouseTraceRemovalRepository } from "../clickhouse/clickhouse.trace-removal.repository.ts";
import { ClickHouseTraceStoredContentRepository } from "../clickhouse/clickhouse.trace-stored-content.repository.ts";
import { LogRecordStorageClickHouseRepository } from "../clickhouse/log-record-storage.repository.ts";
import { SessionGroupsClickHouseRepository } from "../clickhouse/session-groups.repository.ts";
import { SpanAnalyticsClickHouseRepository } from "../clickhouse/span-analytics.repository.ts";
import { SpanStorageClickHouseRepository } from "../clickhouse/span-storage.repository.ts";
import { TraceAgentTrafficClickHouseRepository } from "../clickhouse/trace-agent-traffic.repository.ts";
import { TraceAnalyticsRollupClickHouseRepository } from "../clickhouse/trace-analytics-rollup.repository.ts";
import { TraceDerivationSpanClickHouseRepository } from "../clickhouse/trace-derivation-span.repository.ts";
import { TraceEvaluationAnalyticsClickHouseRepository } from "../clickhouse/trace-evaluation-analytics.repository.ts";
import { ClickHouseTraceEvaluationRunsRepository } from "../clickhouse/trace-evaluation-runs.repository.ts";
import { ClickHouseTraceExistenceRepository } from "../clickhouse/trace-existence.repository.ts";
import { ClickHouseTraceInstantEvalRunsRepository } from "../clickhouse/trace-instant-eval-runs.repository.ts";
import { TraceListClickHouseRepository } from "../clickhouse/trace-list.repository.ts";
import { TraceAnalyticsClickHouseRepository } from "../clickhouse/trace-metrics-analytics.repository.ts";
import { ClickHouseTraceSpanRepository } from "../clickhouse/trace-span.repository.ts";
import {
  TraceSummaryClickHouseRepository,
  TraceSummaryProjectionClickHouseRepository,
} from "../clickhouse/trace-summary.repository.ts";
import { TraceUsageCountClickHouseRepository } from "../clickhouse/trace-usage-count.repository.ts";
import type { TraceRepositories } from "../trace.repositories.ts";
import { PrismaSpanAnalyticsFloorRepository } from "./prisma.span-analytics-floor.repository.ts";
import { PrismaTraceAnnotationScoresRepository } from "./prisma.trace-annotation-scores.repository.ts";
import { PrismaTraceAnnotationsRepository } from "./prisma.trace-annotations.repository.ts";
import { PrismaTraceEditOverlayRepository } from "./prisma.trace-edit-overlay.repository.ts";
import { PrismaTraceErasureRequestRepository } from "./prisma.trace-erasure-request.repository.ts";
import { PrismaTraceIngestSourceBillingRepository } from "./prisma.trace-ingest-source-billing.repository.ts";
import { PrismaTracePlanLimitRefusalsRepository } from "./prisma.trace-plan-limit-refusals.repository.ts";
import { PrismaTraceTopicNamesRepository } from "./prisma.trace-topic-names.repository.ts";

/**
 * Live tier for Postgres repositories. Writes carry their retention; the
 * platform default is data-retention's, asked through its peer by the stores.
 */
export class PostgresTraceRepositories {
  static readonly requires = ["prisma", "clickhouse"] as const;

  static create(
    members: Readonly<{
      prisma: PrismaClient;
      clickhouse: ClickHouseQueryClient;
      evaluationAnalyticsQuorumReads: boolean;
    }>,
  ): Omit<
    TraceRepositories,
    | "summaryFoldCache"
    | "analyticsFoldCache"
    | "spanDedup"
    | "importClaims"
    | "exportSlots"
    | "rateLimits"
    | "clickhouseClients"
    | "eventPayloads"
    | "spoolObjects"
  > {
    const traceClickHouse = MemberTraceClickHouseClientRepository.resolverFor(members.clickhouse);
    const clickhouse = MemberTraceClickHouseClientRepository.authorizedFor(members.clickhouse);
    const storage = { resolveClient: traceClickHouse, clickhouse };
    const annotations = PrismaTraceAnnotationsRepository.create(members.prisma);
    const annotationScores = PrismaTraceAnnotationScoresRepository.create(members.prisma);

    return {
      editOverlay: PrismaTraceEditOverlayRepository.create(members.prisma),
      removals: ClickHouseTraceRemovalRepository.create(members.clickhouse),
      labels: ClickHouseTraceLabelRepository.create(members.clickhouse),
      erasureStorage: ClickHouseTraceErasureStorageRepository.create(members.clickhouse),
      erasureRequests: PrismaTraceErasureRequestRepository.create(members.prisma),
      ingestSourceBilling: PrismaTraceIngestSourceBillingRepository.create({
        prisma: members.prisma,
      }),
      planLimitRefusals: PrismaTracePlanLimitRefusalsRepository.create({ prisma: members.prisma }),
      recordedSpans: ClickHouseTraceRecordedSpanRepository.create(members.clickhouse),
      summaryProjection: TraceSummaryProjectionClickHouseRepository.create(storage),
      analyticsProjection: TraceAnalyticsClickHouseRepository.create(storage),
      analyticsRollup: TraceAnalyticsRollupClickHouseRepository.create({
        resolveClient: traceClickHouse,
      }),
      evaluationAnalytics: TraceEvaluationAnalyticsClickHouseRepository.create({
        ...storage,
        readYourWrites: members.evaluationAnalyticsQuorumReads,
      }),
      spanAnalytics: SpanAnalyticsClickHouseRepository.create({ resolveClient: traceClickHouse }),
      spanAnalyticsFloor: PrismaSpanAnalyticsFloorRepository.create({
        prisma: members.prisma,
        stepId: SPAN_ANALYTICS_REPLAY_STEP_ID,
      }),
      managedPromptVersionLedger: PrismaSpanAnalyticsFloorRepository.create({
        prisma: members.prisma,
        stepId: MANAGED_PROMPT_VERSION_REPLAY_STEP_ID,
      }),
      spanStorage: SpanStorageClickHouseRepository.create(storage),
      spanTree: ClickHouseTraceSpanRepository.create(storage),
      braidReads: ClickHouseTraceBraidReadsRepository.create({ clickhouse }),
      existence: ClickHouseTraceExistenceRepository.create({
        resolveClient: traceClickHouse,
        clickhouse: members.clickhouse,
      }),
      candidates: ClickHouseTraceCandidateRepository.create({ resolveClient: traceClickHouse }),
      derivationSpans: TraceDerivationSpanClickHouseRepository.create({
        resolveClient: traceClickHouse,
      }),
      summary: TraceSummaryClickHouseRepository.create(storage),
      logRecords: LogRecordStorageClickHouseRepository.create(traceClickHouse),
      topicNames: PrismaTraceTopicNamesRepository.create(members.prisma),
      instantEvalRuns: ClickHouseTraceInstantEvalRunsRepository.create({
        resolveClient: traceClickHouse,
      }),
      evaluationRuns: ClickHouseTraceEvaluationRunsRepository.create(storage),
      annotations,
      annotationScores,
      legacyRead: TraceLegacyReadClickHouseRepository.create({
        resolveClickHouseClient: traceClickHouse,
        clickhouse,
        annotations: { rows: annotations, scores: annotationScores },
      }),
      list: TraceListClickHouseRepository.create({ clickhouse }),
      sessionGroups: SessionGroupsClickHouseRepository.create({ clickhouse }),
      clusteringSample: ClickHouseTraceClusteringSampleRepository.create({
        resolveClient: traceClickHouse,
      }),
      usageCount: TraceUsageCountClickHouseRepository.create(members.clickhouse),
      storedContent: ClickHouseTraceStoredContentRepository.create(members.clickhouse),
      agentTraffic: TraceAgentTrafficClickHouseRepository.create(members.clickhouse),
      indexMaterialisation: ClickHouseTraceIndexMaterialisationRepository.create(
        members.clickhouse,
      ),
      modelSpend: ClickHouseTraceModelSpendRepository.create(members.clickhouse),
      attributeSpend: ClickHouseTraceAttributeSpendRepository.create(members.clickhouse),
      attributedRollup: ClickHouseTraceAttributedRollupRepository.create(members.clickhouse),
    };
  }
}
