import type { FoldProjectionStore } from "@langwatch/eventing";
import { memoryObjectStorage } from "@langwatch/process-stores";
import { TraceCapabilityUnavailableError, type TraceSummaryData } from "@langwatch/trace-contract";

import { MemoryNullTraceBraidReadsRepository } from "../../features/braid/repositories/memory/memory.null-trace-braid-reads.repository.ts";
import {
  TraceClickHouse,
  type TraceClickHouseClient,
} from "../clickhouse/clickhouse.trace-member-client.repository.ts";
import { NullLogRecordStorageRepository } from "../log-record-storage.repository.ts";
import { ObjectStorageTraceSpoolObjectsRepository } from "../object-storage/object-storage.trace-spool-objects.repository.ts";
import { NullSessionGroupsRepository } from "../session-groups.repository.ts";
import type { TraceAnalyticsFoldCacheRepository } from "../trace-analytics-fold-cache.repository.ts";
import { TracePayloadReaderRepository } from "../trace-payload-reader.repository.ts";
import { TraceProjectedReadRepository } from "../trace-projected-read.repository.ts";
import type { TraceSummaryFoldCacheRepository } from "../trace-summary-fold-cache.repository.ts";
import type { TraceRepositories } from "../trace.repositories.ts";
import { MemoryNullTraceAttributedRollupRepository } from "./memory.null-trace-attributed-rollup.repository.ts";
import { MemoryNullTraceClusteringSampleRepository } from "./memory.null-trace-clustering-sample.repository.ts";
import { MemoryNullTraceLegacyReadRepository } from "./memory.null-trace-legacy-read.repository.ts";
import { MemoryNullTraceListRepository } from "./memory.null-trace-list.repository.ts";
import { MemorySpanAnalyticsFloorRepository } from "./memory.span-analytics-floor.repository.ts";
import { MemorySpanAnalyticsRepository } from "./memory.span-analytics.repository.ts";
import { MemorySpanStorageRepository } from "./memory.span-storage.repository.ts";
import { MemoryTraceAgentTrafficRepository } from "./memory.trace-agent-traffic.repository.ts";
import { MemoryTraceAnalyticsRepository } from "./memory.trace-analytics-projection.repository.ts";
import { MemoryTraceAnalyticsRollupRepository } from "./memory.trace-analytics-rollup.repository.ts";
import { MemoryTraceAnnotationScoresRepository } from "./memory.trace-annotation-scores.repository.ts";
import { MemoryTraceAnnotationsRepository } from "./memory.trace-annotations.repository.ts";
import { MemoryTraceAttributeSpendRepository } from "./memory.trace-attribute-spend.repository.ts";
import { MemoryTraceCandidateRepository } from "./memory.trace-candidate.repository.ts";
import { MemoryTraceDerivationSpanRepository } from "./memory.trace-derivation-span.repository.ts";
import { MemoryTraceEditOverlayRepository } from "./memory.trace-edit-overlay.repository.ts";
import { MemoryTraceErasureRequestRepository } from "./memory.trace-erasure-request.repository.ts";
import { MemoryTraceErasureStorageRepository } from "./memory.trace-erasure-storage.repository.ts";
import { MemoryTraceEvaluationAnalyticsRepository } from "./memory.trace-evaluation-analytics.repository.ts";
import { MemoryTraceEvaluationRunsRepository } from "./memory.trace-evaluation-runs.repository.ts";
import { MemoryTraceExistenceRepository } from "./memory.trace-existence.repository.ts";
import { MemoryTraceExportSlotRepository } from "./memory.trace-export-slot.repository.ts";
import { MemoryTraceImportClaimRepository } from "./memory.trace-import-claim.repository.ts";
import { MemoryTraceIndexMaterialisationRepository } from "./memory.trace-index-materialisation.repository.ts";
import { MemoryTraceIngestSourceBillingRepository } from "./memory.trace-ingest-source-billing.repository.ts";
import { MemoryTraceInstantEvalRunsRepository } from "./memory.trace-instant-eval-runs.repository.ts";
import { MemoryTraceLabelRepository } from "./memory.trace-label.repository.ts";
import { MemoryTraceModelSpendRepository } from "./memory.trace-model-spend.repository.ts";
import { MemoryTracePlanLimitRefusalsRepository } from "./memory.trace-plan-limit-refusals.repository.ts";
import { MemoryTraceRateLimitRepository } from "./memory.trace-rate-limit.repository.ts";
import { MemoryTraceRecordedSpanRepository } from "./memory.trace-recorded-span.repository.ts";
import { MemoryTraceRemovalRepository } from "./memory.trace-removal.repository.ts";
import { MemoryTraceSpanDedupRepository } from "./memory.trace-span-dedup.repository.ts";
import { MemoryTraceSpanStore } from "./memory.trace-span.store.ts";
import { MemoryTraceStoredContentRepository } from "./memory.trace-stored-content.repository.ts";
import { MemoryTraceSummaryProjectionRepository } from "./memory.trace-summary-projection.repository.ts";
import { MemoryTraceSummaryRepository } from "./memory.trace-summary.repository.ts";
import { MemoryTraceTopicNamesRepository } from "./memory.trace-topic-names.repository.ts";
import { MemoryTraceUsageCountRepository } from "./memory.trace-usage-count.repository.ts";

