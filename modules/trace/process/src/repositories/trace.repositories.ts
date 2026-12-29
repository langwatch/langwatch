import type { TraceListRepository } from "@langwatch/trace-contract";

import type { TraceBraidReadsRepository } from "../features/braid/repositories/trace-braid-reads.repository.ts";
import type { TraceEditOverlayRepository } from "../features/edit-overlay/repositories/trace-edit-overlay.repository.ts";
import type { TraceExportSlotRepository } from "../features/export/repositories/trace-export-slot.repository.ts";
import type { TraceIngestSourceBillingRepository } from "../features/ingestion/repositories/trace-ingest-source-billing.repository.ts";
import type { TracePlanLimitRefusalsRepository } from "../features/ingestion/repositories/trace-plan-limit-refusals.repository.ts";
import type { TraceRateLimitRepository } from "../features/ingestion/repositories/trace-rate-limit.repository.ts";
import type { TraceRecordedSpanRepository } from "../features/ingestion/repositories/trace-recorded-span.repository.ts";
import type { TraceLabelRepository } from "../features/label/repositories/trace-label.repository.ts";
import type { TraceLegacyReadRepository } from "../features/legacy/repositories/trace-legacy-read.repository.ts";
import type { TraceErasureRequestRepository } from "../features/removal/repositories/trace-erasure-request.repository.ts";
import type { TraceErasureStorageRepository } from "../features/removal/repositories/trace-erasure-storage.repository.ts";
import type { TraceRemovalRepository } from "../features/removal/repositories/trace-removal.repository.ts";
import type { TraceClusteringSampleRepository } from "../features/topic/repositories/trace-clustering-sample.repository.ts";
import type { TraceTopicNamesReadRepository } from "../features/topic/repositories/trace-topic-names.repository.ts";
import type { TraceClickHouse } from "./clickhouse/clickhouse.trace-member-client.repository.ts";
import type { LogRecordStorageRepository } from "./log-record-storage.repository.ts";
import type { SessionGroupsRepository } from "./session-groups.repository.ts";
import type { SpanAnalyticsFloorRepository } from "./span-analytics-floor.repository.ts";
import type { SpanAnalyticsRepository } from "./span-analytics.repository.ts";
import type { SpanStorageRepository } from "./span-storage.repository.ts";
import type { TraceAgentTrafficRepository } from "./trace-agent-traffic.repository.ts";
import type { TraceAnalyticsFoldCacheRepository } from "./trace-analytics-fold-cache.repository.ts";
import type { TraceAnalyticsProjectionRepository } from "./trace-analytics-projection.repository.ts";
import type { TraceAnalyticsRollupRepository } from "./trace-analytics-rollup.repository.ts";
import type { TraceAnnotationScoresReadRepository } from "./trace-annotation-scores.repository.ts";
import type { TraceAnnotationsReadRepository } from "./trace-annotations.repository.ts";
import type { TraceAttributeSpendRepository } from "./trace-attribute-spend.repository.ts";
import type { TraceAttributedRollupRepository } from "./trace-attributed-rollup.repository.ts";
import type { TraceCandidateRepository } from "./trace-candidate.repository.ts";
import type { TraceDerivationSpanReaderRepository } from "./trace-derivation-span-reader.repository.ts";
import type { TraceEvaluationAnalyticsRepository } from "./trace-evaluation-analytics.repository.ts";
import type { TraceEvaluationRunsReadRepository } from "./trace-evaluation-runs.repository.ts";
import type { TraceExistenceRepository } from "./trace-existence.repository.ts";
import type { TraceImportClaimRepository } from "./trace-import-claim.repository.ts";
import type { TraceIndexMaterialisationRepository } from "./trace-index-materialisation.repository.ts";
import type { TraceInstantEvalRunsReadRepository } from "./trace-instant-eval-runs.repository.ts";
import type { TraceModelSpendRepository } from "./trace-model-spend.repository.ts";
import type { TracePayloadReaderRepository } from "./trace-payload-reader.repository.ts";
import type { TraceProjectedReadRepository } from "./trace-projected-read.repository.ts";
import type { TraceSpanDedupRepository } from "./trace-span-dedup.repository.ts";
import type { TraceSpoolObjectsRepository } from "./trace-spool-objects.repository.ts";
import type { TraceStoredContentRepository } from "./trace-stored-content.repository.ts";
import type { TraceSummaryFoldCacheRepository } from "./trace-summary-fold-cache.repository.ts";
import type { TraceSummaryProjectionRepository } from "./trace-summary-projection.repository.ts";
import type { TraceSummaryRepository } from "./trace-summary.repository.ts";
import type { TraceUsageCountRepository } from "./trace-usage-count.repository.ts";

/**
 * The rows the trace module owns, chosen once at boot. One tier spans two
 * coexisting stores: Postgres holds the reviewer correction, ClickHouse the
 * three fold projections — a second required input, not an alternative.
 */