/** No cache tier in memory: the durable store is already as fast as a cache. */
class MemoryTraceAnalyticsFoldCacheRepository implements TraceAnalyticsFoldCacheRepository {
  private constructor() {}

  static create(): MemoryTraceAnalyticsFoldCacheRepository {
    return new MemoryTraceAnalyticsFoldCacheRepository();
  }

  cached<State>(store: FoldProjectionStore<State>): FoldProjectionStore<State> {
    return store;
  }
}

/** The memory tier opens no ClickHouse: a raw tenant client is refused by name, never faked. */
/** The span tree reads ClickHouse alone, so this tier refuses it as the raw client does. */
class MemoryTraceProjectedReadRepository extends TraceProjectedReadRepository {
  static create(): MemoryTraceProjectedReadRepository {
    return new MemoryTraceProjectedReadRepository();
  }

  private refuse(): Promise<never> {
    return Promise.reject(new TraceCapabilityUnavailableError("memory", "a ClickHouse client"));
  }

  findEvaluationSpans(): Promise<never> {
    return this.refuse();
  }

  findEvaluationMatchSpans(): Promise<never> {
    return this.refuse();
  }

  findEvaluationEvents(): Promise<never> {
    return this.refuse();
  }

  findIngestLag(): Promise<never> {
    return this.refuse();
  }

  listSummaryPage(): Promise<never> {
    return this.refuse();
  }

  findSummarySince(): Promise<never> {
    return this.refuse();
  }
}

class MemoryTraceClickHouseClientsRepository extends TraceClickHouse {
  static create(): MemoryTraceClickHouseClientsRepository {
    return new MemoryTraceClickHouseClientsRepository();
  }

  private constructor() {
    super();
  }

  resolve(): Promise<TraceClickHouseClient> {
    return Promise.reject(new TraceCapabilityUnavailableError("memory", "a ClickHouse client"));
  }
}

/**
 * Memory-backed payloads return null for offloaded fields: event_log is unavailable,
 * and callers treat absence as "never offloaded".
 */
class MemoryTracePayloadReaderRepository extends TracePayloadReaderRepository {
  static create(): MemoryTracePayloadReaderRepository {
    return new MemoryTracePayloadReaderRepository();
  }

  private constructor() {
    super();
  }

  async readFields(): Promise<ReadonlyMap<string, string>> {
    throw new Error("the memory trace repositories hold no offloaded payloads");
  }
}

/** No cache tier in memory: the durable store is already as fast as a cache. */
class MemoryTraceSummaryFoldCacheRepository implements TraceSummaryFoldCacheRepository {
  private constructor() {}

  static create(): MemoryTraceSummaryFoldCacheRepository {
    return new MemoryTraceSummaryFoldCacheRepository();
  }

  cached<State>(store: FoldProjectionStore<State>): FoldProjectionStore<State> {
    return store;
  }

  async findCachedSummary(): Promise<TraceSummaryData[]> {
    return [];
  }
}

/** The "memory" tier: every trace repository the app is tested without a database. */
export class MemoryTraceRepositories {
  static readonly requires = [] as const;

  static create(): TraceRepositories {
    // One store behind the three span-backed rows, the way one ClickHouse
    // connection serves them: a span written through `spanStorage` is what
    // `existence` and `derivationSpans` answer from.
    const spans = MemoryTraceSpanStore.create();
    const removals = MemoryTraceRemovalRepository.create();

    return {
      editOverlay: MemoryTraceEditOverlayRepository.create(),
      removals,
      labels: MemoryTraceLabelRepository.create(),
      erasureStorage: MemoryTraceErasureStorageRepository.create(),
      erasureRequests: MemoryTraceErasureRequestRepository.create(),
      ingestSourceBilling: MemoryTraceIngestSourceBillingRepository.create(),
      planLimitRefusals: MemoryTracePlanLimitRefusalsRepository.create(),
      recordedSpans: MemoryTraceRecordedSpanRepository.create(),
      summaryProjection: MemoryTraceSummaryProjectionRepository.create(),
      analyticsProjection: MemoryTraceAnalyticsRepository.create(),
      analyticsRollup: MemoryTraceAnalyticsRollupRepository.create(),
      evaluationAnalytics: MemoryTraceEvaluationAnalyticsRepository.create(),
      spanAnalytics: MemorySpanAnalyticsRepository.create(),
      spanAnalyticsFloor: MemorySpanAnalyticsFloorRepository.create(),
      managedPromptVersionLedger: MemorySpanAnalyticsFloorRepository.create(),
      summaryFoldCache: MemoryTraceSummaryFoldCacheRepository.create(),
      analyticsFoldCache: MemoryTraceAnalyticsFoldCacheRepository.create(),
      spanStorage: MemorySpanStorageRepository.create(spans),
      spanTree: MemoryTraceProjectedReadRepository.create(),
      existence: MemoryTraceExistenceRepository.create({ spans, removals }),
      candidates: MemoryTraceCandidateRepository.create({ spans, removals }),
      derivationSpans: MemoryTraceDerivationSpanRepository.create(spans),
      summary: MemoryTraceSummaryRepository.create(),
      // Read-only over rows another module writes: with no writer in this
      // process there is nothing to read back, so the memory tier answers
      // empty rather than pretending to hold logs.
      logRecords: new NullLogRecordStorageRepository(),
      topicNames: MemoryTraceTopicNamesRepository.create(),
      instantEvalRuns: MemoryTraceInstantEvalRunsRepository.create(),
      evaluationRuns: MemoryTraceEvaluationRunsRepository.create(),
      annotations: MemoryTraceAnnotationsRepository.create(),
      annotationScores: MemoryTraceAnnotationScoresRepository.create(),
      legacyRead: MemoryNullTraceLegacyReadRepository.create(),
      // The list and the session rollup are ClickHouse aggregations over the
      // summary projection, which this tier does not fold: they answer empty
      // pages rather than a half-built rollup over the spans it does hold.
      list: MemoryNullTraceListRepository.create(),
      sessionGroups: new NullSessionGroupsRepository(),
      eventPayloads: MemoryTracePayloadReaderRepository.create(),
      clusteringSample: MemoryNullTraceClusteringSampleRepository.create(),
      usageCount: MemoryTraceUsageCountRepository.create(),
      storedContent: MemoryTraceStoredContentRepository.create(spans),
      agentTraffic: MemoryTraceAgentTrafficRepository.create(),
      indexMaterialisation: MemoryTraceIndexMaterialisationRepository.create(),
      modelSpend: MemoryTraceModelSpendRepository.create(),
      attributeSpend: MemoryTraceAttributeSpendRepository.create(),
      attributedRollup: MemoryNullTraceAttributedRollupRepository.create(),
      braidReads: MemoryNullTraceBraidReadsRepository.create(),
      spanDedup: MemoryTraceSpanDedupRepository.create(),
      importClaims: MemoryTraceImportClaimRepository.create(),
      spoolObjects: ObjectStorageTraceSpoolObjectsRepository.create({
        objectStorage: memoryObjectStorage(),
      }),
      exportSlots: MemoryTraceExportSlotRepository.create(),
      rateLimits: MemoryTraceRateLimitRepository.create(),
      clickhouseClients: MemoryTraceClickHouseClientsRepository.create(),
    };
  }
}