export interface TraceRepositories {
  readonly editOverlay: TraceEditOverlayRepository;
  /** Archive, restore and erasure markers (`trace_removals`) and removal's reads (ADR-217). */
  readonly removals: TraceRemovalRepository;
  /** Labels the platform writes on a trace (`trace_labels`), beside the SDK's. */
  readonly labels: TraceLabelRepository;
  /** Erases a trace's own rows and events on a GDPR request. */
  readonly erasureStorage: TraceErasureStorageRepository;
  /** The erasure requests' folded rows (`TraceErasureRequest`). */
  readonly erasureRequests: TraceErasureRequestRepository;
  /** Governance's coding-assistant billing fact as trace folded it; read at OTLP ingest. */
  readonly ingestSourceBilling: TraceIngestSourceBillingRepository;
  /** The ingestion doors' plan-limit refusals per project and day, for staff investigations. */
  readonly planLimitRefusals: TracePlanLimitRefusalsRepository;
  /** Which spans the event log holds, so an import that is repeated adds nothing. */
  readonly recordedSpans: TraceRecordedSpanRepository;
  readonly summaryProjection: TraceSummaryProjectionRepository;
  readonly analyticsProjection: TraceAnalyticsProjectionRepository;
  readonly analyticsRollup: TraceAnalyticsRollupRepository;
  /** Each evaluation's outcome beside its trace's columns (goose 00129), the fold's to write. */
  readonly evaluationAnalytics: TraceEvaluationAnalyticsRepository;
  /** The span facts the stock widgets read (goose 00128), appended per span. */
  readonly spanAnalytics: SpanAnalyticsRepository;
  /** The span_analytics replay step's ledger row: where the span widgets' history starts. */
  readonly spanAnalyticsFloor: SpanAnalyticsFloorRepository;
  /** The managed prompt version replay's ledger row: where LastUsedPromptVersionId is known. */
  readonly managedPromptVersionLedger: SpanAnalyticsFloorRepository;
  /** The two folds' warm state; without it a fold reads back a lossy row mid-trace. */
  readonly summaryFoldCache: TraceSummaryFoldCacheRepository;
  readonly analyticsFoldCache: TraceAnalyticsFoldCacheRepository;
  readonly spanStorage: SpanStorageRepository;
  /** The span tree's summary rows, read under the route's proof (ADR-177). */
  readonly spanTree: TraceProjectedReadRepository;
  readonly existence: TraceExistenceRepository;
  readonly candidates: TraceCandidateRepository;
  /** The braid dialog's, Braids page's and header's reads (ADR-201 §7). */
  readonly braidReads: TraceBraidReadsRepository;
  readonly derivationSpans: TraceDerivationSpanReaderRepository;
  readonly summary: TraceSummaryRepository;
  readonly logRecords: LogRecordStorageRepository;
  /** Topic's names read through topic's shared table; the list labels topic facets from it. */
  readonly topicNames: TraceTopicNamesReadRepository;
  /** Instant-eval's runs, read through its shared table to date an Explorer eval chip. */
  readonly instantEvalRuns: TraceInstantEvalRunsReadRepository;
  /** Evaluation's shared `evaluation_runs`, which trace's evaluation joins read (R40). */
  readonly evaluationRuns: TraceEvaluationRunsReadRepository;
  /** Annotation's rows and score names, read through its shared tables for the legacy read. */
  readonly annotations: TraceAnnotationsReadRepository;
  readonly annotationScores: TraceAnnotationScoresReadRepository;
  /** The legacy trace read's store; the composition root lays its policies over it. */
  readonly legacyRead: TraceLegacyReadRepository;
  readonly list: TraceListRepository;
  readonly sessionGroups: SessionGroupsRepository;
  /** Claim-check reads for fields the fold offloaded out of the summary. */
  readonly eventPayloads: TracePayloadReaderRepository;
  readonly clusteringSample: TraceClusteringSampleRepository;
  readonly usageCount: TraceUsageCountRepository;
  /** Counts of stored spans by the attribute names they hold, for staff investigations. */
  readonly storedContent: TraceStoredContentRepository;
  readonly agentTraffic: TraceAgentTrafficRepository;
  /** Goose 00103's `idx_updated_at` materialisation, which a background step waits on. */
  readonly indexMaterialisation: TraceIndexMaterialisationRepository;
  readonly modelSpend: TraceModelSpendRepository;
  readonly attributeSpend: TraceAttributeSpendRepository;
  /** Other modules' rollups over attributed traces (Q207: they read through TraceApi). */
  readonly attributedRollup: TraceAttributedRollupRepository;
  /** The ingestion doors' duplicate claim, so an SDK's retry is not a second span. */
  readonly spanDedup: TraceSpanDedupRepository;
  /** The import door's duplicate claim, one key a trace. */
  readonly importClaims: TraceImportClaimRepository;
  /** The transient spool an over-threshold command rides in, door to worker (ADR-022). */
  readonly spoolObjects: TraceSpoolObjectsRepository;
  /** The export door's in-flight slots. */
  readonly exportSlots: TraceExportSlotRepository;
  /** The export door's and the anonymous share read's rate windows. */
  readonly rateLimits: TraceRateLimitRepository;
  /** A raw tenant client, for the reads not yet behind a named repository. */
  readonly clickhouseClients: TraceClickHouse;
}
