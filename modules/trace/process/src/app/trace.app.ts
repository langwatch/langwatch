import { ApiKeyApi } from "@langwatch/api-key-contract";
import {
  internalActor,
  narrowAuthorizationOrNotFound,
  projectIdsReadBy,
  withoutSpanBraids,
} from "@langwatch/authorization";
/**
 * Trace feature application: one typed contract replacing five previous bags.
 * Rules: attribution (caller stamped), full resolution on consuming reads,
 * partition-pruning hints, visibility verdicts, sample draw. See ADR for details.
 */
import type { Authorization, AuthorizationPurpose, PrincipalRef } from "@langwatch/authorization";
import { AuthzApi } from "@langwatch/authz-contract";
import {
  type CodingAgentTranscript,
  shouldFilterCodingAgentSpan,
} from "@langwatch/coding-agent-contract";
import { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { DataRetentionApi } from "@langwatch/data-retention-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
import {
  deriveEvaluatorId,
  type EvaluationRunData,
  type EvaluationRunsByTraceQuery,
} from "@langwatch/evaluation-contract";
import { EvaluatorApi } from "@langwatch/evaluator-contract";
import {
  type EventingCommands,
  type EventingParticipation,
  type FoldProjectionStore,
  type FoldReadAuthorizer,
  type PriorEventsRead,
  type RetentionPolicyResolver,
  createTenantId,
} from "@langwatch/eventing";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { ValidationError } from "@langwatch/handled-error";
import type {
  InstantEvalRunReference,
  InstantEvalTraceResultWire,
} from "@langwatch/instant-eval-contract";
import { generate } from "@langwatch/ksuid";
import { ReactEmailMailRenderer } from "@langwatch/mail";
import { ModelProviderApi } from "@langwatch/model-provider-contract";
import { NotificationService } from "@langwatch/notification-contract";
import { createLogger } from "@langwatch/observability";
import {
  type OtlpIngestCredential,
  type OtlpIngestCredentialInput,
  type OtlpIngestProject,
} from "@langwatch/otlp/door";
import { PresenceApi } from "@langwatch/presence-contract";
import type { FeatureSetup } from "@langwatch/process";
import { ProjectApi } from "@langwatch/project-contract";
import { type ShareViewer, ShareApi } from "@langwatch/share-contract";
import { isObjectRetentionConfirmed, StoredObjectApi } from "@langwatch/stored-object-contract";
import { type Instant, nowInstant, toEpochMs } from "@langwatch/time";
import {
  TraceCapabilityUnavailableError,
  traceRecordSchema,
  type ErasedTraceIdsInput,
  type ErasureOrganizationInput,
  type ErasureRequestDetail,
  type ErasureRequestInput,
  type ErasureRequestList,
  type ErasureRetryResult,
  type FailedTraceErasure,
  type TraceArchiveResult,
  type TraceErasureFiled,
  type TraceErasureInput,
  type TraceErasureRepeatAnswer,
  type TraceErasureRepeatInput,
  type TraceRemovalStateAnswer,
  type TraceRemovalStateInput,
  type TraceRestoreResult,
  type TracesByUser,
  type TracesByUserInput,
  type TraceSelectionInput,
  type UserErasureInput,
  type ExportProgressEvent,
  type Protections,
  type TraceOutgoingContent,
  type TraceOutgoingMarker,
  type TraceFacetsAnswer,
  type TraceFacetsQuery,
  discoverResultSchema,
  traceFacetValuesResponseSchema,
  TraceEditChangedMeanwhileError,
  TraceEditHiddenValueUnclearError,
  type TraceEditOverlayPatch,
  patchHasAnyEdit,
  TraceIngestionUnavailableError,
  recordCapturedSpanInputSchema,
  type RecordCapturedSpanInput,
  type CustomersAndLabelsResult,
  type DerivedTraceEvent,
  type DiscoverResult,
  type ElasticSearchEvent,
  type Evaluation,
  type DistinctFieldNamesResult,
  type FacetDescriptor,
  type FacetValuesResult,
  type PromptStudioSpanResult,
  type SessionGroupsResult,
  type TraceSessionGroupsInput,
  type TracesSessionsPage,
  type SharedTraceDto,
  type Span,
  type SpanAnalyticsFloor,
  type TraceManagedPromptVersionFloor,
  type SpanDetail,
  type BraidActivity,
  type BraidAttributeKeys,
  type BraidPreview,
  type BraidTestTrace,
  type SpanLangwatchSignals,
  type SpanResourceInfo,
  type SpanSummaryRow,
  type ModelUsageStatsRow,
  type ModelSpanSampleRow,
  type SpanTreeDeltaInput,
  type SpanTreeInput,
  type SpanTreeNode,
  type SpanTreePage,
  type TopicCountsResult,
  type Trace,
  type TraceIngestWaitInput,
  type TraceSettleSettings,
  type TraceCanonicalisationService,
  type TraceExportDownload,
  type TraceExportDownloadInput,
  type TraceMessagesSide,
  type TraceRenderedSpanMessages,
  type TraceEditOverlayDto,
  type TraceEventRollup,
  type TraceLegacyFilterInput,
  type TraceListPage,
  type NormalizedSpan,
  type RecordSpanCommandData,
  type TraceViewerService,
  type TraceApi,
  type OtlpTracesInput,
  type TraceViewerReadInput,
  type TraceAnnotationCommands,
  type TraceAnnotationMarker,
  type TraceSuggestionOutcome,
  type TraceSuggestionTarget,
  type TraceSummaryData,
  type TraceSummaryListOptions,
  type TraceSummaryListQuery,
  type TraceSummaryPage,
  type TraceByIdInput,
  type TraceRecord,
  type TraceFullReadInput,
  type TraceFullRecord,
  type TraceFullThreadReadInput,
  type TraceDerivedEventsInput,
  type TraceQueryFieldCatalogueInput,
  type TraceQueryClassification,
  type TraceQueryClassificationInput,
  type TraceSummaryLookupInput,
  predefinedEventsSchemas,
  predefinedEventTypes,
  TRACK_EVENT_SPAN_NAME,
  type TrackEventRESTParamsValidator,
  type OtlpTraceCollectionResult,
  TraceApi as TraceApiToken,
  DEFAULT_PII_REDACTION_LEVEL,
  explorerHiddenOrigins,
  FilterParseError,
  type LangWatchQLTraceConditions,
  type LangWatchQLTraceFilter,
  type LegacyFiltersQuery,
  type ResolvedInstantEvalRun,
  type TraceDateField,
  type TraceAttributedRecency,
  type TraceAttributedSpendComparison,
  type TraceAttributedSpendSort,
  type TraceAttributedTrace,
  type TraceAttributedTraceDetail,
  type TraceAttributedValueComparison,
  type TraceAttributedValueSpend,
  type TraceAttributeMatch,
  type LateArrival,
  type LateArrivalsInput,
  type LateTraceCountInput,
  type ThumbsDownTracesInput,
  type TraceCandidate,
  type TraceCandidatePageInput,
  type TraceCandidateRange,
  type TraceCandidateSampleInput,
  type TraceCost,
  type TraceHeadline,
  type TraceHeadlinesInput,
  traceHeadlinesInputSchema,
  type TraceDailyGroupSpend,
  type TraceDailySpendGroup,
  type TraceProjectValueSpend,
  type TraceAttributeUsageBucket,
  type TraceAttributeValueSpend,
  type TraceDailySpend,
  type TraceModelRequests,
  type TraceModelSpend,
  type TraceModelSpendWindow,
  type TraceSpendSummary,
  type StoredSpanContentCount,
  type StoredSpanContentQuery,
  type TraceIngestionCount,
  type TracePresence,
  type TraceStartTime,
  type TraceUsageCount,
  type EvaluationTraceEvent,
  type EvaluationTraceSpan,
  type TracesForProjectResult,
  type AssignEvaluationTopicInput,
  type AssignTopicCommandData,
  type CanonicalizeLogRecordInput,
  type CanonicalizeLogRecordResult,
  type CanonicalizeSpanAttributesInput,
  type CanonicalizeSpanAttributesResult,
  type ClassifyClaudeCallInput,
  type ClassifyClaudeCallResult,
  type LogRecordReceivedEventData,
  type LogTraceContribution,
  type RecordMetricCorrelationCommandData,
  type DeriveClaudeResponseContentInput,
  type DeriveClaudeResponseContentResult,
  type ScenarioRoleMetrics,
  type ScenarioRoleMetricsInput,
  type TraceQueryEvaluationRun,
  type TraceTopicAssignment,
  type TraceTopicClusteringCounts,
  type TraceTopicClusteringPage,
  type TraceTopicClusteringPageInput,
  type TraceTopicLabelCounts,
  type TraceTopicLabelCountsInput,
  type TraceConversationPresence,
  type TraceTopicAssignmentPage,
  type TraceTopicAssignmentPageInput,
  type TraceServerConfig,
  traceConfig,
  DEFAULT_OTLP_TRACES_MAX_BODY_BYTES,
  TraceIdAmbiguousError,
  TraceNotFoundError,
  type TraceListTracesInput,
  type TraceFindTraceInput,
  type TraceReadTracesWithSpansInput,
  type TraceReadTracesWithSpansPreviewInput,
  type TraceReadOrderedSpansInput,
  type TraceReadThreadTracesInput,
  type TraceReadThreadsTracesInput,
  type TraceReadThreadsTraceIdsInput,
  type ThreadTraceIds,
  type TraceReadSampleTracesInput,
  TrackedEventInvalidError,
  trackEventRESTParamsValidatorSchema,
  SpanNotFoundError,
  traceListPageSchema,
  type TracesConversationContext,
  changeTraceNameInputSchema,
  TRACE_NAME_MAX_LENGTH,
  TRACE_NAME_MIN_LENGTH,
  type TraceMetadataUpdate,
  type TracePreconditionSampleInput,
  type AiActionResult,
  type AiQueryResult,
  type KnownProjectSignals,
  type RouteSearchInput,
  type RouteSearchResult,
  TraceAiQueryUnavailableError,
  type TraceRef,
  type TraceHeader,
  type TraceDrawerReadInput,
  type TraceResourceInfoDto,
  type AgentCallGraph,
  type OwnedSpan,
  type TraceAgentSeen,
  type SetTraceLabelsInput,
  type TracePlatformLabel,
  type TraceWithholding,
  traceWithholdingOf,
  filtersReadSpanType,
  UNKNOWN_SPAN_ANALYTICS_FLOOR,
} from "@langwatch/trace-contract";
import type { ConversationView } from "@langwatch/trace-contract/conversation";
import { UserApi } from "@langwatch/user-contract";
import type { z } from "zod";

import type { TraceInstantEvalResults } from "../channels/trace-instant-eval-results.channel.ts";
import type { TraceChannels } from "../channels/trace.channels.ts";
import type { TraceProcessingPipelineDefinition } from "../eventing/trace-processing-projections.pipeline.ts";
import { TraceProcessingRuntimeAdapter } from "../eventing/trace-processing-runtime.pipeline.ts";
import {
  buildTraceProjectMilestonesPipeline,
  type TraceProjectMilestonesDefinition,
} from "../eventing/trace-project-milestones.pipeline.ts";
import { hasPersistableSignal, TraceSummaryStore } from "../eventing/trace-summary.store.ts";
import { EventingTraceTopicAssignment } from "../eventing/trace-topic-assignment.commands.ts";
import type { TraceBraidReadsRepository } from "../features/braid/repositories/trace-braid-reads.repository.ts";
import {
  ownerAudienceNamed,
  selectedSpanOwnerOf,
  verifiedMarksOf,
} from "../features/braid/rules/braided-span-owner.rules.ts";
import {
  TraceBraidAuditedSpanReadService,
  type TraceSpanTreeReads,
} from "../features/braid/services/trace-braid-audited-span-read.service.ts";
import { TraceBraidPreviewService } from "../features/braid/services/trace-braid-preview.service.ts";
import {
  enrichSingleSpanWithClaudeLogContent,
  isCodingAgentShapedSpan,
  mapSummaryRowsToClaudeRefs,
} from "../features/claude-code/rules/claude-code-log-enrichment.rules.ts";
import type { ClaudeSpanRef } from "../features/claude-code/rules/claude-code-message-index.rules.ts";
import { ClaudeCodeLogEnrichmentService } from "../features/claude-code/services/claude-code-log-enrichment.service.ts";
import {
  extractLlmMessagesForSpan,
  extractLlmMessagesForTrace,
} from "../features/conversation/rules/trace-llm-messages.rules.ts";
import { renderThreadConversation } from "../features/conversation/rules/trace-thread-conversation.rules.ts";
import { TraceCanonicalisationService as TraceCanonicalisation } from "../features/derivation/services/trace-canonicalisation.service.ts";
import { TraceEventDerivationService } from "../features/derivation/services/trace-event-derivation.service.ts";
import { TraceIOExtractionService } from "../features/derivation/services/trace-io-extraction.service.ts";
import { TraceModelCostService } from "../features/derivation/services/trace-model-cost.service.ts";
import {
  holdsPlaceholder,
  holdsPlaceholderText,
  withPlaceholdersResolved,
} from "../features/edit-overlay/rules/trace-edit-overlay-placeholder.rules.ts";
import {
  redactPatchForViewer,
  refuseShowingHiddenText,
  type TraceEditView,
  withHiddenTextKept,
} from "../features/edit-overlay/rules/trace-edit-overlay-redaction.rules.ts";
import {
  correctedContentAt,
  correctsUnheldAttributes,
  findHiddenFields,
  isSuggestionWithheld,
  namesSpanTwice,
  refuseDeleteOverHidden,
  refuseReplacingUnreadable,
  restoreCapturedSystemMessages,
  restoreWithheldEdits,
} from "../features/edit-overlay/rules/trace-edit-overlay-restore.rules.ts";
import type {
  TraceEditCheck,
  TraceEditRemoval,
  TraceEditStored,
} from "../features/edit-overlay/services/trace-edit-overlay.service.ts";
import { TraceEditOverlayService } from "../features/edit-overlay/services/trace-edit-overlay.service.ts";
import {
  TraceExportBoundsService,
  type TraceExportBounds,
} from "../features/export/services/trace-export-bounds.service.ts";
import { TraceExportDownloadService } from "../features/export/services/trace-export-download.service.ts";
import { TraceExportService } from "../features/export/services/trace-export.service.ts";
import { CLICKHOUSE_FACET_CATALOG } from "../features/facet/repositories/clickhouse/clickhouse.trace-facet-registry.mapper.ts";
import { ClickHouseTraceFacetRegistryRepository } from "../features/facet/repositories/clickhouse/clickhouse.trace-facet-registry.repository.ts";
import {
  createFacetFilterResolver,
  type FacetFilterResolver,
} from "../features/facet/rules/trace-facet-filter.rules.ts";
import {
  buildTraceCollectorEvaluationsPipeline,
  type TraceCollectorEvaluationsDefinition,
} from "../features/ingestion/eventing/trace-collector-evaluations.pipeline.ts";
import {
  buildTraceIngestSourceBillingPipeline,
  type TraceIngestSourceBillingPipeline,
} from "../features/ingestion/eventing/trace-ingest-source-billing.pipeline.ts";
import type { TraceRateLimitRepository } from "../features/ingestion/repositories/trace-rate-limit.repository.ts";
import { TraceCollectorEvaluationsService } from "../features/ingestion/services/trace-collector-evaluations.service.ts";
import { TraceCollectorSpanService } from "../features/ingestion/services/trace-collector-span.service.ts";
import { TraceEdgeSpoolService } from "../features/ingestion/services/trace-edge-spool.service.ts";
import { TraceIngestAllowanceService } from "../features/ingestion/services/trace-ingest-allowance.service.ts";
import { TraceIngestCredentialService } from "../features/ingestion/services/trace-ingest-credential.service.ts";
import { TraceIngestSourceBillingService } from "../features/ingestion/services/trace-ingest-source-billing.service.ts";
import { TraceIngestionCountService } from "../features/ingestion/services/trace-ingestion-count.service.ts";
import {
  TraceIngestionService,
  type CodingAgentIngestFilter,
} from "../features/ingestion/services/trace-ingestion.service.ts";
import {
  TraceIngressCommand,
  type RecordSpanOutcome,
} from "../features/ingestion/services/trace-span-collection.service.ts";
import { TraceLabelService } from "../features/label/services/trace-label.service.ts";
import type {
  ResolveTraceSpansBatchFn,
  ResolveTraceSpansFn,
  SpanAnalyticsFloorFor,
  TraceLegacyReadRepository,
} from "../features/legacy/repositories/trace-legacy-read.repository.ts";
import {
  normaliseTraceLookupId,
  traceIdLookupKinds,
  type TraceByIdRead,
} from "../features/legacy/rules/trace-id-lookup.rules.ts";
import {
  type GenerateFilterConditionsResult,
  translateLegacyFilters,
} from "../features/legacy/rules/trace-legacy-filter-conditions.rules.ts";
import { translateLegacyFiltersToQuery } from "../features/legacy/rules/trace-legacy-filter-query.rules.ts";
import {
  derivePromptStudioSpan,
  promptStudioRowFromStoredSpan,
} from "../features/legacy/rules/trace-legacy-prompt-studio-span.rules.ts";
import {
  describeTraceLegacyValidationError,
  traceLegacySearchBodySchema,
} from "../features/legacy/rules/trace-legacy-search-body.rules.ts";
import { LegacyFilterMatchingService } from "../features/legacy/services/legacy-filter-matching.service.ts";
import { LegacyTraceMappingService } from "../features/legacy/services/legacy-trace-mapping.service.ts";
import { AmbiguousTraceIdPrefixError } from "../features/legacy/services/trace-alternate-id.service.ts";
import {
  TraceLegacyReadService,
  type BlobResolutionDeps,
} from "../features/legacy/services/trace-legacy-read.service.ts";
import {
  spoolReadCapBytes,
  TraceBlobStoreService,
} from "../features/media/services/trace-blob-store.service.ts";
import { TraceEdgeMediaPayloadService } from "../features/media/services/trace-edge-media-payload.service.ts";
import { TraceEdgeMediaTelemetryService } from "../features/media/services/trace-edge-media-telemetry.service.ts";
import {
  TraceMediaOwnerLinkBackfillService,
  type TraceMediaOwnerLinkOutcome,
} from "../features/media/services/trace-media-owner-link-backfill.service.ts";
import {
  TRACE_CONTENT_MEDIA,
  TraceMediaStoreService,
} from "../features/media/services/trace-media-store.service.ts";
import { TraceScenarioEventMediaService } from "../features/media/services/trace-scenario-event-media.service.ts";
import {
  IO_PREVIEW_BYTES,
  utf8Preview,
} from "../features/projection/rules/trace-projection-lean.rules.ts";
import {
  TraceQueryFieldValuesRepository,
  type TraceQueryFieldValuesInput,
  type TraceQueryFieldValuesResult,
} from "../features/query/repositories/query-field-values.repository.ts";
import { sameTraceFilterTree } from "../features/query/rules/trace-query-filter-tree.rules.ts";
import {
  compile as compileLangWatchQLTraceFilter,
  compileConditions as compileLangWatchQLTraceConditions,
} from "../features/query/rules/trace-query-langwatch-ql.rules.ts";
import { extractFreeTextTerms } from "../features/query/rules/trace-query.rules.ts";
import { TraceAiQueryService } from "../features/query/services/trace-ai-query.service.ts";
import {
  TraceQueryClassificationService,
  type TraceQueryClassifier,
} from "../features/query/services/trace-query-classification.service.ts";
import { TraceQueryEvaluationService } from "../features/query/services/trace-query-evaluation.service.ts";
import { TraceQueryFieldsService } from "../features/query/services/trace-query-fields.service.ts";
import { TraceQueryTranslationService } from "../features/query/services/trace-query-translation.service.ts";
import { TraceSearchRouterService } from "../features/query/services/trace-search-router.service.ts";
import {
  collectTraceRedactions,
  traceToolCallFacts,
} from "../features/read/rules/trace-read-redaction.rules.ts";
import {
  TraceBraidDetailService,
  type TraceBraidDirectory,
} from "../features/read/services/trace-braid-detail.service.ts";
import { TraceBraidPauseService } from "../features/read/services/trace-braid-pause.service.ts";
import { TraceBraidedTotalsService } from "../features/read/services/trace-braided-totals.service.ts";
import { TraceContentReadService } from "../features/read/services/trace-content-read.service.ts";
import { TraceDrawerReadService } from "../features/read/services/trace-drawer-read.service.ts";
import { TraceListService } from "../features/read/services/trace-list-read.service.ts";
import { TraceLogRecordIOService } from "../features/read/services/trace-log-record-io.service.ts";
import { LogRecordStorageService } from "../features/read/services/trace-log-record-read.service.ts";
import { TraceOtherProjectLookupService } from "../features/read/services/trace-other-project-lookup.service.ts";
import { TraceReadBoundsService } from "../features/read/services/trace-read-bounds.service.ts";
import {
  TraceReadFullIoService,
  type TraceFullIo,
} from "../features/read/services/trace-read-full-io.service.ts";
import { TraceRecentReadService } from "../features/read/services/trace-recent-read.service.ts";
import { SpanStorageService } from "../features/read/services/trace-span-storage-read.service.ts";
import { TraceStoredContentService } from "../features/read/services/trace-stored-content.service.ts";
import { TraceSummaryService } from "../features/read/services/trace-summary-read.service.ts";
import {
  buildTraceErasurePipeline,
  buildTraceRemovalPipeline,
  type TraceErasurePipelineDefinition,
  type TraceRemovalPipelineDefinition,
} from "../features/removal/eventing/trace-removal.pipeline.ts";
import { TraceRemovalsStore } from "../features/removal/eventing/trace-removals.store.ts";
import type { TraceRemovalRepository } from "../features/removal/repositories/trace-removal.repository.ts";
import { TraceErasedIngestService } from "../features/removal/services/trace-erased-ingest.service.ts";
import { TraceErasedWriteService } from "../features/removal/services/trace-erased-write.service.ts";
import { TraceErasureAlertService } from "../features/removal/services/trace-erasure-alert.service.ts";
import { TraceErasureFailedService } from "../features/removal/services/trace-erasure-failed.service.ts";
import { TraceErasureJobService } from "../features/removal/services/trace-erasure-job.service.ts";
import { TraceErasureMarkingService } from "../features/removal/services/trace-erasure-marking.service.ts";
import { TraceErasureNotificationService } from "../features/removal/services/trace-erasure-notification.service.ts";
import { TraceErasureRecoveryService } from "../features/removal/services/trace-erasure-recovery.service.ts";
import { TraceErasureRepeatService } from "../features/removal/services/trace-erasure-repeat.service.ts";
import { TraceErasureService } from "../features/removal/services/trace-erasure.service.ts";
import { TraceRemovalCommandsService } from "../features/removal/services/trace-removal-commands.service.ts";
import { TraceRemovalService } from "../features/removal/services/trace-removal.service.ts";
import {
  SpanCostSuggestionService,
  type TraceSpanCostSuggestion,
} from "../features/span/services/span-cost-suggestion.service.ts";
import { SpanCostService } from "../features/span/services/span-cost.service.ts";
import { TraceEvaluationTopicService } from "../features/topic/services/trace-evaluation-topic.service.ts";
import { TraceTopicClusteringReadService } from "../features/topic/services/trace-topic-clustering-read.service.ts";
import {
  ResolverTraceClickHouse,
  type TraceClickHouseResolver,
} from "../repositories/clickhouse/clickhouse.trace-member-client.repository.ts";
import { ClickHouseTraceFullRecordRepository } from "../repositories/clickhouse/trace-full-record.repository.ts";
import type { SpanAnalyticsFloorRepository } from "../repositories/span-analytics-floor.repository.ts";
import type {
  PagedOwnedSpans,
  StoredTraceSpan,
  TraceViewRead,
} from "../repositories/span-storage.repository.ts";
import type { TraceAgentTrafficRepository } from "../repositories/trace-agent-traffic.repository.ts";
import type { TraceAttributeSpendRepository } from "../repositories/trace-attribute-spend.repository.ts";
import type { TraceAttributedRollupRepository } from "../repositories/trace-attributed-rollup.repository.ts";
import type { TraceCandidateRepository } from "../repositories/trace-candidate.repository.ts";
import type { TraceEvaluationRunsReadRepository } from "../repositories/trace-evaluation-runs.repository.ts";
import type { TraceExistenceRepository } from "../repositories/trace-existence.repository.ts";
import type { TraceModelSpendRepository } from "../repositories/trace-model-spend.repository.ts";
import type { TracePayloadReaderRepository } from "../repositories/trace-payload-reader.repository.ts";
import type { TraceProjectedReadRepository } from "../repositories/trace-projected-read.repository.ts";
import { TraceRecordRepository } from "../repositories/trace-record.repository.ts";
import type { TraceSpanDedupRepository } from "../repositories/trace-span-dedup.repository.ts";
import type { CachedTraceSummaryReader } from "../repositories/trace-summary-fold-cache.repository.ts";
import { TraceSummaryReaderRepository } from "../repositories/trace-summary-reader.repository.ts";
import {
  TRACE_SUMMARY_LOOKUP_FORWARD_MS,
  TRACE_SUMMARY_LOOKUP_LOOKBACK_STEPS_MS,
} from "../repositories/trace-summary.repository.ts";
import type { TraceUsageCountRepository } from "../repositories/trace-usage-count.repository.ts";
import type { TraceRepositories } from "../repositories/trace.repositories.ts";
import { gateEvaluationContent } from "../rules/evaluation-content-gate.rules.ts";
import { hiddenCategoryAudience } from "../rules/trace-attribute-redaction.rules.ts";
import { mapTraceEvaluationsToLegacyEvaluations } from "../rules/trace-evaluation-mapping.rules.ts";
import {
  andFilterConditions,
  explorerOriginExclusion,
  findHiddenOriginConditions,
} from "../rules/trace-filter-hidden-origins.rules.ts";
import { generateAsciiTree } from "../rules/trace-formatting.rules.ts";
import { tracePath, tracePlatformUrl } from "../rules/trace-platform-url.rules.ts";
import { formatSpansDigest, formatSpansDigestBounded } from "../rules/trace-readable-span.rules.ts";
import { summaryAsStored } from "../rules/trace-summary-stored-values.rules.ts";
import { spanAnalyticsFloorOf } from "../rules/trace-widget-columns.rules.ts";
import {
  clampToWithheld,
  refuseWithheldTrace,
  withheldEndDate,
} from "../rules/trace-withholding.rules.ts";
import { buildTrackedEventSpan } from "../rules/tracked-event-span.rules.ts";
import { PreconditionTraceDataService } from "../services/precondition-trace-data.service.ts";
import { ScenarioRoleMetricsDerivationService } from "../services/scenario-role-metrics-derivation.service.ts";
import { TraceAnchorService } from "../services/trace-anchor.service.ts";
import { TraceEvaluationOutcomeService } from "../services/trace-evaluation-outcome.service.ts";
import {
  type EvaluationOutcomesBackfillInput,
  type EvaluationOutcomesBackfillReport,
  TraceEvaluationOutcomesMigrationService,
} from "../services/trace-evaluation-outcomes-migration.service.ts";
import { TraceInstantEvalRunService } from "../services/trace-instant-eval-run.service.ts";
import { TraceManagedPromptVersionFloorService } from "../services/trace-managed-prompt-version-floor.service.ts";
import {
  TraceMetadataWriteService,
  type TraceSpanIngest,
} from "../services/trace-metadata-write.service.ts";
import {
  TraceMonthIdsMigrationService,
  type TraceMonthIdsInput,
  type TraceMonthIdsReport,
} from "../services/trace-month-ids-migration.service.ts";
import { TraceOffloadResolutionBatchService } from "../services/trace-offload-resolution-batch.service.ts";
import { TraceOffloadResolutionService } from "../services/trace-offload-resolution.service.ts";
import { TracePreconditionSampleService } from "../services/trace-precondition-sample.service.ts";
import { TraceProcessingCommandsService } from "../services/trace-processing-commands.service.ts";
import type { TraceProcessingCommands } from "../services/trace-processing-commands.service.ts";
import { TraceProjectMilestonesService } from "../services/trace-project-milestones.service.ts";
import { TraceRetentionFloorService } from "../services/trace-retention-floor.service.ts";
import { SessionGroupsService } from "../services/trace-session-groups.service.ts";
import {
  TraceViewerProtectionService,
  type TraceViewerProtectionOptions,
} from "../services/trace-viewer-protection.service.ts";
import { type TraceLegacyRead, TraceViewerReadService } from "../services/trace-viewer.service.ts";
import { TraceService } from "../services/trace.service.ts";
import type { TraceEventDerivation } from "../services/trace.service.ts";
import type {
  CollectorApp,
  CollectorCredential,
  CollectorProject,
} from "../transport/collector.rest.ts";

/**
 * The app's KSUID resource for a tracked event (`KSUID_RESOURCES.TRACKED_EVENT`).
 * The literal lives here because that table is a web-package module and no
 * server file may import one.
 */
const TRACKED_EVENT_KSUID_RESOURCE = "trackedevent";
import type * as traceContractModule from "@langwatch/trace-contract";

import { TraceExportProgressService } from "../features/export/services/trace-export-progress.service.ts";
import { TraceFacetValuesService } from "../features/facet/services/trace-facet-values.service.ts";
import type {
  CollectorIngestInput,
  CollectorIngestOutcome,
} from "../features/ingestion/rules/trace-collector-body.rules.ts";
import {
  TraceCollectorDispatchService,
  type CollectorEvaluationReportInput,
  type CollectorSpanIngestInput,
  type CollectorSpanIngestResult,
} from "../features/ingestion/services/trace-collector-dispatch.service.ts";
import { TraceIdAdmissionService } from "../features/ingestion/services/trace-id-admission.service.ts";
import { TraceSharedReadService } from "../features/read/services/trace-shared-read.service.ts";
import { TraceTranscriptReadService } from "../features/read/services/trace-transcript-read.service.ts";
import { redactOutgoingContent } from "../rules/trace-outgoing-content.rules.ts";
import {
  traceDerivedAttrPrefixes,
  traceReadMapperPorts,
} from "../rules/trace-read-mapper-ports.rules.ts";
import {
  buildContentPrivacy,
  buildSpanContentRedactions,
  mapSpanToDetail,
  canSearchCapturedContent,
  contentSearchTermsForViewer,
  hiddenAttributeKeyMatcher,
  readDroppedFromParams,
  readPiiIncompleteFromParams,
  findTruncatedAttributesInParams,
  mapLegacySpanSummaryToTreeNode,
  redactSpanDetail,
  redactV2Content,
  toConversationContextTurn,
} from "../rules/trace-read-mappers.rules.ts";
import { gateEvaluations, gateSessionCost } from "../rules/trace-view-gates.rules.ts";
import { TraceTenantUpdateStreamService } from "../services/trace-tenant-update-stream.service.ts";
import type {
  TraceLegacyReads,
  TraceLegacySearchFields,
  TraceLegacyShare,
} from "../transport/trace-legacy.rest.ts";

const logger = createLogger("langwatch:trace:app");

const FACETS_DAY_MS = 24 * 60 * 60 * 1000;

/** Stands in where a hand-built setup hands the erasure pipeline no event log. */
const refuseWithoutEventLog: PriorEventsRead = async ({ aggregateId }) => {
  throw new Error(`No event log to read the erasure request ${aggregateId} from`);
};

/** One facets window bound as epoch milliseconds, whichever way it was written. */
function facetWindowBound(value: string): number {
  return /^\d+$/.test(value) ? Number(value) : toEpochMs(value);
}

/** Who a write is attributed to. */
interface TraceCaller {
  readonly id: string;
}

/** One trace-correlated log record as the storage read answers it. */
export type TraceLogRecordReadRow = Readonly<{
  spanId: string;
  timeUnixMs: number;
  body: string;
  attributes: Record<string, string>;
  resourceAttributes: Record<string, string>;
  scopeName: string;
  scopeVersion: string | null;
}>;

/** The list, facet and discover reads behind the grid and its sidebar. */
type TraceListReadParams = {
  authorization: Authorization;
  timeRange: { from: number; to: number };
  sort: { columnId: string; direction: "asc" | "desc" };
  page?: number;
  pageSize: number;
  cursor?: { sortValue: number; traceId: string };
  filterWhere?: { sql: string; params: Record<string, unknown> };
  visibilityCutoffMs?: number | null;
  withholding?: TraceWithholding;
};

type TraceNewCountParams = {
  authorization: Authorization;
  timeRange: { from: number; to: number };
  since: number;
  filterWhere?: { sql: string; params: Record<string, unknown> };
  withholding?: TraceWithholding;
};

type TraceSuggestionsParams = {
  authorization: Authorization;
  field: string;
  prefix: string;
  limit?: number;
};

type TraceDiscoverReadParams = {
  authorization: Authorization;
  timeRange: { from: number; to: number; live?: boolean };
};

type TraceFacetValuesReadParams = {
  authorization: Authorization;
  timeRange: { from: number; to: number };
  facetKey: string;
  prefix?: string;
  limit: number;
  offset: number;
};

/** A facet read on behalf of a viewer, whose protections decide whether values are listed. */
type TraceViewerFacetValuesReadParams = TraceFacetValuesReadParams & { protections?: Protections };

export type TracesListReader = Readonly<{
  getList(params: TraceListReadParams): Promise<TraceListPage>;
  getFacets(params: {
    authorization: Authorization;
    timeRange: { from: number; to: number; live?: boolean };
    filterFor: FacetFilterResolver;
    /** Names what `filterFor` was built from, so a repeat shares a running count. */
    filterKey: string;
  }): Promise<FacetDescriptor[]>;
  getNewCount(params: TraceNewCountParams): Promise<number>;
  getTraceRefs(params: {
    authorization: Authorization;
    timeRange: { from: number; to: number };
    filterWhere?: { sql: string; params: Record<string, unknown> };
    limit: number;
  }): Promise<readonly TraceRef[]>;
  getSuggestions(params: TraceSuggestionsParams): Promise<string[]>;
  resolveFacetKey(input: { field: string; protections: Protections }): string;
  getDiscover(params: TraceDiscoverReadParams): Promise<DiscoverResult>;
  getFacetValues(params: TraceFacetValuesReadParams): Promise<FacetValuesResult>;
}>;

/** The Sessions lens read. */
type TraceSessionGroupsReadParams = {
  authorization: Authorization;
  timeRange: { from: number; to: number; live?: boolean };
  sort?: { columnId: string; direction: "asc" | "desc" };
  pageSize: number;
  cursor?: string;
  filterWhere?: { sql: string; params: Record<string, unknown> };
  contentTerms?: string[];
  visibilityCutoffMs?: number | null;
};

export type TracesSessionGroupsReader = Readonly<{
  getSessionGroups(params: TraceSessionGroupsReadParams): Promise<SessionGroupsResult>;
}>;

type ByTrace = { authorization: Authorization; traceId: string; occurredAtMs?: number };

/** Every per-span read the drawer, the waterfall and the share page issue. */
export type TracesSpanReader = Readonly<{
  getSpansByTraceId(
    params: ByTrace & TraceViewRead & { limit?: number; visibilityCutoffMs?: number | null },
  ): Promise<OwnedSpan[]>;
  getNormalizedSpansByTraceId(params: ByTrace & { limit?: number }): Promise<NormalizedSpan[]>;
  findStoredSpansByTraceId(params: ByTrace & { limit?: number }): Promise<StoredTraceSpan[]>;
  findSpanById(
    params: ByTrace & {
      spanId: string;
      ownerProjectId?: string | undefined;
      visibilityCutoffMs?: number | null;
    },
  ): Promise<Span | null>;
  getSpanEvents(
    params: ByTrace & { spanId: string; ownerProjectId?: string | undefined },
  ): Promise<ElasticSearchEvent[]>;
  getSpansPaginated(
    params: ByTrace &
      TraceViewRead & { limit: number; offset: number; visibilityCutoffMs?: number | null },
  ): Promise<PagedOwnedSpans>;
  getSpansSince(
    params: ByTrace &
      TraceViewRead & { sinceStartTimeMs: number; visibilityCutoffMs?: number | null },
  ): Promise<OwnedSpan[]>;
  getSpanSummaryByTraceId(params: ByTrace & TraceViewRead): Promise<SpanSummaryRow[]>;
  getLangwatchSignalsByTraceId(params: ByTrace & TraceViewRead): Promise<
    {
      spanId: string;
      signals: SpanLangwatchSignals["signals"];
      ownerProjectId?: string;
    }[]
  >;
  getSpanResourcesByTraceId(params: ByTrace & TraceViewRead): Promise<SpanResourceInfo[]>;
  getTraceEventsByTraceId(params: ByTrace & TraceViewRead): Promise<DerivedTraceEvent[]>;
  getTraceEventRollupsByTraceIds(params: {
    authorization: Authorization;
    traceIds: string[];
    timeRange: { from: number; to: number };
  }): Promise<Record<string, TraceEventRollup>>;
  getModelUsageStats(params: {
    authorization: Authorization;
    fromMs: number;
    limit: number;
  }): Promise<ModelUsageStatsRow[]>;
  getRecentSpansByModels(params: {
    authorization: Authorization;
    models: string[];
    fromMs: number;
    perModelLimit: number;
    limit: number;
  }): Promise<ModelSpanSampleRow[]>;
}>;

/**
 * The trace's own summary read: occurredAtMs prunes partitions, visibilityCutoffMs applies the
 * plan's window, full resolves offloaded values.
 */
export type TraceSummaryReader = Readonly<{
  getByTraceId(
    params: Readonly<{
      authorization: Authorization;
      traceId: string;
      occurredAtMs?: number;
      visibilityCutoffMs?: number | null;
      full?: boolean;
    }>,
  ): Promise<TraceSummaryData>;
  /** The proof narrowed to the member holding the trace; absent, member reads refuse. */
  getTraceAuthorization?(
    params: Readonly<{ authorization: Authorization; traceId: string; tenantId?: string }>,
  ): Promise<Authorization>;
}>;

/** The trace's log records, as the storage read answers them. */
export type TraceLogRecordReader = Readonly<{
  getLogsByTraceId(params: {
    tenantId: string;
    traceId: string;
    occurredAtMs?: number;
    limit?: number;
  }): Promise<TraceLogRecordReadRow[]>;
}>;

/** The stored reviewer corrections, as this feature reads and writes them. */
export type TraceEditOverlayStore = Readonly<{
  findByTraceId(
    input: Readonly<{ projectId: string; traceId: string }>,
  ): Promise<TraceEditOverlayDto | null>;
  readStored(input: Readonly<{ projectId: string; traceId: string }>): Promise<TraceEditStored>;
  upsert(
    input: Readonly<{
      projectId: string;
      traceId: string;
      patch: unknown;
      userId: string | null;
      asRead?: Instant | null;
    }>,
  ): Promise<TraceEditOverlayDto>;
  deleteAsRead(
    input: Readonly<{
      projectId: string;
      overlay: Pick<TraceEditOverlayDto, "traceId" | "updatedAt">;
    }>,
  ): Promise<void>;
  mergeTraceIOEdit(
    input: Readonly<{
      projectId: string;
      traceId: string;
      field: "input" | "output";
      value: string;
      userId: string | null;
      asRead: Instant | null;
      check?: TraceEditCheck;
    }>,
  ): Promise<TraceEditOverlayDto>;
  removeTraceIOEdit(
    input: Readonly<{
      projectId: string;
      traceId: string;
      field: "input" | "output";
      userId: string | null;
      asRead: Instant | null;
      check?: TraceEditCheck;
    }>,
  ): Promise<TraceEditRemoval>;
  mergeSpanFieldEdit(
    input: Readonly<{
      projectId: string;
      traceId: string;
      spanId: string;
      field: "input" | "output";
      text: string;
      userId: string | null;
      asRead: Instant | null;
      check?: TraceEditCheck;
    }>,
  ): Promise<TraceEditOverlayDto>;
  removeSpanFieldEdit(
    input: Readonly<{
      projectId: string;
      traceId: string;
      spanId: string;
      field: "input" | "output";
      userId: string | null;
      asRead: Instant | null;
      check?: TraceEditCheck;
    }>,
  ): Promise<TraceEditRemoval>;
}>;

/** The read side of the process's broadcast fabric: presence's tenant fan-out, fed from Redis. */
export type TracesTrpcEmitters = Pick<PresenceApi, "getTenantEmitter" | "cleanupTenantEmitter">;

/** The resolved share, as far as the anonymous trace read needs to know it. */
type ResolvedShare = Readonly<{
  resourceType: string;
  projectId: string;
  resourceId: string;
}>;

/** What the process composes this feature's application from. */
export interface TraceAppDependencies {
  storedObjects: StoredObjectApi;
  spanIngest?: TraceSpanIngest;
  viewer?: TraceViewerService;
  protections?: TraceViewerProtectionService;
  /** Mints the own-only `traces:view` proof as `codePath` where no viewer proof reaches. */
  authorizeRead?: (params: {
    codePath: string;
    projectId: string;
    purpose: AuthorizationPurpose;
  }) => Promise<Authorization>;
  annotationCommands?: TraceAnnotationCommands;
  traces: Readonly<{
    existence: TraceExistenceRepository;
    erasedIngest: Pick<
      TraceErasedIngestService,
      "currentErasedTraceIds" | "confirmedErasedTraceIds"
    >;
    /** The braid dialog's, Braids page's and header's reads (ADR-201 §7). */
    braidReads: TraceBraidReadsRepository;
    /** The legacy trace read the `traces.*` and `spans.*` surfaces call. */
    read: TraceLegacyRead;
    /** One read of a trace shared by the evaluations that judge it; absent, each reads its own. */
    recent?: Pick<TraceRecentReadService, "readTrace"> | undefined;
    list: TracesListReader;
    sessionGroups: TracesSessionGroupsReader;
    spans: TracesSpanReader;
    summary: TraceSummaryReader;
    /** Absent where no ClickHouse was composed; each tree read then refuses by name. */
    tree?: TraceService | undefined;
    logRecords: TraceLogRecordReader;
    canonicalisation: TraceCanonicalisationService;
    /** Reviewer corrections applied over a captured trace at read time. */
    editOverlay: TraceEditOverlayStore;
    changeTraceName(input: {
      tenantId: string;
      traceId: string;
      newName: string;
      changedByUserId: string;
      occurredAt: number;
    }): Promise<unknown>;
  }>;
  broadcast: TracesTrpcEmitters;
  /** The unmapped-model hint the span detail carries; read after the span is protected. */
  spanCostSuggestions: TraceSpanCostSuggestion;
  /** Evaluation's shared runs (R40), which `readEvaluationRuns` answers from. */
  evaluationRuns: Pick<
    TraceEvaluationRunsReadRepository,
    "findRunsByTraceId" | "findReadableRunsByTraceId" | "findReadableTraceEvaluations"
  >;
  /** Dates eval chips' runs from instant-eval's shared table; absent, chips stay pending. */
  explorerEvalRuns?: TraceInstantEvalRunService;
  /** Instant-eval's kept results for the drawer; absent, that read refuses by name. */
  instantEvalResults?: TraceInstantEvalResults;
  /** The AI search composer's model seam; absent, the three AI operations refuse by name. */
  models?: Pick<ModelProviderApi, "generateText" | "generateStructured">;
  presence?: PresenceApi;
  share: ShareApi;
  projects: ProjectApi;
  /**
   * The tier-effective request bounds these reads clamp and refuse by. The
   * entitlement peer resolves the caller's plan; the transport schemas only
   * carry the registry's enterprise ceiling.
   */
  requestBounds: Pick<EntitlementApi, "requestBound">;
  /** The plan the merged read asks before honouring braids; below Enterprise they pause (§9). */
  braidPlans: Pick<EntitlementApi, "getActivePlan">;
  /** The organisation's "Braids enabled" setting the merged read also asks; off pauses braids. */
  braidSettings: Pick<AuthzApi, "getOrganizationPolicy">;
  /** Owner names, the viewer's standing on an owner and the read audit (ADR-201 §5, §8). */
  braidDirectory: TraceBraidDirectory;
  /** Prices braided spans without a cost of their own for the header. */
  braidPrices: Pick<ModelProviderApi, "estimateCost">;
  /**
   * The export download door's tier-effective rate window and in-flight
   * slots. Absent on a process that serves no export door; the door then
   * refuses by name rather than exporting unbudgeted.
   */
  exportBounds: TraceExportBounds | null;
  /**
   * The door `POST /api/collector` and the OTLP receiver resolve their
   * project credential through. Optional because a REST-less process never
   * reaches it: absent members raise by name, never admit a caller.
   */
  ingestCredential?: TraceIngestCredentialService;
  /** Where a by-id miss is looked for next: the organisation's other readable projects. */
  otherProjectLookup?: TraceOtherProjectLookupService;
  /** The plan's monthly allowance both ingestion doors ask; absent, a test graph meters nothing. */
  ingestAllowance?: TraceIngestAllowanceService;
  /** Trace's fold of governance's billing fact; its pipeline folds, the OTLP door reads. */
  ingestSourceBilling?: TraceIngestSourceBillingService;
  /**
   * Where an ingested span goes. Absent on a process that composed no receiver,
   * and then the ingestion doors refuse by name rather than answering 200 to
   * data they drop.
   */
  ingestion?: TraceIngestionService;
  /** The deployment's public origin, for `platformUrl`. Optional: not every install serves REST. */
  publicBaseUrl?: string;
  /** Counts the anonymous share read per token and per IP; absent, the share read refuses. */
  shareReadLimiter?: TraceRateLimitRepository | undefined;
  /** Per-role scenario cost and latency over stored spans; absent, the derivation refuses. */
  scenarioRoleMetrics?: ScenarioRoleMetricsDerivationService | undefined;
  /** Topic clustering's reads of trace summaries; absent, both reads refuse. */
  topicClustering?: TraceTopicClusteringReadService | undefined;
  /** trace_processing's assignTopic sender; absent, a topic assignment refuses. */
  topicAssignment?: TraceTopicAssignment | undefined;
}

/** Main's cap on each known-signal list the search router's context line names. */
const KNOWN_SIGNALS_LIMIT = 20;

/**
 * The partition-pruning hint: present or absent, never undefined. Omitting the value scans every
 * weekly partition, turning 100ms reads into multi-second ones.
 */
function occurredAtHint(occurredAtMs?: number): { occurredAtMs: number } | Record<string, never> {
  return occurredAtMs !== undefined ? { occurredAtMs } : {};
}

/**
 * The free plan's 14 days. A constant, not config: both processes must read
 * the same number, no deployment ever stated it, and a core module may not
 * import the licensing contract.
 */
const TRACE_FALLBACK_VISIBILITY_DAYS = 14;

type TraceSetup = FeatureSetup<
  typeof TraceModule.dependencies,
  TraceServerConfig,
  TraceRepositories,
  TraceChannels
>;

/** What one process composes Trace's read graph over: its registry, collaborators and peers. */
type TraceReaderCompositionOptions = {
  /** The allowance both ingestion doors ask, over entitlement's usage limit. */
  ingestAllowance?: TraceIngestAllowanceService | undefined;
  /** The rows the registry chose for this process, one tier over both stores. */
  repositories: TraceRepositories;
  /** Absent on a process that composed no ClickHouse: every read refuses by name. */
  resolveClickHouseClient?: TraceClickHouseResolver | undefined;
  defaultRetentionDays?: number | undefined;
  canonicalisation: TraceCanonicalisationService;
  blobStore: TraceBlobStoreService;
  /** A test's summary store; absent, the summary is read off the trace_summaries row. */
  summaryStore?: FoldProjectionStore<TraceSummaryData> | undefined;
  projects: ProjectApi;
  modelProviders: ModelProviderApi;
  dataRetention: DataRetentionApi;
  protections: TraceViewerProtectionOptions;
  /**
   * The API-key directory the deprecated `/api/trace/*` family's own door
   * resolves a project credential through. Absent, that family's five
   * addresses raise by name rather than admitting an unauthenticated caller.
   */
  apiKeys?: Pick<ApiKeyApi, "findResolvedToken" | "markUsed"> | undefined;
  /**
   * The ingestion doors' duplicate claim. Required: the doors are mounted on
   * every process that composes Trace's REST surface, and a claim that is
   * absent rather than null would be an ingest path deciding silently.
   */
  dedup: TraceSpanDedupRepository;
  /**
   * The ceiling the INGESTION doors ask about, where it is not the viewer
   * protections' own. Narrow because one question is all they ask: whether this
   * key may create traces in its project.
   */
  ingestAuthz?: Pick<AuthzApi, "hasApiKeyPermission"> | undefined;
  /**
   * Whether a span is one a coding agent emits about itself, which the receiver
   * drops. Defaults to the coding-agent contract's pure rule; tests swap it.
   */
  ingestCodingAgents?: CodingAgentIngestFilter | undefined;
  /** LANGWATCH_DISABLE_CODING_AGENT_SPAN_FILTER, negated; absent, the filter is on, as on main. */
  codingAgentSpanFilterEnabled?: boolean | undefined;
  storedObjects: TraceAppDependencies["storedObjects"];
  /**
   * Gates the edge media hook (`release_trace_media_extraction`). Absent, the
   * ingestion doors externalise nothing, as with the flag off.
   */
  featureFlags?: FeatureFlagApi | undefined;
  presence?: TraceAppDependencies["presence"];
  share: TraceAppDependencies["share"];
  broadcast: TraceAppDependencies["broadcast"];
  /** Where a finished background discover refresh tells the tenant's tabs to refetch. */
  tenantBroadcast: Pick<PresenceApi, "publishProjectEvent">;
  commands: TraceProcessingCommands;
  /**
   * The tier-effective request bounds the read graph clamps and refuses by.
   * The entitlement peer resolves the caller's plan; the transport schemas
   * only carry the registry's enterprise ceiling.
   */
  requestBounds: TraceAppDependencies["requestBounds"];
  braidPlans: TraceAppDependencies["braidPlans"];
  braidSettings: TraceAppDependencies["braidSettings"];
  braidDirectory: TraceAppDependencies["braidDirectory"];
  /** The export door's rate window and in-flight slots, built by the app from its registry. */
  exportBounds: TraceAppDependencies["exportBounds"];
  shareReadLimiter?: TraceAppDependencies["shareReadLimiter"];
  /** The deployment's public origin, for `platformUrl`. Optional: not every install serves REST. */
  publicBaseUrl?: string;
};

/** What a composition root gives the legacy trace read: the store, and its mapping's inputs. */
type TraceLegacyReadCompositionOptions = {
  /** The registry's legacy read store (§3.3). */
  repository: TraceLegacyReadRepository;
  traceCanonicalisation: TraceCanonicalisationService;
  resolveTraceSpans?: ResolveTraceSpansFn | undefined;
  resolveTraceSpansBatch?: ResolveTraceSpansBatchFn | undefined;
  /** Restores offloaded spans from the blob store (ADR-022) where no resolver is supplied. */
  blobResolutionDeps?: BlobResolutionDeps | undefined;
  /** The tenant's retention policy; absent, the span read floors at the platform default. */
  retentionResolver?: DataRetentionApi | undefined;
  /** The floor a span type filter reads by, never throwing; absent, it reads stored_spans. */
  spanAnalyticsFloor?: SpanAnalyticsFloorFor | undefined;
};

type TraceTreeCompositionOptions = {
  resolveClient: TraceClickHouseResolver;
  /** The span tree's summary rows; the registry's `spanTree`. */
  repository: TraceProjectedReadRepository;
  modelProviders: ModelProviderApi;
  queryFieldValues: TraceQueryFieldValuesRepository;
  queryClassification?: TraceQueryClassifier;
  summaryReader?: TraceSummaryReaderRepository;
  records?: TraceRecordRepository;
  eventDerivation?: TraceEventDerivation;
  payloads: TracePayloadReaderRepository;
  fullIo: TraceFullIo;
  authorize: FoldReadAuthorizer;
};

/** The dependencies as the app holds them: the span store only behind the audited door (§8). */
type TraceAppHeldDependencies = Omit<TraceAppDependencies, "traces"> & {
  traces: Omit<TraceAppDependencies["traces"], "spans" | "tree"> & {
    tree?: Omit<TraceService, keyof TraceSpanTreeReads> | undefined;
  };
};

/** What archive, restore and erasure run on in one process (ADR-217). */
type TraceRemovalComposition = {
  commands: TraceRemovalCommandsService;
  store: TraceRemovalsStore;
  requests: TraceRepositories["erasureRequests"];
  removals: TraceRemovalService;
  erasure: TraceErasureService;
  repeats: TraceErasureRepeatService;
  failed: TraceErasureFailedService;
  job: TraceErasureJobService;
  recovery: TraceErasureRecoveryService;
  marking: TraceErasureMarkingService;
  notifications: TraceErasureNotificationService;
  alerts: TraceErasureAlertService;
  erasedWrites: TraceErasedWriteService;
};

/** Trace implements its public API and the collector's internal transport seam. */
export class TraceModule implements TraceApi, CollectorApp {
  static readonly contract = TraceApiToken;
  static readonly dependencies = {
    /**
     * The API-key directory the deprecated `/api/trace/*` family resolves its
     * own credential through: it opts out of the framework door because a
     * released SDK parses its pre-framework refusal bodies.
     */
    apiKeys: ApiKeyApi,
    authz: AuthzApi,
    dataPrivacy: DataPrivacyApi,
    dataRetention: DataRetentionApi,
    plans: EntitlementApi,
    evaluators: EvaluatorApi,
    featureFlags: FeatureFlagApi,
    modelProviders: ModelProviderApi,
    presence: PresenceApi,
    projects: ProjectApi,
    share: ShareApi,
    storedObjects: StoredObjectApi,
    users: UserApi,
    /** Sends the erasure-done email to the person who filed the request. */
    notifications: NotificationService,
  };
  /** The span pipeline's settings and the shared public origin `platformUrl` links to. */
  static readonly config = traceConfig;

  static create(setup: TraceSetup): TraceModule {
    // Refusals name the module and the role; a test that builds by hand names none.
    const role = setup.role ?? "this process";
    const { repositories, dependencies } = setup;
    const commands = TraceProcessingCommandsService.create({ role });
    const resolveClickHouseClient: TraceClickHouseResolver = (tenantId) =>
      repositories.clickhouseClients.resolve(tenantId);
    const canonicalisation = TraceCanonicalisation.create();
    const blobStore = TraceModule.composeBlobStore({
      repositories,
      channels: setup.channels,
      config: setup.config,
    });
    const { publicBaseUrl, disableCodingAgentSpanFilter } = setup.config;
    const app = new TraceModule({
      ...TraceModule.composeDependencies({
        ...dependencies,
        repositories,
        resolveClickHouseClient,
        canonicalisation,
        blobStore,
        commands,
        dedup: repositories.spanDedup,
        codingAgentSpanFilterEnabled: !disableCodingAgentSpanFilter,
        ...(publicBaseUrl === undefined ? {} : { publicBaseUrl }),
        requestBounds: dependencies.plans,
        braidPlans: dependencies.plans,
        braidSettings: dependencies.authz,
        braidDirectory: { authz: dependencies.authz, projects: dependencies.projects },
        ingestAllowance: TraceIngestAllowanceService.create({
          entitlement: dependencies.plans,
          refusals: repositories.planLimitRefusals,
        }),
        exportBounds: TraceExportBoundsService.create({
          entitlement: dependencies.plans,
          projects: dependencies.projects,
          rateLimiter: repositories.rateLimits,
          slots: repositories.exportSlots,
        }),
        presence: dependencies.presence,
        broadcast: dependencies.presence,
        tenantBroadcast: dependencies.presence,
        shareReadLimiter: repositories.rateLimits,
        protections: {
          authz: dependencies.authz,
          projects: dependencies.projects,
          plans: dependencies.plans,
          dataPrivacy: dependencies.dataPrivacy,
          fallbackVisibilityDays: TRACE_FALLBACK_VISIBILITY_DAYS,
        },
      }),
      instantEvalResults: setup.channels.instantEvalResults,
    });
    app.#processingCommands = commands;
    app.#modelSpend = setup.repositories.modelSpend;
    app.#attributeSpend = setup.repositories.attributeSpend;
    app.#attributedRollup = setup.repositories.attributedRollup;
    app.#usageCount = setup.repositories.usageCount;
    app.#candidates = setup.repositories.candidates;
    app.#ingestionCounts = TraceIngestionCountService.create({
      existence: setup.repositories.existence,
      refusals: setup.repositories.planLimitRefusals,
    });
    app.#storedContent = TraceStoredContentService.create({
      stored: setup.repositories.storedContent,
    });
    app.#agentTraffic = setup.repositories.agentTraffic;
    app.#labels = TraceLabelService.create({
      labels: setup.repositories.labels,
      retention: setup.dependencies.dataRetention,
    });
    app.#spanAnalyticsFloor = setup.repositories.spanAnalyticsFloor;
    app.#managedPromptVersionFloor = TraceManagedPromptVersionFloorService.create({
      ledger: setup.repositories.managedPromptVersionLedger,
    });
    app.#preconditionSamples = TracePreconditionSampleService.create({
      traces: app,
      evaluators: setup.dependencies.evaluators,
    });
    const { tokenizer } = setup.channels;
    setup.resources.own("Trace tokenizer", () => tokenizer.close());
    const milestones = TraceProjectMilestonesService.create({ role });
    app.#milestones = milestones;
    app.#traceMonthIds = TraceMonthIdsMigrationService.create({
      projects: setup.dependencies.projects,
      usageCount: setup.repositories.usageCount,
      milestones,
      logger: createLogger("langwatch:trace:month-trace-ids"),
    });
    app.#retention = {
      resolve: (tenantId) =>
        setup.dependencies.dataRetention.getResolvedForProject({ projectId: tenantId }),
    };
    app.#otlpTracesMaxBodyBytes = setup.config.otlpTracesMaxBodyBytes;
    app.#mediaOwnerLinks = TraceMediaOwnerLinkBackfillService.create({
      storedObjects: setup.dependencies.storedObjects,
      retention: setup.dependencies.dataRetention,
    });
    app.#collectorEvaluations = TraceCollectorEvaluationsService.create({ role });
    app.composeRemoval({ role, setup });
    const authorizeFoldRead = foldReadAuthorizer({
      authz: setup.dependencies.authz,
      codePath: FOLD_READ_CODE_PATH,
    });
    const traceAnchors = TraceAnchorService.create({
      traces: setup.repositories.analyticsProjection,
      authorize: authorizeFoldRead,
    });
    const evaluationOutcomes = TraceEvaluationOutcomeService.create({
      evaluations: setup.channels.evaluations,
      anchors: traceAnchors,
      commands,
      logger: createLogger("langwatch:trace:evaluation-outcomes"),
    });
    app.#evaluationTopics = TraceEvaluationTopicService.create({
      anchors: traceAnchors,
      assign: (input) => app.assignTopic(input),
      logger: createLogger("langwatch:trace:evaluation-topics"),
    });
    app.#evaluationOutcomesBackfill = TraceEvaluationOutcomesMigrationService.create({
      projects: setup.dependencies.projects,
      evaluations: setup.channels.evaluations,
      anchors: traceAnchors,
      commands,
      logger: createLogger("langwatch:trace:evaluation-outcomes"),
    });
    app.#processing = TraceProcessingRuntimeAdapter.create({
      role,
      tokenizer,
      peers: setup.dependencies,
      repositories: setup.repositories,
      authorizeFoldRead,
      evaluationOutcomes,
      canonicalisation,
      commands,
      spool: blobStore,
      findSummary: (lookup) => app.findSummary(lookup),
      recordTrackedEvent: ({ tenantId, body, eventId }) =>
        app.recordTrackedEvent({ project: { id: tenantId }, body, eventId }),
      broadcast: setup.dependencies.presence,
      milestones,
    });
    return app;
  }

  /**
   * ADR-022: the one blob store both halves of the spool share. The ingestion door writes an
   * over-threshold command through it and the worker's record-span command reads it back, so it
   * is built with its spool storage or the worker refuses every spooled span (langwatch-saas#1316).
   */
  static composeBlobStore({
    repositories,
    channels,
    config,
  }: {
    repositories: Pick<TraceRepositories, "eventPayloads" | "spoolObjects">;
    channels: Pick<TraceSetup["channels"], "legacySpool">;
    config: Pick<
      TraceSetup["config"],
      "objectRetentionConfirmed" | "legacySpoolRetentionConfirmed" | "otlpTracesMaxBodyBytes"
    >;
  }): TraceBlobStoreService {
    return TraceBlobStoreService.create({
      maxSpoolBytes: spoolReadCapBytes({ maxBodyBytes: config.otlpTracesMaxBodyBytes }),
      legacySpool: channels.legacySpool,
      payloads: repositories.eventPayloads,
      spoolStorage: {
        objects: repositories.spoolObjects,
        azureRetentionConfirmed: isObjectRetentionConfirmed({ config }),
      },
      logger: createLogger("langwatch:trace:blob-store"),
    });
  }

  /** Builds over an already-composed read graph, as a unit test hands one in. */
  static fromDependencies(dependencies: TraceAppDependencies): TraceModule {
    return new TraceModule(dependencies);
  }

  /** Constructs one Trace read graph from process storage and complete feature peers. */
  static composeDependencies(options: TraceReaderCompositionOptions): TraceAppDependencies {
    const resolve = options.resolveClickHouseClient;
    const ioExtractionService = TraceIOExtractionService.create(options.canonicalisation);
    const blobResolutionDeps = { blobStore: options.blobStore, ioExtractionService };
    const spanStorageRepository = options.repositories.spanStorage;
    const editOverlay = TraceEditOverlayService.create(options.repositories.editOverlay);
    const ingestSourceBilling = TraceIngestSourceBillingService.create({
      repository: options.repositories.ingestSourceBilling,
    });
    const erasedIngest = TraceErasedIngestService.create({
      removals: options.repositories.removals,
    });
    // ADR-022: media extraction first, then the whole-payload spool over 256 KB, as main ordered.
    const edgeSpool = TraceEdgeSpoolService.create({
      spool: options.blobStore,
      logger: createLogger("langwatch:traces:edge-spool"),
      featureFlags: options.featureFlags,
    });
    const payloads = options.featureFlags
      ? TraceEdgeMediaPayloadService.create({
          deps: {
            featureFlags: options.featureFlags,
            hasContentDropRules: (projectId) =>
              options.protections.dataPrivacy.dropsAnyContent({ projectId }),
            telemetry: TraceEdgeMediaTelemetryService.create(),
            store: TraceMediaStoreService.create({
              storedObjects: options.storedObjects,
              purpose: TRACE_CONTENT_MEDIA,
              retention: options.dataRetention,
            }),
          },
          logger: createLogger("langwatch:traces:edge-media-extraction"),
          next: edgeSpool,
        })
      : edgeSpool;
    const logRecords = LogRecordStorageService.create({
      repository: options.repositories.logRecords,
    });
    const read = TraceLegacyReadService.create({
      traceCanonicalisation: options.canonicalisation,
      traceRead: options.repositories.legacyRead,
      mapping: TraceModule.composeLegacyRead({
        repository: options.repositories.legacyRead,
        traceCanonicalisation: options.canonicalisation,
        retentionResolver: options.dataRetention,
        blobResolutionDeps,
        spanAnalyticsFloor: (filters) =>
          filtersReadSpanType(filters)
            ? options.repositories.spanAnalyticsFloor
                .findReplayStep()
                .then(spanAnalyticsFloorOf)
                .catch((error: unknown) => {
                  logger.warn({ error }, "span_analytics floor unreadable; reading stored_spans");
                  return UNKNOWN_SPAN_ANALYTICS_FLOOR;
                })
            : Promise.resolve(UNKNOWN_SPAN_ANALYTICS_FLOOR),
      }),
      editOverlay,
      logRecordStorage: logRecords,
      evaluationRuns: options.repositories.evaluationRuns,
    });
    const list = TraceListService.create({
      repository: options.repositories.list,
      evaluationRuns: options.repositories.evaluationRuns,
      topicNames: options.repositories.topicNames,
      facets: CLICKHOUSE_FACET_CATALOG,
      discoverUpdates: options.tenantBroadcast,
      lightFloor: async () =>
        spanAnalyticsFloorOf(await options.repositories.spanAnalyticsFloor.findReplayStep()),
    });
    const protections = TraceViewerProtectionService.create(options.protections);
    // Own-only: the records and viewer reads carry no door proof (ruling TRACE-PROOF-SHARE).
    const ownReadAuthorizer = foldReadAuthorizer({
      authz: options.protections.authz,
      codePath: FOLD_READ_CODE_PATH,
    });
    // Every role reads the summary off the trace_summaries row the worker's fold writes, as main's
    // traceSummaryStore did; a test may hand in its own store.
    const summaryStore =
      options.summaryStore ??
      TraceSummaryStore.create({
        storage: options.repositories.summaryProjection,
        defaultRetentionDays: () => options.dataRetention.getPlatformDefaultRetentionDays(),
        authorize: foldReadAuthorizer({
          authz: options.protections.authz,
          codePath: FOLD_READ_CODE_PATH,
        }),
      });
    const tree = !resolve
      ? undefined
      : TraceModule.composeTree({
          resolveClient: resolve,
          repository: options.repositories.spanTree,
          modelProviders: options.modelProviders,
          queryFieldValues: TraceReadQueryFieldValues.create(list),
          queryClassification: TraceQueryClassificationService.create({
            evaluation: TraceModule.#composeQuery().evaluation,
          }),
          summaryReader: FoldedTraceSummaryReader.create({
            store: summaryStore,
            cache: options.repositories.summaryFoldCache,
            removals: options.repositories.removals,
          }),
          records: {
            getById: async ({ projectId, traceId }) => {
              const resolved = await protections.resolve({
                projectId,
                userId: void 0,
                publiclyShared: false,
              });
              const trace = await read.findById({
                authorization: await ownReadAuthorizer({
                  projectId,
                  purpose: { kind: "operator", entry: "TraceRecords.getById" },
                }),
                projectId,
                traceId,
                protections: { ...resolved, canSeeCosts: true },
                opts: { full: true },
              });
              if (!trace) {
                throw new TraceNotFoundError(traceId);
              }
              return traceRecordSchema.parse(trace);
            },
          },
          eventDerivation: TraceEventDerivationService.create({
            spans: options.repositories.derivationSpans,
            authorize: foldReadAuthorizer({
              authz: options.protections.authz,
              codePath: FOLD_READ_CODE_PATH,
            }),
          }),
          payloads: options.repositories.eventPayloads,
          fullIo: TraceReadFullIoService.create(ioExtractionService),
          authorize: foldReadAuthorizer({
            authz: options.protections.authz,
            codePath: FOLD_READ_CODE_PATH,
          }),
        });

    return {
      traces: {
        existence: options.repositories.existence,
        erasedIngest,
        braidReads: options.repositories.braidReads,
        read,
        recent: TraceRecentReadService.create({
          summaries: options.repositories.summaryFoldCache,
          removals: options.repositories.removals,
        }),
        list,
        sessionGroups: SessionGroupsService.create({
          repository: options.repositories.sessionGroups,
        }),
        spans: SpanStorageService.create({ repository: spanStorageRepository, blobResolutionDeps }),
        summary: TraceSummaryService.create({
          repository: options.repositories.summary,
          fullResolutionDeps: { spanStorageRepository, ...blobResolutionDeps },
        }),
        tree,
        logRecords,
        canonicalisation: options.canonicalisation,
        editOverlay,
        changeTraceName: (data) => options.commands.changeTraceName(data),
      },
      spanIngest: erasedIngest.gate(options.commands),
      // The receiver the two ingestion doors share. ONE dedup claim and ONE
      // command sender across both, so a span posted to `/api/collector` and the
      // same span exported over OTLP are one record, not two.
      ingestion: TraceIngestionService.create({
        codingAgentFilter: options.ingestCodingAgents ?? {
          shouldFilterSpan: shouldFilterCodingAgentSpan,
        },
        codingAgentSpanFilterEnabled: options.codingAgentSpanFilterEnabled ?? true,
        dedup: options.dedup,
        commands: TraceComposedIngressCommand.create(options.commands),
        erasures: erasedIngest,
        payloads,
      }),
      viewer: TraceViewerReadService.create({
        read,
        protections,
        authorize: ownReadAuthorizer,
      }),
      annotationCommands: {
        add: async (input) => {
          await options.commands.addAnnotation(input);
        },
        remove: async (input) => {
          await options.commands.removeAnnotation(input);
        },
      },
      projects: options.projects,
      spanCostSuggestions: SpanCostSuggestionService.create({
        modelProviders: options.modelProviders,
      }),
      evaluationRuns: options.repositories.evaluationRuns,
      explorerEvalRuns: TraceInstantEvalRunService.create({
        runs: options.repositories.instantEvalRuns,
      }),
      models: options.modelProviders,
      braidPrices: options.modelProviders,
      storedObjects: options.storedObjects,
      ...(options.presence ? { presence: options.presence } : {}),
      share: options.share,
      broadcast: options.broadcast,
      protections,
      authorizeRead: ({ codePath, ...params }) =>
        foldReadAuthorizer({ authz: options.protections.authz, codePath })(params),
      requestBounds: options.requestBounds,
      braidPlans: options.braidPlans,
      braidSettings: options.braidSettings,
      braidDirectory: options.braidDirectory,
      exportBounds: options.exportBounds,
      shareReadLimiter: options.shareReadLimiter,
      ...(options.apiKeys
        ? {
            ingestCredential: TraceIngestCredentialService.create({
              apiKeys: options.apiKeys,
              authz: options.ingestAuthz ?? options.protections.authz,
              sourceBilling: ingestSourceBilling,
            }),
          }
        : {}),
      otherProjectLookup: TraceOtherProjectLookupService.create({
        projects: options.projects,
        authz: options.protections.authz,
        existence: options.repositories.existence,
      }),
      ...(options.ingestAllowance ? { ingestAllowance: options.ingestAllowance } : {}),
      ingestSourceBilling,
      publicBaseUrl: options.publicBaseUrl,
      scenarioRoleMetrics: ScenarioRoleMetricsDerivationService.create({
        spans: options.repositories.derivationSpans,
        spanCosts: SpanCostService.create({ modelCosts: TraceModelCostService.create() }),
      }),
      topicClustering: TraceTopicClusteringReadService.create({
        repository: options.repositories.clusteringSample,
      }),
      topicAssignment: EventingTraceTopicAssignment.create({
        sendAssignTopic: async (input) => {
          await options.commands.assignTopic(input);
        },
      }),
    };
  }

  /** The legacy trace read's mapping, with its offload resolution and retention floor. */
  static composeLegacyRead(options: TraceLegacyReadCompositionOptions): LegacyTraceMappingService {
    const { blobResolutionDeps, retentionResolver, ...mapping } = options;

    return LegacyTraceMappingService.create({
      ...mapping,
      ...(retentionResolver
        ? { retentionDays: TraceRetentionFloorService.create(retentionResolver) }
        : {}),
      resolveTraceSpans:
        mapping.resolveTraceSpans ??
        (blobResolutionDeps
          ? TraceOffloadResolutionService.create().resolverFor(blobResolutionDeps)
          : undefined),
      resolveTraceSpansBatch:
        mapping.resolveTraceSpansBatch ??
        (blobResolutionDeps
          ? TraceOffloadResolutionBatchService.create().resolverFor(blobResolutionDeps)
          : undefined),
    });
  }

  /** The trace query compiler and its in-memory mirror, over the ClickHouse facet registry. */
  static #composeQuery(): {
    translation: TraceQueryTranslationService;
    evaluation: TraceQueryEvaluationService;
  } {
    const fields = TraceQueryFieldsService.create({
      facetRegistry: ClickHouseTraceFacetRegistryRepository.create(),
    });
    const translation = TraceQueryTranslationService.create({ fields });
    const evaluation = TraceQueryEvaluationService.create({ fields, translation });
    return { translation, evaluation };
  }

  /** The trace-tree read over this process's ClickHouse and query-value boundaries. */
  static composeTree(options: TraceTreeCompositionOptions): TraceService {
    const clickhouse = ResolverTraceClickHouse.create(options.resolveClient);
    return TraceService.create({
      repository: options.repository,
      modelProviders: options.modelProviders,
      queryFieldValues: options.queryFieldValues,
      queryClassification:
        options.queryClassification ?? NullTraceQueryClassificationAdapter.create(),
      summaryReader: options.summaryReader ?? new NullTraceSummaryReader(),
      records: options.records ?? new NullTraceRecordRepository(),
      eventDerivation: options.eventDerivation ?? new NullTraceEventDerivation(),
      fullRecords: ClickHouseTraceFullRecordRepository.create(
        clickhouse,
        options.payloads,
        options.fullIo,
      ),
      authorize: options.authorize,
    });
  }

  #processing: TraceProcessingRuntimeAdapter | null = null;
  readonly #traceIdAdmission = TraceIdAdmissionService.create();
  #removal: TraceRemovalComposition | null = null;
  #milestones: TraceProjectMilestonesService | null = null;
  #traceMonthIds: TraceMonthIdsMigrationService | null = null;
  #evaluationOutcomesBackfill: TraceEvaluationOutcomesMigrationService | null = null;
  #evaluationTopics: TraceEvaluationTopicService | null = null;
  #mediaOwnerLinks: TraceMediaOwnerLinkBackfillService | null = null;
  #retention: RetentionPolicyResolver | null = null;
  #otlpTracesMaxBodyBytes = DEFAULT_OTLP_TRACES_MAX_BODY_BYTES;
  #collectorEvaluations: TraceCollectorEvaluationsService | null = null;
  #processingCommands: TraceProcessingCommandsService | null = null;
  #modelSpend: TraceModelSpendRepository | null = null;
  #attributeSpend: TraceAttributeSpendRepository | null = null;
  #attributedRollup: TraceAttributedRollupRepository | null = null;
  #usageCount: TraceUsageCountRepository | null = null;
  #candidates: TraceCandidateRepository | undefined;
  #ingestionCounts: TraceIngestionCountService | null = null;
  #storedContent: TraceStoredContentService | null = null;
  #agentTraffic: TraceAgentTrafficRepository | null = null;
  #labels: TraceLabelService | null = null;
  #spanAnalyticsFloor: SpanAnalyticsFloorRepository | null = null;
  #managedPromptVersionFloor = TraceManagedPromptVersionFloorService.create({ ledger: null });
  #preconditionSamples: TracePreconditionSampleService | null = null;

  readPreconditionSampleTraces(
    input: TracePreconditionSampleInput,
  ): Promise<(Trace & { passesPreconditions: boolean })[]> {
    if (!this.#preconditionSamples) {
      throw new TraceCapabilityUnavailableError("this process", "the precondition sample");
    }
    return this.#preconditionSamples.readSample(input);
  }

  /** trace_processing for this process's role: producers send, consumers fold and react. */
  traceProcessingPipeline(setup: {
    participation: EventingParticipation;
  }): TraceProcessingPipelineDefinition {
    if (!this.#processing) {
      throw new TraceCapabilityUnavailableError("this process", "the trace_processing pipeline");
    }
    return this.#processing.build(setup);
  }

  /** Binds trace_processing's own senders; every trace write goes through them. */
  connectTraceProcessingCommands(
    commands: EventingCommands<TraceProcessingPipelineDefinition>,
  ): void {
    this.#processingCommands?.connect(commands);
  }

  /** trace_project_milestones: the same in every role; nurturing reacts from its own side (§9). */
  projectMilestonesPipeline(): TraceProjectMilestonesDefinition {
    return buildTraceProjectMilestonesPipeline(this.#retention ?? undefined);
  }

  /** Binds the milestone senders the worker's project-metadata subscriber records through. */
  connectProjectMilestones(commands: EventingCommands<TraceProjectMilestonesDefinition>): void {
    this.#milestones?.connect(commands);
  }

  /** Archive, restore and GDPR erasure (ADR-217): one sender service, both pipelines' stores. */
  private composeRemoval({ role, setup }: { role: string; setup: TraceSetup }): void {
    const { repositories, dependencies } = setup;
    const commands = TraceRemovalCommandsService.create({ role });
    const recovery = TraceErasureRecoveryService.create({
      job: {
        eraseMarkedChunk: (marked) => this.#removalComposition().job.eraseMarkedChunk(marked),
      },
      commands,
    });
    this.#removal = {
      commands,
      store: TraceRemovalsStore.create({ removals: repositories.removals }),
      requests: repositories.erasureRequests,
      removals: TraceRemovalService.create({
        authz: dependencies.authz,
        removals: repositories.removals,
        retention: dependencies.dataRetention,
        users: dependencies.users,
        commands,
      }),
      erasure: TraceErasureService.create({
        removals: repositories.removals,
        requests: repositories.erasureRequests,
        projects: dependencies.projects,
        authz: dependencies.authz,
        users: dependencies.users,
        commands,
        recovery,
      }),
      repeats: TraceErasureRepeatService.create({
        removals: repositories.removals,
        requests: repositories.erasureRequests,
        storage: repositories.erasureStorage,
        commands,
      }),
      failed: TraceErasureFailedService.create({
        requests: repositories.erasureRequests,
        recovery,
      }),
      job: TraceErasureJobService.create({
        storage: repositories.erasureStorage,
        removals: repositories.removals,
        requests: repositories.erasureRequests,
        commands,
        storedObjects: dependencies.storedObjects,
      }),
      recovery,
      marking: TraceErasureMarkingService.create({
        removals: repositories.removals,
        requests: repositories.erasureRequests,
        commands,
      }),
      notifications: TraceErasureNotificationService.create({
        requests: repositories.erasureRequests,
        users: dependencies.users,
        mail: dependencies.notifications,
        renderer: ReactEmailMailRenderer.create(),
        publicBaseUrl: setup.config.publicBaseUrl,
      }),
      alerts: TraceErasureAlertService.create(),
      erasedWrites: TraceErasedWriteService.create({
        removals: repositories.removals,
        storage: repositories.erasureStorage,
      }),
    };
  }

  #removalComposition(): TraceRemovalComposition {
    if (!this.#removal) {
      throw new TraceCapabilityUnavailableError("this process", "trace removal");
    }
    return this.#removal;
  }

  /** trace_removal: archive and restore, the same in every role. */
  traceRemovalPipeline(): TraceRemovalPipelineDefinition {
    return buildTraceRemovalPipeline({
      store: this.#removalComposition().store,
      retention: this.#retention ?? undefined,
    });
  }

  connectTraceRemoval(commands: EventingCommands<TraceRemovalPipelineDefinition>): void {
    this.#removal?.commands.connectRemoval(commands);
  }

  /** trace_erasure: the request's record, its marks, and the worker's erase job. */
  traceErasurePipeline({
    priorEvents = refuseWithoutEventLog,
  }: { priorEvents?: PriorEventsRead | undefined } = {}): TraceErasurePipelineDefinition {
    return buildTraceErasurePipeline({ ...this.#removalComposition(), priorEvents });
  }

  connectTraceErasure(commands: EventingCommands<TraceErasurePipelineDefinition>): void {
    this.#removal?.commands.connectErasure(commands);
  }

  archiveTraces(
    input: TraceSelectionInput & { callerUserId: string },
  ): Promise<TraceArchiveResult> {
    return this.#removalComposition().removals.archiveTraces(input);
  }

  restoreTraces(
    input: TraceSelectionInput & { callerUserId: string },
  ): Promise<TraceRestoreResult> {
    return this.#removalComposition().removals.restoreTraces(input);
  }

  traceRemovalState(input: TraceRemovalStateInput): Promise<TraceRemovalStateAnswer> {
    return this.#removalComposition().removals.traceRemovalState(input);
  }

  requestTraceErasure(
    input: TraceErasureInput & { callerUserId: string },
  ): Promise<TraceErasureFiled> {
    return this.#removalComposition().erasure.requestTraceErasure(input);
  }

  listTracesByUser(input: TracesByUserInput & { callerUserId: string }): Promise<TracesByUser> {
    return this.#removalComposition().erasure.listTracesByUser(input);
  }

  requestUserErasure(
    input: UserErasureInput & { callerUserId: string },
  ): Promise<TraceErasureFiled> {
    return this.#removalComposition().erasure.requestUserErasure(input);
  }

  listErasureRequests(
    input: ErasureOrganizationInput & { callerUserId: string },
  ): Promise<ErasureRequestList> {
    return this.#removalComposition().erasure.listErasureRequests(input);
  }

  getErasureRequest(
    input: ErasureRequestInput & { callerUserId: string },
  ): Promise<ErasureRequestDetail> {
    return this.#removalComposition().erasure.getErasureRequest(input);
  }

  retryErasureRequest(
    input: ErasureRequestInput & { callerUserId: string },
  ): Promise<ErasureRetryResult> {
    return this.#removalComposition().erasure.retryErasureRequest(input);
  }

  repeatErasures(input: TraceErasureRepeatInput): Promise<TraceErasureRepeatAnswer> {
    return this.#removalComposition().repeats.repeatErasures(input);
  }

  findFailedErasures(input: { organizationId: string }): Promise<FailedTraceErasure[]> {
    return this.#removalComposition().failed.findFailedErasures(input);
  }

  retryFailedErasure(
    input: ErasureRequestInput & { callerUserId: string },
  ): Promise<ErasureRetryResult> {
    return this.#removalComposition().failed.retryFailedErasure(input);
  }

  /** Sends each project's trace ids first seen this month, for the upgrade step. */
  sendMonthTraceIds(input: TraceMonthIdsInput): Promise<TraceMonthIdsReport> {
    if (!this.#traceMonthIds) {
      throw new TraceCapabilityUnavailableError("this process", "the month trace ids migration");
    }
    return this.#traceMonthIds.sendMonthTraceIds(input);
  }

  /** Links one project's trace media stored before owner links, for the upgrade step. */
  linkUnownedTraceMedia(input: {
    tenantId: string;
    signal?: AbortSignal;
  }): Promise<TraceMediaOwnerLinkOutcome> {
    if (!this.#mediaOwnerLinks) {
      throw new TraceCapabilityUnavailableError("this process", "the trace media owner links");
    }
    return this.#mediaOwnerLinks.linkProject(input);
  }

  /** Records the last 62 days of evaluation outcomes on their traces, for the upgrade step. */
  recordEvaluationOutcomes(
    input: EvaluationOutcomesBackfillInput,
  ): Promise<EvaluationOutcomesBackfillReport> {
    if (!this.#evaluationOutcomesBackfill) {
      throw new TraceCapabilityUnavailableError("this process", "the evaluation outcomes backfill");
    }
    return this.#evaluationOutcomesBackfill.recordEvaluationOutcomes(input);
  }

  /** trace_collector_evaluations: the same in every role; evaluation reports from its side (§9). */
  collectorEvaluationsPipeline(): TraceCollectorEvaluationsDefinition {
    return buildTraceCollectorEvaluationsPipeline({
      erasedWrites: this.#removalComposition().erasedWrites,
      retention: this.#retention ?? undefined,
    });
  }

  /** Binds the sender the collector door records each body's evaluations through. */
  connectCollectorEvaluations(
    commands: EventingCommands<TraceCollectorEvaluationsDefinition>,
  ): void {
    this.#collectorEvaluations?.connect(commands);
  }

  /** trace_ingest_source_billing: folds governance's billing fact from trace's side (§9, Q82). */
  ingestSourceBillingPipeline(): TraceIngestSourceBillingPipeline {
    const billing = this.#dependencies.ingestSourceBilling;
    if (!billing) {
      throw new TraceCapabilityUnavailableError("this process", "the ingest source billing fold");
    }
    return buildTraceIngestSourceBillingPipeline({ billing });
  }

  #contentReader: TraceContentReadService;
  #readBounds: TraceReadBoundsService;
  #exportDownload: TraceExportDownloadService | null;
  #scenarioEventMedia: TraceScenarioEventMediaService;
  #legacyFilterMatching: LegacyFilterMatchingService;
  #dependencies: TraceAppHeldDependencies;
  #spanReads: TraceBraidAuditedSpanReadService;
  #explorerEvals: TraceInstantEvalRunService | null;
  #aiQuery: TraceAiQueryService | null;
  #searchRouter: TraceSearchRouterService | null;
  #sharedRead: TraceSharedReadService | null;
  #braidPause: TraceBraidPauseService;
  #braidDetail: TraceBraidDetailService;
  #braidPreview: TraceBraidPreviewService;
  #braidedTotals: TraceBraidedTotalsService;
  #drawer: TraceDrawerReadService;
  #transcriptRead: TraceTranscriptReadService;
  #exportProgress: TraceExportProgressService;
  #tenantUpdates: TraceTenantUpdateStreamService;
  #queryTranslation: TraceQueryTranslationService;
  #queryEvaluation: TraceQueryEvaluationService;
  private constructor(dependencies: TraceAppDependencies) {
    this.#dependencies = dependencies;
    const query = TraceModule.#composeQuery();
    this.#queryTranslation = query.translation;
    this.#queryEvaluation = query.evaluation;
    this.#transcriptRead = TraceTranscriptReadService.create();
    this.#tenantUpdates = TraceTenantUpdateStreamService.create({
      emitters: dependencies.broadcast,
    });
    this.#exportProgress = TraceExportProgressService.create({ updates: this.#tenantUpdates });
    const { authorizeRead } = dependencies;
    this.#braidPause = TraceBraidPauseService.create({
      plans: dependencies.braidPlans,
      settings: dependencies.braidSettings,
      logger,
    });
    this.#braidDetail = TraceBraidDetailService.create({ directory: dependencies.braidDirectory });
    // The one holder of the span store and the braid reads: each returns an owner's span, or
    // totals and counts of them, audited (ADR-201 §8).
    this.#spanReads = TraceBraidAuditedSpanReadService.create({
      spans: dependencies.traces.spans,
      tree: dependencies.traces.tree,
      braids: dependencies.traces.braidReads,
      audit: this.#braidDetail,
    });
    this.#braidedTotals = TraceBraidedTotalsService.create({
      reads: this.#spanReads.braidReads,
      prices: dependencies.braidPrices,
    });
    this.#drawer = TraceDrawerReadService.create({
      reads: this,
      braids: this.#braidDetail,
      totals: this.#braidedTotals,
      mappers: traceReadMapperPorts,
    });
    this.#braidPreview = TraceBraidPreviewService.create({
      reads: this.#spanReads.braidReads,
      readerSpans: async (read) =>
        (await this.readSpanSummaries(read)).map(mapLegacySpanSummaryToTreeNode),
      braids: dependencies.braidDirectory.authz,
    });
    this.#sharedRead =
      dependencies.protections && dependencies.shareReadLimiter && authorizeRead
        ? TraceSharedReadService.create({
            reads: this,
            // A share link shows only the project's own spans (ADR-201 §5).
            authorize: async (params) =>
              withoutSpanBraids(
                await authorizeRead({ ...params, codePath: "api/routers/sharedTrace" }),
              ),
            share: dependencies.share,
            projects: dependencies.projects,
            protections: dependencies.protections,
            rateLimiter: dependencies.shareReadLimiter,
            mappers: traceReadMapperPorts,
          })
        : null;
    this.#explorerEvals = dependencies.explorerEvalRuns ?? null;
    const ai = dependencies.models
      ? TraceAiQueryService.create({ models: dependencies.models, facets: this })
      : null;
    this.#aiQuery = ai;
    this.#searchRouter = ai
      ? TraceSearchRouterService.create({
          buildFilter: (input) => ai.generateTraceAction(input),
          buildQuestion: (input) => ai.generateInstantEvalQuestion(input),
          routeWithModel: (input) => ai.generateSearchRoute(input),
          listKnownSignals: (input) => this.#listKnownSignals(input),
          // Main counted langwatch.trace_search.routes; the Prometheus name is pending a ruling.
          recordDecision: () => {},
        })
      : null;
    this.#contentReader = TraceContentReadService.create(dependencies.traces.read);
    this.#scenarioEventMedia = TraceScenarioEventMediaService.create(dependencies.storedObjects);
    this.#legacyFilterMatching = LegacyFilterMatchingService.create({
      preconditionTraceData: PreconditionTraceDataService.create(),
    });
    this.#readBounds = TraceReadBoundsService.create({
      entitlement: dependencies.requestBounds,
      projects: dependencies.projects,
    });
    this.#exportDownload =
      dependencies.protections && dependencies.exportBounds && dependencies.presence
        ? TraceExportDownloadService.create({
            exports: TraceExportService.create({
              traceService: dependencies.traces.read,
              compileFilter: ({ request, protections }) =>
                this.compileExplorerTraceFilter({
                  query: request.query ?? "",
                  tenantId: request.projectId,
                  timeRange: { from: request.startDate, to: request.endDate },
                  protections,
                  ...(request.traceIds ? { traceIds: request.traceIds } : {}),
                }),
              authorizeOwnRead: ({ projectId }) =>
                this.#authorizeOwnRead({
                  projectId,
                  codePath: "api/routers/export",
                  route: "TraceApi.downloadTraceExport",
                }),
            }),
            protections: dependencies.protections,
            bounds: dependencies.exportBounds,
            presence: dependencies.presence,
          })
        : null;
  }

  /**
   * The runs a query's `eval` chips claim, checked against the project
   * through instant-eval's shared run table. A claim the project did not
   * record stays pending, and the read answers what the rest selects.
   */
  async findExplorerEvalRuns(input: {
    projectId: string;
    evalRuns?: Readonly<Record<string, InstantEvalRunReference>>;
  }): Promise<readonly ResolvedInstantEvalRun[]> {
    const references = Object.values(input.evalRuns ?? {});
    if (references.length === 0 || !this.#explorerEvals) return [];

    return this.#explorerEvals.findRegisteredRuns({
      projectId: input.projectId,
      references,
    });
  }

  /** A sentence to a trace query, on the project's `traces.ai_search` model. */
  aiQuery(input: {
    projectId: string;
    authorization: Authorization;
    protections: Protections;
    prompt: string;
    timeRange: { from: number; to: number };
  }): Promise<AiQueryResult> {
    return this.#ai().generateTraceQueryFromPrompt(input);
  }

  /** A sentence to an applied query or a new lens. */
  aiAction(input: {
    projectId: string;
    authorization: Authorization;
    protections: Protections;
    prompt: string;
    timeRange: { from: number; to: number };
  }): Promise<AiActionResult> {
    return this.#ai().generateTraceAction(input);
  }

  /** Enter on a sentence: a filter, a judgement, a phrase or the assistant. */
  routeSearch(
    input: RouteSearchInput & { authorization: Authorization; protections: Protections },
  ): Promise<RouteSearchResult> {
    if (!this.#searchRouter) throw new TraceAiQueryUnavailableError();
    return this.#searchRouter.route(input);
  }

  #ai(): TraceAiQueryService {
    if (!this.#aiQuery) throw new TraceAiQueryUnavailableError();
    return this.#aiQuery;
  }

  /** Evaluator and event names in the window; a slow facet costs one list, never the search. */
  async #listKnownSignals({
    authorization,
    timeRange,
  }: {
    authorization: Authorization;
    timeRange: { from: number; to: number };
  }): Promise<KnownProjectSignals> {
    const [evaluators, events] = await Promise.allSettled(
      ["evaluator", "event"].map((facetKey) =>
        this.readFacetValues({
          authorization,
          timeRange,
          facetKey,
          limit: KNOWN_SIGNALS_LIMIT,
          offset: 0,
        }),
      ),
    );
    const names = (settled?: PromiseSettledResult<FacetValuesResult>): string[] =>
      settled?.status === "fulfilled" ? settled.value.values.map((entry) => entry.value) : [];
    return { evaluators: names(evaluators), events: names(events) };
  }

  extractInlineMediaFromEvent(input: {
    event: unknown;
    projectId: string;
    ownerKind: "scenario_run";
    ownerId: string;
    purpose: "scenario_event";
  }): Promise<{ rewrittenEvent: unknown; refs: readonly { id: string }[] }> {
    return this.#scenarioEventMedia.extractInlineMediaFromEvent(input);
  }

  downloadTraceExport(input: TraceExportDownloadInput): Promise<TraceExportDownload> {
    if (!this.#exportDownload) {
      throw new Error(
        "The trace export download asked for its reader, protections, budget, and Presence progress peer, but this process composed Trace without all of them",
      );
    }

    return this.#exportDownload.download(input);
  }

  resolveTraceSettleSettings(input: TraceIngestWaitInput): Promise<TraceSettleSettings> {
    return this.#getTree().resolveTraceSettleSettings(input);
  }

  formatSpansDigest(input: { spans: Span[] }): Promise<string> {
    return formatSpansDigest(input.spans);
  }

  async renderReadableTrace(input: { trace: Trace; maxTokens: number }): Promise<string> {
    return formatSpansDigestBounded({
      spans: input.trace.spans,
      maxTokens: input.maxTokens,
    }).text;
  }

  async renderThreadTranscript(input: {
    threadKey: string;
    traces: readonly Trace[];
    view: ConversationView;
    maxTokens?: number;
  }): Promise<string> {
    // The text alone: the renderer writes its own omitted-turn marker into the
    // transcript, so a cut leaves no second signal for a caller to read.
    return renderThreadConversation(input).text;
  }

  async renderTraceMessages(input: {
    trace: Trace;
    side: TraceMessagesSide;
  }): Promise<string | null> {
    const messages = extractLlmMessagesForTrace({
      trace: input.trace,
      spans: input.trace.spans ?? [],
    });
    if (!messages) return null;
    if (input.side === "input") return JSON.stringify(messages.input);
    if (input.side === "output") return JSON.stringify(messages.output);
    return JSON.stringify(messages);
  }

  async getSpanAnalyticsFloor(): Promise<SpanAnalyticsFloor> {
    const records = this.#spanAnalyticsFloor ? await this.#spanAnalyticsFloor.findReplayStep() : [];
    return spanAnalyticsFloorOf(records);
  }

  getManagedPromptVersionFloor(): Promise<TraceManagedPromptVersionFloor> {
    return this.#managedPromptVersionFloor.getFloor();
  }

  async renderSpanMessages(input: {
    trace: Trace;
    spanId: string;
  }): Promise<TraceRenderedSpanMessages> {
    const span = (input.trace.spans ?? []).find((candidate) => candidate.span_id === input.spanId);
    if (!span) return { isSpanPresent: false, json: null };
    const messages = extractLlmMessagesForSpan({ span });
    const isEmpty = messages.input.length === 0 && messages.output.length === 0;
    return { isSpanPresent: true, json: isEmpty ? null : JSON.stringify(messages) };
  }

  async renderTraceJson(input: { trace: Trace }): Promise<string> {
    return JSON.stringify(input.trace);
  }

  async recordCapturedSpan(input: RecordCapturedSpanInput): Promise<void> {
    const parsed = recordCapturedSpanInputSchema.parse(input);
    this.#traceIdAdmission.assertNamesATrace({
      traceId: parsed.span.trace_id,
      entry: "module_api",
      projectId: parsed.projectId,
    });
    const ingest = this.#dependencies.spanIngest;
    if (!ingest) {
      throw new TraceIngestionUnavailableError();
    }
    await ingest.recordSpan({
      tenantId: parsed.projectId,
      span: TraceCollectorSpanService.convertSpanToOtlp(parsed.span),
      resource: TraceCollectorSpanService.buildResource({
        reservedTraceMetadata: { user_id: parsed.userId },
        customMetadata: parsed.customMetadata,
      }),
      instrumentationScope: null,
      occurredAt: parsed.occurredAt,
    });
  }

  async recordSpan(input: RecordSpanCommandData): Promise<void> {
    this.#traceIdAdmission.assertNamesATrace({
      traceId: input.span.traceId,
      entry: "module_api",
      projectId: input.tenantId,
    });
    const ingest = this.#dependencies.spanIngest;
    if (!ingest) {
      throw new TraceIngestionUnavailableError();
    }
    await ingest.recordSpan(input);
  }

  findNormalizedSpansByTraceId(input: {
    authorization: Authorization;
    traceId: string;
    limit?: number;
  }): Promise<NormalizedSpan[]> {
    return this.#spanReads.read("getNormalizedSpansByTraceId", input);
  }

  getEvaluationSpans(
    input: traceContractModule.EvaluationTraceReadInput,
  ): Promise<EvaluationTraceSpan[]> {
    return this.#getTree().getEvaluationSpans(input);
  }

  getEvaluationEvents(
    input: traceContractModule.EvaluationTraceReadInput,
  ): Promise<EvaluationTraceEvent[]> {
    return this.#getTree().getEvaluationEvents(input);
  }

  getEvaluationMatchSpans(
    input: traceContractModule.EvaluationTraceReadInput,
  ): Promise<traceContractModule.TraceMatchSpans> {
    return this.#getTree().getEvaluationMatchSpans(input);
  }

  async listTraces(input: TraceListTracesInput): Promise<TracesForProjectResult> {
    const pageSize = await this.#boundedPageSize({
      projectId: input.query.projectId,
      pageSize: input.query.pageSize,
      // A page with spans is buffered whole (an api pod OOM), so every spans read takes its bound.
      refuseAbove: input.options?.includeSpans
        ? "tracesWithSpansPageSizeMax"
        : input.options?.refuseAbove,
    });

    return this.#contentReader.listTraces({
      ...input,
      authorization: await this.#authorizeContentRead({
        projectId: input.query.projectId,
        route: "TraceApi.listTraces",
      }),
      query: {
        ...input.query,
        ...withheldEndDate({ query: input.query, protections: input.protections }),
        ...(pageSize === undefined ? {} : { pageSize }),
      },
    });
  }
  /** The tRPC reads and every spans read refuse above their plan bound; others clamp. */
  async #boundedPageSize({
    projectId,
    pageSize,
    refuseAbove,
  }: {
    projectId: string;
    pageSize: number | undefined;
    refuseAbove: traceContractModule.TracePageSizeBound | undefined;
  }): Promise<number | undefined> {
    if (refuseAbove === "tracesWithSpansPageSizeMax") {
      return this.#readBounds.spansPageSize({ projectId, pageSize });
    }
    if (pageSize === undefined) return undefined;
    if (refuseAbove === undefined) return this.#readBounds.clampPageSize(projectId, pageSize);
    await this.#readBounds.assertPageSizeWithinBound({ projectId, pageSize, bound: refuseAbove });

    return pageSize;
  }
  async listTraceSummaries(input: {
    query: TraceSummaryListQuery;
    options?: TraceSummaryListOptions;
  }): Promise<TraceSummaryPage> {
    const pageSize =
      input.query.pageSize === undefined
        ? undefined
        : await this.#readBounds.clampPageSize(input.query.projectId, input.query.pageSize);
    return this.#contentReader.listTraceSummaries({
      ...input,
      query: { ...input.query, ...(pageSize === undefined ? {} : { pageSize }) },
    });
  }
  async findTrace(input: TraceFindTraceInput): Promise<Trace | undefined> {
    return this.#findTraceById(input);
  }

  async #findTraceById(input: TraceFindTraceInput): Promise<TraceByIdRead | undefined> {
    return this.#contentReader.findTrace({
      ...input,
      authorization: await this.#authorizeContentRead({
        projectId: input.projectId,
        route: "TraceApi.findTrace",
      }),
    });
  }
  async getTraceForViewer(input: {
    projectId: string;
    traceId: string;
    withEditOverlay?: boolean;
    viewerUserId: string;
  }): Promise<Trace> {
    const protections = await this.resolveViewerProtections({
      projectId: input.projectId,
      userId: input.viewerUserId,
    });
    const trace = await this.findTrace({
      projectId: input.projectId,
      traceId: input.traceId,
      protections,
      withEditOverlay: input.withEditOverlay,
    });
    if (!trace) throw new TraceNotFoundError(input.traceId);
    refuseWithheldTrace({ trace, protections });
    return trace;
  }

  streamTenantUpdates(input: {
    projectId: string;
    eventName: "trace_updated" | "discover_updated";
    signal?: AbortSignal;
  }): AsyncGenerator<unknown> {
    return this.#tenantUpdates.watch(input);
  }

  async readConversationContextForViewer(input: {
    projectId: string;
    conversationId: string;
    viewerUserId: string;
    authorization: Authorization;
    /** The member whose conversation this is, on an aggregate: its turns and its policy. */
    tenantId?: string | undefined;
  }): Promise<TracesConversationContext> {
    const authorization = narrowAuthorizationOrNotFound({
      authorization: input.authorization,
      tenantId: input.tenantId,
      notFound: () => new TraceNotFoundError(input.conversationId),
    });
    const protections = await this.resolveViewerProtections({
      projectId: input.projectId,
      userId: input.viewerUserId,
      authorization,
    });
    // Window: conversation membership is timeless; cap at 1y to keep
    // partition pruning effective.
    const now = nowInstant().epochMilliseconds;
    const timeRange = { from: now - 365 * 24 * 60 * 60 * 1000, to: now };
    const filterWhere = {
      sql: "Attributes['gen_ai.conversation.id'] = {threadConversationId:String}",
      params: { threadConversationId: input.conversationId },
    };
    const page = traceListPageSchema.parse(
      await this.readTraceList({
        authorization,
        timeRange,
        sort: { columnId: "time", direction: "asc" },
        page: 1,
        pageSize: 200,
        filterWhere,
        visibilityCutoffMs: protections.visibilityCutoffMs,
        withholding: traceWithholdingOf(protections),
      }),
    );
    const turns = page.items.map((t) =>
      toConversationContextTurn({
        trace: t,
        protections,
        contentPrivacy: traceReadMapperPorts.contentPrivacy,
      }),
    );

    return {
      conversationId: input.conversationId,
      turns,
      total: turns.length,
    };
  }

  previewBraid(input: {
    ownerAuthorization: Authorization;
    readerAuthorization: Authorization;
    where?: string | undefined;
    fromMs: number;
    braidId?: string | undefined;
  }): Promise<BraidPreview> {
    return this.#braidPreview.preview(input);
  }

  readBraidAttributeKeys(input: { authorization: Authorization }): Promise<BraidAttributeKeys> {
    return this.#braidPreview.attributeKeys(input);
  }

  async readBraidActivity(input: {
    projectId: string;
    authorization: Authorization;
    braidIds: readonly string[];
  }): Promise<BraidActivity> {
    // A paused braid counts nothing on the reader's page (ADR-201 §9).
    const authorization = await this.#braidPause.honoured({ authorization: input.authorization });
    return this.#braidPreview.activity({ ...input, authorization });
  }

  readBraidTestTrace(input: {
    ownerAuthorization: Authorization;
    readerAuthorization: Authorization;
    where?: string | undefined;
    fromMs: number;
    traceId: string;
    braidId?: string | undefined;
  }): Promise<BraidTestTrace> {
    return this.#braidPreview.testTrace(input);
  }

  async readSpanDetailForViewer(input: {
    projectId: string;
    authorization: Authorization;
    traceId: string;
    spanId: string;
    ownerProjectId?: string | undefined;
    occurredAtMs?: number;
    viewerUserId: string;
    tenantId?: string | undefined;
  }): Promise<SpanDetail> {
    const authorization = await this.authorizationForTrace({
      authorization: input.authorization,
      traceId: input.traceId,
      tenantId: input.tenantId,
    });
    const selected = selectedSpanOwnerOf({ authorization, ownerProjectId: input.ownerProjectId });
    const braidOwner = selected.kind === "braid" ? selected.ownerProjectId : undefined;
    // A braided span: its owner's policy, the viewer's standing on the owner (ADR-201 §5).
    const resolved = await this.resolveViewerProtections({
      projectId: braidOwner ?? input.projectId,
      userId: input.viewerUserId,
    });
    const protections =
      braidOwner === undefined
        ? resolved
        : ownerAudienceNamed({
            protections: resolved,
            ownerName: await this.#braidDetail.ownerName({ ownerProjectId: braidOwner }),
          });
    await this.assertTraceNotWithheld({
      authorization,
      traceId: input.traceId,
      ...(input.occurredAtMs === undefined ? {} : { occurredAtMs: input.occurredAtMs }),
      protections,
    });
    const { span, events: rawEvents } = await this.#spanReads.readSpanWithEvents({
      authorization,
      traceId: input.traceId,
      spanId: input.spanId,
      ownerProjectId: input.ownerProjectId,
      visibilityCutoffMs: protections.visibilityCutoffMs,
      ...occurredAtHint(input.occurredAtMs),
    });

    if (!span) throw new SpanNotFoundError(input.spanId);

    // Coding-agent spans store their content in the trace's OTLP LOGS, not on
    // the span row — join it on here, BEFORE protections, so it goes through
    // the same redaction pass as any other span content.
    let targetSpan = span;
    // The owner's logs and pricing are not braided: a braided span shows as stored.
    if (braidOwner === undefined && this.isCodingAgentShapedSpan(span)) {
      const needsSiblingRefs =
        typeof (span.params as Record<string, unknown> | null)?.request_id === "string";
      const [logRows, summaryRows] = await Promise.all([
        this.readTraceLogRecords({
          projectId: input.projectId,
          traceId: input.traceId,
          occurredAtMs: input.occurredAtMs,
        }),
        needsSiblingRefs
          ? this.readSpanSummaries({
              authorization,
              traceId: input.traceId,
              occurredAtMs: input.occurredAtMs,
            })
          : Promise.resolve([]),
      ]);
      targetSpan = this.enrichSpanFromCodingAgentLogs({
        span,
        modelCallRefs: this.mapCodingAgentSummaryRows(summaryRows),
        logRows,
      });
    }

    const redactions = buildSpanContentRedactions(
      [targetSpan],
      protections,
      traceReadMapperPorts.spanProtection,
    );
    const protectedSpan = traceReadMapperPorts.spanProtection.applySpanProtections({
      span: targetSpan,
      protections,
      redactions,
    });
    const spanDetail = mapSpanToDetail(
      protectedSpan,
      rawEvents.map((e) => ({
        name: e.event_type,
        timeUnixMs:
          typeof e.timestamps.started_at === "number"
            ? e.timestamps.started_at
            : parseInt(String(e.timestamps.started_at), 10),
        attributes: traceReadMapperPorts.spanProtection.redactObject(
          Object.fromEntries([
            ...e.event_details.map((d): [string, unknown] => [d.key, d.value]),
            ...e.metrics.map((m): [string, unknown] => [m.key, m.value]),
          ]),
          redactions,
        ),
      })),
      traceReadMapperPorts.spanDisplay,
    );

    if (braidOwner === undefined) {
      spanDetail.costSuggestion = await this.#dependencies.spanCostSuggestions.derive({
        projectId: input.projectId,
        model: spanDetail.model ?? null,
        cost: spanDetail.metrics?.cost,
        promptTokens: spanDetail.metrics?.promptTokens,
        completionTokens: spanDetail.metrics?.completionTokens,
      });
    }

    const redactedDetail = redactSpanDetail({
      detail: spanDetail,
      protections,
      contentPrivacy: traceReadMapperPorts.contentPrivacy,
    });
    const detailParams = spanDetail.params as Record<string, unknown> | null;
    redactedDetail.contentPrivacy = buildContentPrivacy(
      protections,
      readDroppedFromParams(detailParams, traceReadMapperPorts.contentPrivacy),
    );
    redactedDetail.piiAnalysisIncomplete = readPiiIncompleteFromParams(
      detailParams,
      traceReadMapperPorts.contentPrivacy,
    );
    redactedDetail.truncatedAttributes = findTruncatedAttributesInParams(detailParams);
    redactedDetail.restrictedAttributes = protections.restrictedAttributes ?? null;
    if (braidOwner !== undefined) {
      redactedDetail.braid = await this.#braidDetail.describe({
        readerProjectId: input.projectId,
        ownerProjectId: braidOwner,
        viewerUserId: input.viewerUserId,
        spanStartedAtMs: span.timestamps.started_at,
        verifiedMarks: verifiedMarksOf({ params: span.params }),
      });
    }

    return redactedDetail;
  }

  /** `GET /api/traces/facets`: the discovery payload, or one field's paged values. */
  async readTraceFacetsForApiKey(input: {
    projectId: string;
    query: TraceFacetsQuery;
    principal: PrincipalRef | null;
    authorization: Authorization;
  }): Promise<TraceFacetsAnswer> {
    const { field, prefix, limit, offset, startDate, endDate } = input.query;
    // One clock read for both ends, so the default window is exactly one day.
    const now = nowInstant().epochMilliseconds;
    const timeRange = {
      from: startDate === undefined ? now - FACETS_DAY_MS : facetWindowBound(startDate),
      to: endDate === undefined ? now : facetWindowBound(endDate),
    };
    const protections = await this.resolveApiKeyProtections({
      projectId: input.projectId,
      principal: input.principal,
      authorization: input.authorization,
    });
    if (field === undefined) {
      return discoverResultSchema.parse(
        TraceFacetValuesService.withholdFacetTopValues({
          result: await this.readDiscover({ authorization: input.authorization, timeRange }),
          protections,
        }),
      );
    }
    const facetKey = this.#dependencies.traces.list.resolveFacetKey({ field, protections });
    const result = await this.readFacetValues({
      authorization: input.authorization,
      timeRange: TraceFacetValuesService.visibleWindow({ timeRange, facetKey, protections }),
      facetKey,
      limit,
      offset,
      ...(prefix === undefined ? {} : { prefix }),
    });
    return traceFacetValuesResponseSchema.parse({
      values: result.values,
      total: result.totalDistinct,
      hasMore: offset + result.values.length < result.totalDistinct,
    });
  }

  /** No `query` at all is the vocabulary read; a `query`, empty included, asks for counts. */
  async readDiscoverForQuery(input: {
    projectId: string;
    timeRange: { from: number; to: number; live?: boolean };
    query?: string | null;
    evalRuns?: Readonly<Record<string, InstantEvalRunReference>>;
    authorization: Authorization;
    protections?: Protections;
  }): Promise<DiscoverResult> {
    if (input.query === null || input.query === undefined) {
      const discovered = await this.readDiscover({
        authorization: input.authorization,
        timeRange: input.timeRange,
      });
      return input.protections
        ? TraceFacetValuesService.withholdFacetTopValues({
            result: discovered,
            protections: input.protections,
          })
        : discovered;
    }
    return this.readFilteredFacets({
      projectId: input.projectId,
      authorization: input.authorization,
      timeRange: input.timeRange,
      query: input.query,
      ...(input.protections ? { protections: input.protections } : {}),
      evalRuns: await this.findExplorerEvalRuns({
        projectId: input.projectId,
        evalRuns: input.evalRuns,
      }),
    });
  }

  /** Trimmed first, so the event always carries a canonical name. */
  async renameTrace(
    input: { projectId: string; traceId: string; newName: string },
    by: { id: string },
  ): Promise<{ traceId: string; newName: string }> {
    const trimmed = input.newName.trim();
    const parsed = changeTraceNameInputSchema.safeParse({ newName: trimmed });
    if (!parsed.success) {
      throw new ValidationError(
        `Trace name must be between ${TRACE_NAME_MIN_LENGTH} and ${TRACE_NAME_MAX_LENGTH} characters after trimming`,
        {
          meta: {
            field: "newName",
            minLength: TRACE_NAME_MIN_LENGTH,
            maxLength: TRACE_NAME_MAX_LENGTH,
            receivedLength: trimmed.length,
            fieldErrors: parsed.error.flatten().fieldErrors,
          },
        },
      );
    }
    await this.changeTraceName(
      { projectId: input.projectId, traceId: input.traceId, newName: parsed.data.newName },
      by,
    );
    return { traceId: input.traceId, newName: parsed.data.newName };
  }

  async getPromptStudioSpan(input: {
    projectId: string;
    spanId: string;
    viewerUserId: string;
    /** A link naming the trace reads through the proof narrowed to its member (ADR-177 F). */
    trace?: {
      authorization: Authorization;
      traceId: string;
      tenantId?: string;
      occurredAtMs?: number;
    };
  }): Promise<unknown> {
    if (input.trace !== undefined) {
      const { authorization, protections } = await this.#readTraceMember({
        ...input.trace,
        projectId: input.projectId,
        viewerUserId: input.viewerUserId,
      });
      const spans = await this.#spanReads.read("findStoredSpansByTraceId", {
        authorization,
        traceId: input.trace.traceId,
        ...occurredAtHint(input.trace.occurredAtMs),
      });
      const span = derivePromptStudioSpan({
        rows: spans.map(promptStudioRowFromStoredSpan),
        spanId: input.spanId,
        protections,
      });
      if (!span) throw new SpanNotFoundError(input.spanId);
      return span;
    }
    const protections = await this.resolveViewerProtections({
      projectId: input.projectId,
      userId: input.viewerUserId,
    });
    const span = await this.findPromptStudioSpan({
      projectId: input.projectId,
      spanId: input.spanId,
      protections,
    });
    if (!span) throw new SpanNotFoundError(input.spanId);
    return span;
  }

  /**
   * The trace with nothing hidden, to look up in it what a correction hides from its reader. Text
   * of it is stored only where the saver was shown a placeholder or read a value without its
   * system message, and never answered.
   */
  private readUnprotectedTrace(input: { projectId: string; traceId: string }) {
    return this.findTrace({
      projectId: input.projectId,
      traceId: input.traceId,
      protections: { canSeeCosts: true, canSeeCapturedInput: true, canSeeCapturedOutput: true },
    });
  }

  /**
   * The viewer's protections, whether the trace sits past their visibility window, and the captured
   * text hidden from them, whose copies in a correction are hidden too.
   */
  private async viewerOverlayView(input: {
    projectId: string;
    authorization: Authorization;
    traceId: string;
    viewerUserId: string;
  }) {
    const protections = await this.resolveViewerProtections({
      projectId: input.projectId,
      userId: input.viewerUserId,
    });
    const isWindowRedacted = await this.isTraceWindowRedacted({
      authorization: input.authorization,
      traceId: input.traceId,
      visibilityCutoffMs: protections.visibilityCutoffMs,
    });
    // Which spans are tool calls matters only while tool calls are hidden from this viewer.
    const toolCalls = hiddenCategoryAudience({ protections, category: "tools" }).hidden
      ? traceToolCallFacts({
          spans: await this.readOrderedSpansForTrace({
            projectId: input.projectId,
            traceId: input.traceId,
            protections,
          }),
        })
      : void 0;
    const hidesText =
      protections.canSeeCapturedInput !== true || protections.canSeeCapturedOutput !== true;
    const captured = hidesText ? await this.readUnprotectedTrace(input) : void 0;
    const capturedText = captured ? collectTraceRedactions(captured, protections) : void 0;
    return { protections, isWindowRedacted, toolCalls, capturedText };
  }

  async readTraceEditOverlayForViewer(input: {
    projectId: string;
    authorization: Authorization;
    traceId: string;
    viewerUserId: string;
  }): Promise<{ overlay: TraceEditOverlayDto | null }> {
    const overlay = await this.findTraceEditOverlay({
      projectId: input.projectId,
      traceId: input.traceId,
    });
    if (!overlay) return { overlay: null };
    const view = await this.viewerOverlayView(input);
    return {
      overlay: { ...overlay, patch: redactPatchForViewer({ patch: overlay.patch, ...view }) },
    };
  }

  /**
   * Whether a first correction has nothing to put back: it holds no placeholder, and no attributes
   * or metadata its saver reads without system messages.
   */
  async #isStoredAsSent(input: {
    projectId: string;
    patch: TraceEditOverlayPatch;
    viewerUserId: string;
  }): Promise<boolean> {
    const { projectId, patch, viewerUserId } = input;
    if (holdsPlaceholder(patch)) return false;
    if (!correctsUnheldAttributes({ incoming: patch, stored: null })) return true;
    const protections = await this.resolveViewerProtections({ projectId, userId: viewerUserId });
    return !hiddenCategoryAudience({ protections, category: "system" }).hidden;
  }

  /** A first correction with nothing to put back is stored, and answered, as sent. */
  async saveTraceEditOverlayAsViewer(input: {
    projectId: string;
    traceId: string;
    patch: TraceEditOverlayPatch;
    viewerUserId: string;
  }): Promise<TraceEditOverlayDto> {
    if (namesSpanTwice({ patch: input.patch })) {
      throw new ValidationError("A trace correction can name each span only once.");
    }
    const target = { projectId: input.projectId, traceId: input.traceId };
    const { editOverlay } = this.#dependencies.traces;
    const { overlay: stored, asRead, isUnreadable } = await editOverlay.readStored(target);
    const write = { ...target, userId: input.viewerUserId, asRead };
    if (asRead === null && (await this.#isStoredAsSent(input))) {
      return editOverlay.upsert({ ...write, patch: input.patch });
    }
    // `annotations:update` carries no trace proof: main reads the summary own-only.
    const authorization = await this.#authorizeOwnRead({
      projectId: input.projectId,
      codePath: "api/routers/traceEditOverlay",
      route: "traceEditOverlay.upsert",
    });
    const view = await this.viewerOverlayView({ ...input, authorization });
    if (isUnreadable) refuseReplacingUnreadable(view);
    const { protections } = view;
    const edits = { incoming: input.patch, stored: stored?.patch };
    const mayDropSystem =
      hiddenCategoryAudience({ protections, category: "system" }).hidden &&
      correctsUnheldAttributes(edits);
    const captured = mayDropSystem ? await this.readUnprotectedTrace(target) : null;
    const incoming = captured
      ? restoreCapturedSystemMessages({ ...edits, original: captured, protections })
      : input.patch;
    const patch = restoreWithheldEdits({ ...edits, incoming, ...view });
    const original =
      captured ?? (holdsPlaceholder(patch) ? await this.readUnprotectedTrace(target) : null);
    const resolved = withPlaceholdersResolved({
      patch,
      stored: stored?.patch,
      shown: stored ? redactPatchForViewer({ patch: stored.patch, ...view }) : null,
      original,
      hiddenAttributes: view.protections.hiddenAttributes,
      toolsHidden: view.toolCalls !== undefined,
    });
    // Emptiness is decided after everything withheld was put back: left with nothing, the trace
    // returns to uncorrected, as restoring the last deleted span asks. That is a delete too.
    if (stored && !patchHasAnyEdit(resolved)) {
      refuseDeleteOverHidden({ stored: stored.patch, ...view });
      await editOverlay.deleteAsRead({ projectId: input.projectId, overlay: stored });
      return { ...stored, patch: resolved };
    }
    const next = withHiddenTextKept({ next: resolved, stored: stored?.patch, view });
    const saved = await editOverlay.upsert({ ...write, patch: next });
    return { ...saved, patch: redactPatchForViewer({ patch: saved.patch, ...view }) };
  }

  /**
   * Removes the correction as it was checked; refused while any of it is hidden from the viewer,
   * or may be, when it can't be read.
   */
  async deleteTraceEditOverlayAsViewer(input: {
    projectId: string;
    traceId: string;
    viewerUserId: string;
  }): Promise<void> {
    const { projectId, traceId } = input;
    const { editOverlay } = this.#dependencies.traces;
    const { overlay: stored, asRead } = await editOverlay.readStored({ projectId, traceId });
    if (asRead === null) return;
    const authorization = await this.#authorizeOwnRead({
      projectId,
      codePath: "api/routers/traceEditOverlay",
      route: "traceEditOverlay.delete",
    });
    const view = await this.viewerOverlayView({ ...input, authorization });
    if (stored) refuseDeleteOverHidden({ stored: stored.patch, ...view });
    else refuseReplacingUnreadable(view);
    await editOverlay.deleteAsRead({ projectId, overlay: { traceId, updatedAt: asRead } });
  }

  async readTracesWithSpans({
    allowsRecentCopy,
    ...input
  }: TraceReadTracesWithSpansInput): Promise<Trace[]> {
    const { projectId, traceIds, protections } = input;
    await this.#readBounds.assertIdsWithinBound(projectId, traceIds);
    const authorization = await this.#authorizeContentRead({
      projectId,
      route: "TraceApi.readTracesWithSpans",
    });
    const read = (how: Pick<typeof input, "occurredAt"> & { onPreviewKept?: () => void }) =>
      this.#contentReader.readTracesWithSpans({
        ...input,
        occurredAt: how.occurredAt,
        authorization,
        ...(how.onPreviewKept ? { onPreviewKept: how.onPreviewKept } : {}),
      });

    const { recent } = this.#dependencies.traces;
    const [traceId] = traceIds;
    // An edited view or a caller's own time bound is not what a copy holds.
    const asksWholeTrace = traceIds.length === 1 && !input.withEditOverlay && !input.occurredAt;
    if (!allowsRecentCopy || !recent || !traceId || !asksWholeTrace) return read(input);
    return recent.readTrace({
      projectId,
      traceId,
      protections,
      read,
    });
  }

  async readTracesWithSpansPreview(input: TraceReadTracesWithSpansPreviewInput): Promise<Trace[]> {
    await this.#readBounds.assertIdsWithinBound(input.projectId, input.traceIds);

    return this.#contentReader.readTracesWithSpansPreview({
      ...input,
      authorization: await this.#authorizeContentRead({
        projectId: input.projectId,
        route: "TraceApi.readTracesWithSpansPreview",
      }),
    });
  }
  async readOrderedSpansForTrace(input: TraceReadOrderedSpansInput): Promise<Span[]> {
    return this.#contentReader.readOrderedSpansForTrace({
      ...input,
      authorization: await this.#authorizeContentRead({
        projectId: input.projectId,
        route: "TraceApi.readOrderedSpansForTrace",
      }),
    });
  }
  async readThreadTraces(input: TraceReadThreadTracesInput): Promise<Trace[]> {
    return this.#contentReader.readThreadTraces({
      ...input,
      authorization: await this.#authorizeContentRead({
        projectId: input.projectId,
        route: "TraceApi.readThreadTraces",
      }),
    });
  }
  async readThreadsTraces(input: TraceReadThreadsTracesInput): Promise<Trace[]> {
    await this.#readBounds.assertIdsWithinBound(input.projectId, input.threadIds);

    return this.#contentReader.readThreadsTraces({
      ...input,
      authorization: await this.#authorizeContentRead({
        projectId: input.projectId,
        route: "TraceApi.readThreadsTraces",
      }),
    });
  }
  async readThreadsTraceIds(input: TraceReadThreadsTraceIdsInput): Promise<ThreadTraceIds[]> {
    await this.#readBounds.assertIdsWithinBound(input.projectId, input.threadIds);

    return this.#contentReader.readThreadsTraceIds({
      ...input,
      authorization: await this.#authorizeContentRead({
        projectId: input.projectId,
        route: "TraceApi.readThreadsTraceIds",
      }),
    });
  }
  async readSampleTraces(input: TraceReadSampleTracesInput): Promise<Trace[]> {
    const pageSize = await this.#readBounds.clampPageSize(input.query.projectId, input.pageSize);

    return this.#contentReader.readSampleTraces({
      ...input,
      pageSize,
      authorization: await this.#authorizeContentRead({
        projectId: input.query.projectId,
        route: "TraceApi.readSampleTraces",
      }),
    });
  }
  readForViewer(input: TraceViewerReadInput): Promise<Trace[]> {
    if (!this.#dependencies.viewer) throw new Error("Trace viewer service is unavailable");
    return this.#dependencies.viewer.readForViewer(input);
  }

  resolveViewerProtections(input: {
    projectId: string;
    userId: string | null;
    authorization?: Authorization;
  }): Promise<Protections> {
    if (!this.#dependencies.protections)
      throw new Error("Trace protections service is unavailable");
    return this.#dependencies.protections.resolve({
      projectId: input.projectId,
      userId: input.userId ?? void 0,
      publiclyShared: false,
      ...(input.authorization ? { authorization: input.authorization } : {}),
    });
  }

  resolveApiKeyProtections(input: {
    projectId: string;
    principal: PrincipalRef | null;
    authorization?: Authorization;
  }): Promise<Protections> {
    if (!this.#dependencies.protections)
      throw new Error("Trace protections service is unavailable");
    return this.#dependencies.protections.resolveForApiKey(input);
  }

  setTraceLabels(input: SetTraceLabelsInput): Promise<void> {
    if (!this.#labels) throw new TraceCapabilityUnavailableError("this process", "trace labels");
    return this.#labels.setTraceLabels(input);
  }

  findTraceLabels(input: { projectId: string; traceId: string }): Promise<TracePlatformLabel[]> {
    if (!this.#labels) throw new TraceCapabilityUnavailableError("this process", "trace labels");
    return this.#labels.findTraceLabels(input);
  }

  resolveAdminProtections(input: { projectId: string }): Promise<Protections> {
    if (!this.#dependencies.protections)
      throw new Error("Trace protections service is unavailable");
    return this.#dependencies.protections.resolveAsAdmins(input);
  }

  async hideRestrictedContent<Content extends TraceOutgoingContent>(input: {
    projectId: string;
    contents: readonly Content[];
    marker: TraceOutgoingMarker;
  }): Promise<Content[]> {
    const { projectId, contents, marker } = input;
    if (contents.length === 0) return [];
    const protections = await this.resolveViewerProtections({
      projectId,
      userId: null,
    });
    return contents.map((content) => redactOutgoingContent({ content, protections, marker }));
  }

  /** A credential's read of another project: an access token is capped at its own project. */
  #publicProtectionsElsewhere(input: {
    projectId: string;
    principal: PrincipalRef | null;
  }): Promise<Protections> {
    if (!this.#dependencies.protections)
      throw new Error("Trace protections service is unavailable");
    return this.#dependencies.protections.resolveForApiKey({
      projectId: input.projectId,
      principal: input.principal,
      readsAsPerson: false,
    });
  }

  /**
   * The export download door's budget. Raises rather than exporting
   * unbudgeted when this process composed no export bounds, and a method
   * because the door reads it through the operations-only proxy.
   */
  exportBounds(): TraceExportBounds {
    const bounds = this.#dependencies.exportBounds;
    if (!bounds) {
      throw new Error(
        "The trace export download asked for its budget, and this process composed Trace without the export bounds it is counted through",
      );
    }

    return bounds;
  }

  countUsage(input: { projectIds: readonly string[]; since?: number }): Promise<TraceUsageCount> {
    return this.#dependencies.traces.existence.countUsage(input);
  }

  classifyClaudeCall(input: ClassifyClaudeCallInput): ClassifyClaudeCallResult {
    return this.#dependencies.traces.canonicalisation.classifyClaudeCall(input);
  }

  deriveClaudeResponseContent(
    input: DeriveClaudeResponseContentInput,
  ): DeriveClaudeResponseContentResult {
    return this.#dependencies.traces.canonicalisation.deriveClaudeResponseContent(input);
  }

  canonicalizeLogRecord(input: CanonicalizeLogRecordInput): CanonicalizeLogRecordResult {
    return this.#dependencies.traces.canonicalisation.canonicalizeLogRecord(input);
  }

  canonicalizeSpanAttributes(
    input: CanonicalizeSpanAttributesInput,
  ): CanonicalizeSpanAttributesResult {
    return this.#dependencies.traces.canonicalisation.canonicalizeSpanAttributes(input);
  }

  extractLogRecordIO(input: LogRecordReceivedEventData): {
    input: string | null;
    output: string | null;
    outputDeclared: boolean;
    truncated: boolean;
  } {
    const io = TraceLogRecordIOService.create(this.#dependencies.traces.canonicalisation).extractIO(
      input,
    );
    const preview = (value: string | null): string | null =>
      value === null ? null : utf8Preview(value, IO_PREVIEW_BYTES);
    const previewInput = preview(io.input);
    const previewOutput = preview(io.output);
    return {
      input: previewInput,
      output: previewOutput,
      outputDeclared: io.outputDeclared === true,
      truncated: previewInput !== io.input || previewOutput !== io.output,
    };
  }

  async recordLogContributions(input: readonly LogTraceContribution[]): Promise<void> {
    await this.#commandsOrRefuse().recordLogContributions([...input]);
  }

  async recordMetricCorrelations(
    input: readonly RecordMetricCorrelationCommandData[],
  ): Promise<void> {
    await this.#commandsOrRefuse().recordMetricCorrelations([...input]);
  }

  #commandsOrRefuse(): TraceProcessingCommandsService {
    if (!this.#processingCommands) {
      throw new TraceCapabilityUnavailableError("this process", "the trace_processing pipeline");
    }
    return this.#processingCommands;
  }

  async assignTopic(input: AssignTopicCommandData): Promise<void> {
    return this.#composed("topicAssignment", "A topic assignment").assignTopic(input);
  }

  async assignEvaluationTopic(input: AssignEvaluationTopicInput): Promise<void> {
    if (!this.#evaluationTopics) throw new Error("An evaluation topic reached Trace uncomposed");
    return this.#evaluationTopics.assign(input);
  }

  async deriveScenarioRoleMetrics(input: ScenarioRoleMetricsInput): Promise<ScenarioRoleMetrics> {
    return this.#composed("scenarioRoleMetrics", "A scenario role metrics derivation").derive(
      input,
    );
  }

  matchesFilterQuery(input: {
    query: string;
    foldState: TraceSummaryData;
    evaluations: TraceQueryEvaluationRun[] | null;
    events: DerivedTraceEvent[] | null;
    spans?: traceContractModule.TraceQuerySpanRow[] | null;
  }): boolean {
    return this.#queryEvaluation.traceMatchesQuery(input.query, {
      summary: input.foldState,
      evaluations: input.evaluations,
      events: input.events,
      spans: input.spans ?? null,
    });
  }

  matchesTraceFilters(input: {
    filters: Readonly<Record<string, unknown>>;
    foldState: TraceSummaryData;
    events: DerivedTraceEvent[] | null;
  }): boolean {
    return this.#legacyFilterMatching.matchesTraceFilters(input);
  }

  async readTopicClusteringCounts(input: {
    projectId: string;
  }): Promise<TraceTopicClusteringCounts> {
    return this.#composed("topicClustering", "A topic clustering read").readCounts(input);
  }

  async readTopicClusteringPage(
    input: TraceTopicClusteringPageInput,
  ): Promise<TraceTopicClusteringPage> {
    return this.#composed("topicClustering", "A topic clustering read").readPage(input);
  }

  async readTopicLabelCounts(input: TraceTopicLabelCountsInput): Promise<TraceTopicLabelCounts> {
    return this.#composed("topicClustering", "A topic label count").readLabelCounts(input);
  }

  async readTopicAssignmentPage(
    input: TraceTopicAssignmentPageInput,
  ): Promise<TraceTopicAssignmentPage> {
    return this.#composed("topicClustering", "A topic assignment read").readAssignmentPage(input);
  }

  async readConversationPresence(input: {
    projectId: string;
    occurredSinceMs: number;
    occurredBeforeMs: number;
  }): Promise<TraceConversationPresence> {
    return this.#composed(
      "topicClustering",
      "A conversation presence read",
    ).readConversationPresence(input);
  }

  #composed<K extends "scenarioRoleMetrics" | "topicClustering" | "topicAssignment">(
    key: K,
    capability: string,
  ): NonNullable<TraceAppHeldDependencies[K]> {
    const composed = this.#dependencies[key];
    if (!composed) {
      throw new Error(`${capability} reached Trace, but this process composed Trace without it`);
    }

    return composed;
  }

  findExistingTraceIds(input: {
    projectId: string;
    traceIds: readonly string[];
  }): Promise<string[]> {
    return this.#dependencies.traces.existence.findExistingTraceIds(input);
  }

  async listTraceCandidates(input: TraceCandidatePageInput): Promise<TraceCandidate[]> {
    return this.#candidateRead().findPage(input);
  }

  async countTraceCandidates(input: TraceCandidateRange): Promise<number> {
    return this.#candidateRead().count(input);
  }

  async findTraceCandidateSample(input: TraceCandidateSampleInput): Promise<TraceCandidate[]> {
    return this.#candidateRead().findSample(input);
  }

  async findThumbsDownTraceIds(input: ThumbsDownTracesInput): Promise<string[]> {
    return this.#candidateRead().findThumbsDown(input);
  }

  #candidateRead(): TraceCandidateRepository {
    if (!this.#candidates) {
      throw new TraceCapabilityUnavailableError("this process", "the stored trace listing");
    }
    return this.#candidates;
  }

  countLateTraces(input: LateTraceCountInput): Promise<number[]> {
    return this.#dependencies.traces.existence.countLateTraces(input);
  }

  findLateArrivals(input: LateArrivalsInput): Promise<LateArrival[]> {
    return this.#dependencies.traces.existence.findLateArrivals(input);
  }

  findProjectsHoldingRemovedTraces(input: { projectIds: readonly string[] }): Promise<string[]> {
    return this.#dependencies.traces.existence.findProjectsHoldingRemovedTraces(input);
  }

  async findErasedTraceIds({
    projectId,
    traceIds,
    strict,
    throwOnFailure,
  }: ErasedTraceIdsInput): Promise<string[]> {
    const { erasedIngest } = this.#dependencies.traces;
    const lookup = { tenantId: projectId, traceIds };
    if (strict) return [...(await erasedIngest.confirmedErasedTraceIds(lookup))];
    return [...(await erasedIngest.currentErasedTraceIds({ ...lookup, throwOnFailure }))];
  }

  findTraceCosts(input: {
    projectId: string;
    traceIds: readonly string[];
    occurredAt: { from: number; to: number };
  }): Promise<TraceCost[]> {
    return this.#dependencies.traces.existence.findTraceCosts(input);
  }

  async findTraceHeadlines(input: TraceHeadlinesInput): Promise<TraceHeadline[]> {
    return this.#dependencies.traces.existence.findTraceHeadlines(
      traceHeadlinesInputSchema.parse(input),
    );
  }

  loadTraces(input: {
    userId: string;
    projectId: string;
    traceIds: readonly string[];
  }): Promise<readonly Trace[]> {
    return this.readForViewer(input);
  }

  /**
   * A suggestion is withheld when it would change a value hidden from its author, or show them text
   * the stored correction hides.
   */
  async writeSuggestion(input: {
    projectId: string;
    traceId: string;
    target: TraceSuggestionTarget;
    text: string;
    userId: string;
  }): Promise<TraceSuggestionOutcome> {
    const first = await this.#writeSuggestionAsChecked(input);
    return first.outcome === "changed" ? this.#writeSuggestionAsChecked(input) : first;
  }

  /** Checked as {@link writeSuggestion} checks a first suggestion, for one it never stores. */
  isSuggestionTextWithheld(input: {
    projectId: string;
    traceId: string;
    target: TraceSuggestionTarget;
    text: string;
    userId: string;
  }): Promise<boolean> {
    const route = "TraceApi.isSuggestionTextWithheld";
    return this.#withholdsSuggestion({
      ...input,
      stored: void 0,
      isUnreadable: false,
      authorView: () => this.#suggestionAuthorView({ ...input, route }),
    });
  }

  /** Writes only over the correction the check read; `changed` when it was saved again since. */
  async #writeSuggestionAsChecked(input: {
    projectId: string;
    traceId: string;
    target: TraceSuggestionTarget;
    text: string;
    userId: string;
  }): Promise<TraceSuggestionOutcome> {
    const { projectId, traceId } = input;
    const { editOverlay } = this.#dependencies.traces;
    const { overlay, asRead, isUnreadable } = await editOverlay.readStored({ projectId, traceId });
    // Loaded once for both checks, and not at all for a first suggestion with nothing to hide.
    let loaded: Promise<TraceEditView> | undefined;
    const route = "TraceApi.writeSuggestion";
    const authorView = () => (loaded ??= this.#suggestionAuthorView({ ...input, route }));
    const stored = overlay?.patch;
    if (await this.#withholdsSuggestion({ ...input, stored, isUnreadable, authorView })) {
      return { outcome: "withheld" };
    }
    try {
      await this.#storeSuggestion({ ...input, asRead, authorView });
    } catch (error) {
      if (error instanceof TraceEditChangedMeanwhileError) return { outcome: "changed" };
      if (error instanceof TraceEditHiddenValueUnclearError) return { outcome: "withheld" };
      throw error;
    }
    return { outcome: "written" };
  }

  async #suggestionAuthorView(input: {
    projectId: string;
    traceId: string;
    userId: string;
    route: string;
  }): Promise<TraceEditView> {
    const { projectId, traceId, userId, route } = input;
    const authorization = await this.#authorizeOwnRead({
      projectId,
      codePath: "api/routers/annotation",
      route,
    });
    return this.viewerOverlayView({ projectId, traceId, viewerUserId: userId, authorization });
  }

  async #storeSuggestion(input: {
    projectId: string;
    traceId: string;
    target: TraceSuggestionTarget;
    text: string;
    userId: string;
    asRead: Instant | null;
    authorView: () => Promise<TraceEditView>;
  }): Promise<void> {
    const { projectId, traceId, target, text, userId, asRead, authorView } = input;
    const withdrawn = text.length === 0;
    const check: TraceEditCheck = async ({ stored, next }) =>
      refuseShowingHiddenText({ next, stored, view: await authorView() });
    if (target.kind === "span") {
      const span = { projectId, traceId, spanId: target.spanId, userId, asRead, check };
      if (withdrawn) {
        await this.#dependencies.traces.editOverlay.removeSpanFieldEdit({
          ...span,
          field: target.field,
        });
      } else {
        await this.#dependencies.traces.editOverlay.mergeSpanFieldEdit({
          ...span,
          field: target.field,
          text,
        });
      }
      return;
    }

    const trace = { projectId, traceId, field: target.field, userId, asRead, check };
    if (withdrawn) {
      await this.#dependencies.traces.editOverlay.removeTraceIOEdit(trace);
    } else {
      await this.#dependencies.traces.editOverlay.mergeTraceIOEdit({
        ...trace,
        value: text,
      });
    }
  }

  /** Resolves the author's view when the suggestion needs it. */
  async #withholdsSuggestion(input: {
    target: TraceSuggestionTarget;
    text: string;
    stored: TraceEditOverlayPatch | undefined;
    isUnreadable: boolean;
    authorView: () => Promise<TraceEditView>;
  }): Promise<boolean> {
    const { target, text, stored, isUnreadable, authorView } = input;
    const isFirst = !isUnreadable && correctedContentAt({ patch: stored, target }) === undefined;
    if (isFirst && !holdsPlaceholderText(text)) return false;
    const view = await authorView();
    if (isUnreadable && findHiddenFields(view).length > 0) return true;
    return isSuggestionWithheld({ stored, target, text, ...view });
  }

  recordAnnotation(input: TraceAnnotationMarker): Promise<void> {
    if (!this.#dependencies.annotationCommands) {
      return Promise.reject(new Error("Trace annotation commands are unavailable"));
    }
    return this.#dependencies.annotationCommands.add(input);
  }

  removeAnnotation(input: TraceAnnotationMarker): Promise<void> {
    if (!this.#dependencies.annotationCommands) {
      return Promise.reject(new Error("Trace annotation commands are unavailable"));
    }
    return this.#dependencies.annotationCommands.remove(input);
  }

  // Collaborators handed to a process port as VALUES: the coding-agent log
  // join reads the trace's logs itself and canonicalises per span, so it
  // takes these three as objects, not call results. Exposed rather than
  // wrapped since the join's port type is declared by the transport, and
  // an application importing its own transport would invert the layout.

  /** The trace-log read the coding-agent join issues for itself. */
  getLogsByTraceId({
    tenantId,
    traceId,
    occurredAtMs,
    limit,
  }: {
    tenantId: string;
    traceId: string;
    occurredAtMs?: number;
    limit?: number;
  }): Promise<TraceLogRecordReadRow[]> {
    return this.readTraceLogRecords({
      projectId: tenantId,
      traceId,
      occurredAtMs,
      limit,
    });
  }

  /** The canonicaliser the coding-agent join runs over joined span content. */
  isCodingAgentShapedSpan(span: Span): boolean {
    return isCodingAgentShapedSpan(span);
  }

  /** The reader's own spans get their coding-agent log content; a braided span shows as stored. */
  async enrichSpansFromCodingAgentLogs(input: {
    projectId: string;
    traceId: string;
    spans: OwnedSpan[];
    occurredAtMs?: number;
  }): Promise<OwnedSpan[]> {
    const own = input.spans.filter((span) => span.ownerProjectId === undefined);
    if (own.length === input.spans.length) return this.#enrichOwnSpans(input);
    // The enrichment maps one span to one, so the own spans go back into their places.
    const enriched: OwnedSpan[] = await this.#enrichOwnSpans({ ...input, spans: own });
    let next = 0;
    return input.spans.map((span) =>
      span.ownerProjectId === undefined ? (enriched[next++] ?? span) : span,
    );
  }

  #enrichOwnSpans(input: {
    projectId: string;
    traceId: string;
    spans: Span[];
    occurredAtMs?: number;
  }): Promise<Span[]> {
    return ClaudeCodeLogEnrichmentService.create({
      logRecords: this.#dependencies.traces.logRecords,
      logger,
      traceCanonicalisation: this.#dependencies.traces.canonicalisation,
    }).enrichCodingAgentSpansFromLogs({
      tenantId: input.projectId,
      traceId: input.traceId,
      spans: input.spans,
      ...(input.occurredAtMs !== undefined ? { occurredAtMs: input.occurredAtMs } : {}),
    });
  }

  enrichSpanFromCodingAgentLogs(input: {
    span: Span;
    modelCallRefs: ClaudeSpanRef[];
    logRows: TraceLogRecordReadRow[];
  }): Span {
    return enrichSingleSpanWithClaudeLogContent({
      span: input.span,
      modelCallRefs: input.modelCallRefs,
      logRows: input.logRows,
      traceCanonicalisation: this.#dependencies.traces.canonicalisation,
    });
  }

  mapCodingAgentSummaryRows(rows: SpanSummaryRow[]): ClaudeSpanRef[] {
    return mapSummaryRowsToClaudeRefs(rows);
  }

  // Legacy content reads live on the cohesive content service.

  /** The evaluator verdicts on a page of traces, keyed by trace id. */
  async readEvaluations(
    input:
      | { projectId: string; traceIds: string[]; protections: unknown }
      | {
          projectId: string;
          traceId: string;
          tenantId?: string | undefined;
          authorization: Authorization;
          viewerUserId: string;
        },
  ): Promise<Record<string, Evaluation[]>> {
    if ("authorization" in input) {
      const { tenantId, authorization, protections } = await this.#readTraceMember(input);
      if (tenantId === undefined) return {};
      const byTrace = mapTraceEvaluationsToLegacyEvaluations(
        await this.#dependencies.evaluationRuns.findReadableTraceEvaluations({
          authorization,
          traceIds: [input.traceId],
        }),
      );
      return {
        [input.traceId]: gateEvaluations({
          evaluations: byTrace[input.traceId] ?? [],
          protections,
        }),
      };
    }
    await this.#readBounds.assertIdsWithinBound(input.projectId, input.traceIds);

    return this.#dependencies.traces.read.getEvaluationsMultiple(
      input.projectId,
      input.traceIds,
      input.protections,
    );
  }

  /** Topic and subtopic counts for the filtered window. */
  readTopicCounts(input: TraceLegacyFilterInput): Promise<TopicCountsResult> {
    return this.#dependencies.traces.read.getTopicCounts(input);
  }

  /** The distinct customer ids and labels in the filtered window. */
  readCustomersAndLabels(input: TraceLegacyFilterInput): Promise<CustomersAndLabelsResult> {
    return this.#dependencies.traces.read.getCustomersAndLabels(input);
  }

  /** Span names, metadata keys and evaluator names the project has produced. */
  readFieldNames(input: {
    projectId: string;
    startDate: number;
    endDate: number;
  }): Promise<DistinctFieldNamesResult> {
    return this.#dependencies.traces.read.getDistinctFieldNames(
      input.projectId,
      input.startDate,
      input.endDate,
    );
  }

  /** The trace query language's free-text filter, compiled to a ClickHouse WHERE fragment. */
  translateTraceFilter(input: {
    query: string;
    tenantId: string;
    timeRange: { from: number; to: number };
    evalRuns?: readonly ResolvedInstantEvalRun[];
    /** The viewer's; under any content protection free text skips captured I/O. */
    protections?: Protections;
  }): { sql: string; params: Record<string, unknown> } | null {
    const { protections } = input;
    const attributes = protections && {
      protections,
      contentPrivacy: traceReadMapperPorts.contentPrivacy,
      derivedPrefixes: traceDerivedAttrPrefixes,
    };
    return this.#queryTranslation.translateFilter({
      queryText: input.query,
      timeRange: input.timeRange,
      ...(input.evalRuns ? { evalRuns: input.evalRuns } : {}),
      ...(attributes
        ? {
            searchContent: canSearchCapturedContent(attributes.protections),
            isHiddenAttribute: hiddenAttributeKeyMatcher(attributes),
            isHiddenEventAttribute: hiddenAttributeKeyMatcher({
              ...attributes,
              isEventAttribute: true,
            }),
          }
        : {}),
    });
  }

  translateLegacyFilters(input: {
    filters: Readonly<Record<string, unknown>>;
    window?: { startDate?: number; endDate?: number };
    fenced?: boolean;
    spanAnalyticsFloor?: SpanAnalyticsFloor | null;
  }): GenerateFilterConditionsResult {
    return translateLegacyFilters(input);
  }

  /** The filter compiled against the LangWatchQL trace view, for a statement a caller runs. */
  compileLangWatchQLTraceFilter(input: { filter: string }): LangWatchQLTraceFilter {
    return compileLangWatchQLTraceFilter(input);
  }

  compileLangWatchQLTraceConditions(input: { filter: string }): LangWatchQLTraceConditions {
    return compileLangWatchQLTraceConditions(input);
  }

  translateLegacyFiltersToQuery(input: {
    filters: Readonly<Record<string, unknown>>;
  }): LegacyFiltersQuery {
    return translateLegacyFiltersToQuery(input);
  }

  /** Both must pass the gate the in-memory matcher runs first, else it fails closed on one. */
  sameTraceFilterTree(input: { left: string; right: string }): boolean {
    const passesGate = (queryText: string): boolean => {
      try {
        return (
          this.#queryTranslation.translateFilter({ queryText, timeRange: { from: 0, to: 0 } }) !==
          null
        );
      } catch {
        return false;
      }
    };
    return passesGate(input.left) && passesGate(input.right) && sameTraceFilterTree(input);
  }

  /**
   * The Explorer's own filter: the query compiled, hidden origins left out
   * unless the query (or `originNamed`) names one. `dateField` refuses a
   * span/event clause on the `updated` axis rather than dropping rows silently.
   */
  async compileExplorerTraceFilter(input: {
    query: string;
    tenantId: string;
    timeRange: { from: number; to: number };
    evalRuns?: readonly ResolvedInstantEvalRun[];
    originNamed?: boolean;
    dateField?: TraceDateField;
    protections?: Protections;
    traceIds?: readonly string[];
  }): Promise<{ sql: string; params: Record<string, unknown> }> {
    const compiled = this.translateTraceFilter(input);

    if (input.dateField === "updated" && compiled?.sql.includes("stored_spans")) {
      throw new FilterParseError(
        "A span, event or free-text clause matches spans by when they started, and dateField " +
          '"updated" selects traces by when they were last modified — the two together would ' +
          "drop traces silently. Filter on trace-level fields instead, or pull on the occurred axis.",
      );
    }

    const hiddenOrigins = input.originNamed
      ? []
      : await this.#explorerHiddenOrigins({ projectId: input.tenantId, query: input.query });

    return andFilterConditions([
      ...(compiled ? [compiled] : []),
      ...findHiddenOriginConditions({
        hiddenOrigins,
        timeRange: input.timeRange,
        ...(input.dateField ? { dateField: input.dateField } : {}),
        ...(input.traceIds ? { traceIds: input.traceIds } : {}),
      }),
    ]);
  }

  /** Langy's turns are the owner's own traffic in a personal project, so it hides nothing. */
  async #explorerHiddenOrigins(input: { projectId: string; query: string }): Promise<string[]> {
    const project = await this.#dependencies.projects.findById(input.projectId);

    return explorerHiddenOrigins(input.query, { personalProject: project?.isPersonal === true });
  }

  /** The trace ids a filter selects, newest first and capped. */
  async findTraceIdsForFilter(input: {
    projectId: string;
    authorization: Authorization;
    filter: string;
    window: { from: number; to: number };
    limit: number;
  }): Promise<readonly string[]> {
    const refs = await this.#dependencies.traces.list.getTraceRefs({
      authorization: input.authorization,
      timeRange: input.window,
      filterWhere: await this.compileExplorerTraceFilter({
        query: input.filter,
        tenantId: input.projectId,
        timeRange: input.window,
        protections: await this.#protectionsOfProof({
          projectId: input.projectId,
          authorization: input.authorization,
        }),
      }),
      limit: input.limit,
    });

    return refs.map((ref) => ref.traceId);
  }

  /** The protections of whoever holds the proof; a system or internal read is unprotected. */
  async #protectionsOfProof(input: {
    projectId: string;
    authorization: Authorization;
  }): Promise<Protections | undefined> {
    const { principal } = input.authorization;
    if (principal.type === "user") {
      return this.resolveViewerProtections({
        projectId: input.projectId,
        userId: principal.id,
        authorization: input.authorization,
      });
    }
    if (principal.type === "apiKey") {
      return this.resolveApiKeyProtections({ projectId: input.projectId, principal });
    }
    return undefined;
  }

  /** The query's positive bare-word terms, for a content (log-body) search. */
  extractTraceFreeTextTerms(query: string): string[] {
    return extractFreeTextTerms(query);
  }

  /** One LLM span reshaped for the prompt studio, or null when it is not one. */
  findPromptStudioSpan(input: {
    projectId: string;
    spanId: string;
    protections: unknown;
  }): Promise<PromptStudioSpanResult | null> {
    return this.#dependencies.traces.read.findSpanForPromptStudio(input);
  }

  // -------------------------------------------------------------------------
  // The explorer's list, facet and session reads
  // -------------------------------------------------------------------------

  /** One page of the trace grid. */
  readTraceList(params: TraceListReadParams): Promise<TraceListPage> {
    return this.#dependencies.traces.list.getList(params);
  }

  /** One Sessions lens page through the viewer's protections; coding-agent fills `codingAgent`. */
  async readSessionGroups(
    input: TraceSessionGroupsInput & { protections: Protections; authorization: Authorization },
  ): Promise<TracesSessionsPage> {
    const { protections } = input;
    const filterWhere = await this.compileExplorerTraceFilter({
      query: input.query ?? "",
      tenantId: input.projectId,
      timeRange: input.timeRange,
      protections,
      evalRuns: await this.findExplorerEvalRuns({
        projectId: input.projectId,
        evalRuns: input.evalRuns,
      }),
    });
    const result = await this.#dependencies.traces.sessionGroups.getSessionGroups({
      authorization: input.authorization,
      timeRange: clampToWithheld({
        timeRange: input.timeRange,
        withholding: traceWithholdingOf(protections),
      }),
      sort: input.sort,
      pageSize: input.pageSize,
      cursor: input.cursor,
      filterWhere,
      contentTerms: contentSearchTermsForViewer({
        terms: this.extractTraceFreeTextTerms(input.query ?? ""),
        protections,
      }),
      visibilityCutoffMs: protections.visibilityCutoffMs,
    });

    return {
      ...result,
      sessions: gateSessionCost({
        sessions: result.sessions.map((session) =>
          redactV2Content(session, protections, traceReadMapperPorts.contentPrivacy),
        ),
        protections,
      }),
    };
  }

  /**
   * The sidebar's facets under the active query: counted in the window the list
   * reads, each exempt from its own terms, the hidden origins out of all but
   * origin's own, uncached so a count answers the table's predicate (ADR-139).
   */
  async readFilteredFacets(input: {
    projectId: string;
    timeRange: { from: number; to: number; live?: boolean };
    query: string;
    evalRuns?: readonly ResolvedInstantEvalRun[];
    authorization: Authorization;
    protections?: Protections;
  }): Promise<DiscoverResult> {
    const filterFor = createFacetFilterResolver({
      queryText: input.query,
      compile: (text) =>
        this.translateTraceFilter({
          query: text,
          tenantId: input.projectId,
          timeRange: input.timeRange,
          ...(input.evalRuns ? { evalRuns: input.evalRuns } : {}),
          ...(input.protections ? { protections: input.protections } : {}),
        }) ?? undefined,
      hide: explorerOriginExclusion({
        hiddenOrigins: await this.#explorerHiddenOrigins({
          projectId: input.projectId,
          query: input.query,
        }),
        timeRange: input.timeRange,
      }),
    });

    const facets = await this.#dependencies.traces.list.getFacets({
      authorization: input.authorization,
      // Withheld traces stay out of the counts as they stay out of the list.
      timeRange: clampToWithheld({
        timeRange: input.timeRange,
        withholding: input.protections ? traceWithholdingOf(input.protections) : undefined,
      }),
      filterFor,
      // Everything `filterFor` reads besides the proof and the window.
      filterKey: JSON.stringify([
        input.projectId,
        input.query,
        input.evalRuns ?? [],
        input.protections ?? null,
      ]),
    });

    const result = { facets, pending: false };
    return input.protections
      ? TraceFacetValuesService.withholdFacetTopValues({ result, protections: input.protections })
      : result;
  }

  /** How many traces have arrived since the grid last painted. */
  readNewCount(params: TraceNewCountParams): Promise<number> {
    return this.#dependencies.traces.list.getNewCount(params);
  }

  /** The typeahead's values for one field. */
  readSuggestions(params: TraceSuggestionsParams): Promise<string[]> {
    return this.#dependencies.traces.list.getSuggestions(params);
  }

  /** The facet payload the sidebar opens with. */
  readDiscover(params: TraceDiscoverReadParams): Promise<DiscoverResult> {
    return this.#dependencies.traces.list.getDiscover(params);
  }

  /** One facet's values, paged; none for a facet the viewer's protections withhold. */
  readFacetValues({
    protections,
    ...params
  }: TraceViewerFacetValuesReadParams): Promise<FacetValuesResult> {
    if (
      protections &&
      TraceFacetValuesService.withholdsFacetValues({ facetKey: params.facetKey, protections })
    ) {
      return Promise.resolve({ values: [], totalDistinct: 0 });
    }
    return this.#dependencies.traces.list.getFacetValues(params);
  }

  // -------------------------------------------------------------------------
  // The trace's summary
  // -------------------------------------------------------------------------

  /** Port of main's `authorizationForTrace`: the detail reads go through the trace's member. */
  async authorizationForTrace(input: {
    authorization: Authorization;
    traceId: string;
    tenantId?: string | undefined;
  }): Promise<Authorization> {
    const summary = this.#dependencies.traces.summary;
    if (!summary.getTraceAuthorization) throw new Error("Trace member narrowing is unavailable");
    const authorization = await summary.getTraceAuthorization({
      authorization: input.authorization,
      traceId: input.traceId,
      ...(input.tenantId !== undefined ? { tenantId: input.tenantId } : {}),
    });
    return this.#braidPause.honoured({ authorization });
  }

  // The drawer's views (ADR-201 §5): one operation each, protected per owner in the service.

  readTraceHeaderForViewer(
    input: TraceDrawerReadInput & { full?: boolean | undefined },
  ): Promise<TraceHeader> {
    return this.#drawer.header(input);
  }

  readSpansPageForViewer(
    input: TraceDrawerReadInput & { limit: number; offset: number },
  ): Promise<{ spans: Span[]; total: number }> {
    return this.#drawer.spansPage(input);
  }

  readSpansSinceForViewer(
    input: TraceDrawerReadInput & { sinceStartTimeMs: number },
  ): Promise<Span[]> {
    return this.#drawer.spansSince(input);
  }

  readSpanTreePageForViewer(
    input: TraceDrawerReadInput & Omit<SpanTreeInput, "canSeeCosts">,
  ): Promise<SpanTreePage> {
    return this.#drawer.spanTreePage(input);
  }

  readSpanTreeDeltaForViewer(
    input: TraceDrawerReadInput & Omit<SpanTreeDeltaInput, "canSeeCosts">,
  ): Promise<SpanTreeNode[]> {
    return this.#drawer.spanTreeDelta(input);
  }

  readSpanTreeForViewer(input: TraceDrawerReadInput): Promise<SpanTreeNode[]> {
    return this.#drawer.spanTree(input);
  }

  readSpansFullForViewer(input: TraceDrawerReadInput): Promise<SpanDetail[]> {
    return this.#drawer.spansFull(input);
  }

  readAgentCallGraphForViewer(input: TraceDrawerReadInput): Promise<AgentCallGraph> {
    return this.#drawer.agentCallGraph(input);
  }

  readSpanResourcesForViewer(input: TraceDrawerReadInput): Promise<TraceResourceInfoDto> {
    return this.#drawer.resources(input);
  }

  readTraceEventsForViewer(input: TraceDrawerReadInput): Promise<DerivedTraceEvent[]> {
    return this.#drawer.traceEvents(input);
  }

  readLangwatchSignalsForViewer(input: TraceDrawerReadInput): Promise<SpanLangwatchSignals[]> {
    return this.#drawer.langwatchSignals(input);
  }

  /** One trace's summary fold, read from the named member when the header names one. */
  readTraceSummary(input: {
    authorization: Authorization;
    traceId: string;
    tenantId?: string | undefined;
    occurredAtMs?: number;
    visibilityCutoffMs?: number | null;
    withholding?: TraceWithholding;
    full?: boolean;
  }): Promise<TraceSummaryData> {
    const authorization = narrowAuthorizationOrNotFound({
      authorization: input.authorization,
      tenantId: input.tenantId,
      notFound: () => new TraceNotFoundError(input.traceId),
    });
    return this.#dependencies.traces.summary.getByTraceId({
      authorization,
      traceId: input.traceId,
      ...occurredAtHint(input.occurredAtMs),
      ...(input.visibilityCutoffMs !== undefined
        ? { visibilityCutoffMs: input.visibilityCutoffMs }
        : {}),
      ...(input.withholding ? { withholding: input.withholding } : {}),
      ...(input.full !== undefined ? { full: input.full } : {}),
    });
  }

  /**
   * Refuses a trace the viewer's plan withholds (over-plan, started at or after the cutoff) with
   * `trace_withheld_over_plan`. Reads the summary only while a withholding is in force.
   */
  async assertTraceNotWithheld(input: {
    authorization: Authorization;
    traceId: string;
    tenantId?: string | undefined;
    occurredAtMs?: number;
    protections: Protections;
  }): Promise<void> {
    const withholding = traceWithholdingOf(input.protections);
    if (withholding.kind === "none") return;
    try {
      await this.readTraceSummary({
        authorization: input.authorization,
        traceId: input.traceId,
        tenantId: input.tenantId,
        ...(input.occurredAtMs !== undefined ? { occurredAtMs: input.occurredAtMs } : {}),
        withholding,
        full: false,
      });
    } catch (error) {
      // A trace with no summary yet has nothing to withhold; the read that follows answers for it.
      if (error instanceof TraceNotFoundError) return;
      throw error;
    }
  }

  /**
   * Whether the plan's visibility window teases this trace's content. Only free plans have a
   * window; with one, the trace's own summary decides visibility (same read the drawer header
   * makes).
   */
  async isTraceWindowRedacted(input: {
    authorization: Authorization;
    traceId: string;
    visibilityCutoffMs: number | null | undefined;
  }): Promise<boolean> {
    if (input.visibilityCutoffMs === null || input.visibilityCutoffMs === undefined) {
      return false;
    }
    try {
      const summary = await this.readTraceSummary({
        authorization: input.authorization,
        traceId: input.traceId,
        visibilityCutoffMs: input.visibilityCutoffMs,
        full: false,
      });
      return summary.redactedByVisibilityWindow === true;
    } catch (error) {
      logger.warn(
        { error, authorization: input.authorization, traceId: input.traceId },
        "trace summary unreadable; withholding corrected content",
      );
      return true;
    }
  }

  // -------------------------------------------------------------------------
  // The trace's spans
  // -------------------------------------------------------------------------

  /** The light per-span summary rows the waterfall is built from. */
  readSpanSummaries(input: {
    authorization: Authorization;
    traceId: string;
    occurredAtMs?: number;
    reads?: TraceViewRead["reads"];
  }): Promise<SpanSummaryRow[]> {
    return this.#spanReads.read("getSpanSummaryByTraceId", {
      authorization: input.authorization,
      traceId: input.traceId,
      ...(input.reads !== undefined ? { reads: input.reads } : {}),
      ...occurredAtHint(input.occurredAtMs),
    });
  }

  /** Every stored span of one trace; `reads: "spans"` adds the braided spans the reader sees. */
  readSpans(input: {
    authorization: Authorization;
    traceId: string;
    occurredAtMs?: number;
    visibilityCutoffMs?: number | null;
    limit?: number;
    reads?: TraceViewRead["reads"];
  }): Promise<OwnedSpan[]> {
    return this.#spanReads.read("getSpansByTraceId", {
      authorization: input.authorization,
      traceId: input.traceId,
      ...(input.reads !== undefined ? { reads: input.reads } : {}),
      ...(input.visibilityCutoffMs !== undefined
        ? { visibilityCutoffMs: input.visibilityCutoffMs }
        : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
      ...occurredAtHint(input.occurredAtMs),
    });
  }

  /** One page of a trace's spans; a page showing owner spans is audited first (ADR-201 §8). */
  async readSpansPage(input: {
    authorization: Authorization;
    traceId: string;
    limit: number;
    offset: number;
    occurredAtMs?: number;
    visibilityCutoffMs?: number | null;
    reads?: TraceViewRead["reads"];
  }): Promise<{ spans: OwnedSpan[]; total: number }> {
    // The owners the total counts are the audit's alone; the page goes out as before.
    const { spans, total } = await this.#spanReads.read("getSpansPaginated", {
      authorization: input.authorization,
      traceId: input.traceId,
      ...(input.reads !== undefined ? { reads: input.reads } : {}),
      limit: input.limit,
      offset: input.offset,
      ...(input.visibilityCutoffMs !== undefined
        ? { visibilityCutoffMs: input.visibilityCutoffMs }
        : {}),
      ...occurredAtHint(input.occurredAtMs),
    });
    return { spans, total };
  }

  /** The spans of a live trace that have moved since the browser last looked; audited as a page. */
  readSpansSince(input: {
    authorization: Authorization;
    traceId: string;
    sinceStartTimeMs: number;
    occurredAtMs?: number;
    visibilityCutoffMs?: number | null;
    reads?: TraceViewRead["reads"];
  }): Promise<OwnedSpan[]> {
    return this.#spanReads.read("getSpansSince", {
      authorization: input.authorization,
      traceId: input.traceId,
      ...(input.reads !== undefined ? { reads: input.reads } : {}),
      sinceStartTimeMs: input.sinceStartTimeMs,
      ...(input.visibilityCutoffMs !== undefined
        ? { visibilityCutoffMs: input.visibilityCutoffMs }
        : {}),
      ...occurredAtHint(input.occurredAtMs),
    });
  }

  /** One span, by id; a braided span by its owner and id. */
  findSpan(input: {
    authorization: Authorization;
    traceId: string;
    spanId: string;
    ownerProjectId?: string | undefined;
    occurredAtMs?: number;
    visibilityCutoffMs?: number | null;
  }): Promise<Span | null> {
    return this.#spanReads.read("findSpanById", {
      authorization: input.authorization,
      traceId: input.traceId,
      spanId: input.spanId,
      ownerProjectId: input.ownerProjectId,
      ...(input.visibilityCutoffMs !== undefined
        ? { visibilityCutoffMs: input.visibilityCutoffMs }
        : {}),
      ...occurredAtHint(input.occurredAtMs),
    });
  }

  /** One span's events. */
  readSpanEvents(input: {
    authorization: Authorization;
    traceId: string;
    spanId: string;
    ownerProjectId?: string | undefined;
    occurredAtMs?: number;
  }): Promise<ElasticSearchEvent[]> {
    return this.#spanReads.read("getSpanEvents", {
      authorization: input.authorization,
      traceId: input.traceId,
      spanId: input.spanId,
      ownerProjectId: input.ownerProjectId,
      ...occurredAtHint(input.occurredAtMs),
    });
  }

  /** The per-span LangWatch instrumentation signals the badges render. */
  readLangwatchSignals(input: {
    authorization: Authorization;
    traceId: string;
    occurredAtMs?: number;
    reads?: TraceViewRead["reads"];
  }): Promise<
    { spanId: string; signals: SpanLangwatchSignals["signals"]; ownerProjectId?: string }[]
  > {
    return this.#spanReads.read("getLangwatchSignalsByTraceId", {
      authorization: input.authorization,
      traceId: input.traceId,
      ...(input.reads !== undefined ? { reads: input.reads } : {}),
      ...occurredAtHint(input.occurredAtMs),
    });
  }

  /** The per-span resource and scope rows the resource pane is built from. */
  readSpanResources(input: {
    authorization: Authorization;
    traceId: string;
    occurredAtMs?: number;
    reads?: TraceViewRead["reads"];
  }): Promise<SpanResourceInfo[]> {
    return this.#spanReads.read("getSpanResourcesByTraceId", {
      authorization: input.authorization,
      traceId: input.traceId,
      ...(input.reads !== undefined ? { reads: input.reads } : {}),
      ...occurredAtHint(input.occurredAtMs),
    });
  }

  /** A trace's spans and their resource rows, audited once for both. */
  readSpansWithResources(input: {
    authorization: Authorization;
    traceId: string;
    occurredAtMs?: number;
    visibilityCutoffMs?: number | null;
    reads?: TraceViewRead["reads"];
  }): Promise<{ spans: OwnedSpan[]; resources: SpanResourceInfo[] }> {
    return this.#spanReads.readSpansWithResources({
      authorization: input.authorization,
      traceId: input.traceId,
      ...(input.reads !== undefined ? { reads: input.reads } : {}),
      ...(input.visibilityCutoffMs !== undefined
        ? { visibilityCutoffMs: input.visibilityCutoffMs }
        : {}),
      ...occurredAtHint(input.occurredAtMs),
    });
  }

  /** The trace-level events the drawer timeline renders. */
  readTraceEvents(input: {
    authorization: Authorization;
    traceId: string;
    occurredAtMs?: number;
    reads?: TraceViewRead["reads"];
  }): Promise<DerivedTraceEvent[]> {
    return this.#spanReads.read("getTraceEventsByTraceId", {
      authorization: input.authorization,
      traceId: input.traceId,
      ...(input.reads !== undefined ? { reads: input.reads } : {}),
      ...occurredAtHint(input.occurredAtMs),
    });
  }

  /** The events column's rollups for one page of the grid. */
  readTraceEventRollups(input: {
    authorization: Authorization;
    traceIds: string[];
    timeRange: { from: number; to: number };
  }): Promise<Record<string, TraceEventRollup>> {
    return this.#spanReads.read("getTraceEventRollupsByTraceIds", {
      authorization: input.authorization,
      traceIds: input.traceIds,
      timeRange: input.timeRange,
    });
  }

  // -------------------------------------------------------------------------
  #getTree(): NonNullable<TraceAppHeldDependencies["traces"]["tree"]> {
    const tree = this.#dependencies.traces.tree;
    if (!tree) {
      throw new TraceCapabilityUnavailableError("this process", "the trace tree read");
    }

    return tree;
  }

  // The span tree
  // -------------------------------------------------------------------------

  /** One page of the span tree, in `(startTimeMs, spanId, owner)` order. */
  readSpanTreePage(input: SpanTreeInput & { authorization: Authorization }): Promise<SpanTreePage> {
    return this.#spanReads.readSpanTreePage(input);
  }

  /** The tree nodes of a live trace whose row version is newer than a mark; audited as a page. */
  readSpanTreeDelta(
    input: SpanTreeDeltaInput & { authorization: Authorization },
  ): Promise<SpanTreeNode[]> {
    return this.#spanReads.readSpanTreeDelta(input);
  }

  /** The canonical trace record, closed under payload-parity review. */
  getById(input: TraceByIdInput): Promise<TraceRecord> {
    return this.#getTree().getById(input);
  }

  getFullRecord(input: TraceFullReadInput): Promise<TraceFullRecord> {
    return this.#getTree().getFullRecord(input);
  }

  getFullThread(input: TraceFullThreadReadInput): Promise<TraceFullRecord[]> {
    return this.#getTree().getFullThread(input);
  }

  deriveEvents(input: TraceDerivedEventsInput): Promise<DerivedTraceEvent[]> {
    return this.#getTree().deriveEvents(input);
  }

  /** The query-language field catalogue an AI composer's prompt is grounded on. */
  buildQueryFieldCatalogue(request: {
    input: TraceQueryFieldCatalogueInput;
    authorization: Authorization;
  }): Promise<string> {
    return this.#getTree().buildQueryFieldCatalogue(request);
  }

  classifyQuery(input: TraceQueryClassificationInput): TraceQueryClassification {
    return this.#getTree().classifyQuery(input);
  }

  /** A polling read: absent summaries and disabled projections both read as null. */
  findSummary(input: TraceSummaryLookupInput): Promise<TraceSummaryData | null> {
    return this.#getTree().findSummary(input);
  }

  readModelUsageStats(input: {
    authorization: Authorization;
    fromMs: number;
    limit: number;
  }): Promise<ModelUsageStatsRow[]> {
    return this.#spanReads.read("getModelUsageStats", {
      authorization: input.authorization,
      fromMs: input.fromMs,
      limit: input.limit,
    });
  }

  findModelSpend(input: {
    projectId: string;
    window: TraceModelSpendWindow;
    limit: number;
  }): Promise<TraceModelSpend[]> {
    if (!this.#modelSpend) {
      throw new TraceCapabilityUnavailableError("this process", "the per-model spend read");
    }
    return this.#modelSpend.findModelSpend({
      tenantId: input.projectId,
      window: input.window,
      limit: input.limit,
    });
  }

  getSpendSummary(input: {
    projectId: string;
    window: TraceModelSpendWindow;
  }): Promise<TraceSpendSummary> {
    return this.#modelSpendRead().getSpendSummary({
      tenantId: input.projectId,
      window: input.window,
    });
  }

  findTopModelsByRequests(input: {
    projectId: string;
    window: TraceModelSpendWindow;
    limit: number;
  }): Promise<TraceModelRequests[]> {
    return this.#modelSpendRead().findTopModelsByRequests({
      tenantId: input.projectId,
      window: input.window,
      limit: input.limit,
    });
  }

  findDailySpend(input: {
    projectId: string;
    window: TraceModelSpendWindow;
  }): Promise<TraceDailySpend[]> {
    return this.#modelSpendRead().findDailySpend({
      tenantId: input.projectId,
      window: input.window,
    });
  }

  countTracesInLastDay(input: { projectId: string }): Promise<number> {
    return this.#usageCountRead().countTracesInLastDay({ tenantId: input.projectId });
  }

  hasTraceWithAttribute(input: {
    projectId: string;
    sinceMs: number;
    attribute: TraceAttributeMatch;
  }): Promise<boolean> {
    return this.#usageCountRead().hasTraceWithAttribute({
      tenantId: input.projectId,
      sinceMs: input.sinceMs,
      attribute: input.attribute,
    });
  }

  findTraceCountsByAttribute(input: {
    projectId: string;
    sinceMs: number;
    attribute: TraceAttributeMatch;
    groupByKey: string;
  }): Promise<{ value: string; count: number }[]> {
    return this.#usageCountRead().findTraceCountsByAttribute({
      tenantId: input.projectId,
      sinceMs: input.sinceMs,
      attribute: input.attribute,
      groupByKey: input.groupByKey,
    });
  }

  findAgentsSeen(input: {
    projectId: string;
    sinceMs: number;
    limit: number;
  }): Promise<TraceAgentSeen[]> {
    if (!this.#agentTraffic) {
      throw new TraceCapabilityUnavailableError("this process", "the agent traffic read");
    }
    return this.#agentTraffic.findAgentsSeen({
      tenantId: input.projectId,
      sinceMs: input.sinceMs,
      limit: input.limit,
    });
  }

  findSpendByAttributeValue(input: {
    projectId: string;
    attributeKey: string;
    values: string[];
    window: TraceModelSpendWindow;
  }): Promise<TraceAttributeValueSpend[]> {
    const { projectId, ...query } = input;
    return this.#attributeSpendRead().findSpendByAttributeValue({ tenantId: projectId, ...query });
  }

  findAttributeUsageBuckets(input: {
    projectIds: readonly string[];
    attributeKey: string;
    window: TraceModelSpendWindow;
    values?: string[];
  }): Promise<TraceAttributeUsageBucket[]> {
    const { projectIds, ...query } = input;
    return this.#attributeSpendRead().findAttributeUsageBuckets({
      tenantIds: projectIds,
      ...query,
    });
  }

  findAttributedTraces(input: {
    projectIds: readonly string[];
    attributeKey: string;
    window: TraceModelSpendWindow;
    values?: string[];
    model?: string;
    limit: number;
  }): Promise<TraceAttributedTrace[]> {
    const { projectIds, ...query } = input;
    return this.#attributeSpendRead().findAttributedTraces({ tenantIds: projectIds, ...query });
  }

  getAttributedSpendComparison(input: {
    projectId: string;
    matches: readonly TraceAttributeMatch[];
    actorKey: string;
    previousStartMs: number;
    currentStartMs: number;
    endMs: number;
  }): Promise<TraceAttributedSpendComparison> {
    const { projectId, ...query } = input;
    return this.#attributedRollupRead().getAttributedSpendComparison({
      tenantId: projectId,
      ...query,
    });
  }

  findAttributedSpendByValue(input: {
    projectId: string;
    matches: readonly TraceAttributeMatch[];
    valueKey: string;
    window: TraceModelSpendWindow;
    sortBy: TraceAttributedSpendSort;
    sortDirection: "asc" | "desc";
    limit: number;
    offset: number;
  }): Promise<TraceAttributedValueSpend[]> {
    const { projectId, ...query } = input;
    return this.#attributedRollupRead().findAttributedSpendByValue({
      tenantId: projectId,
      ...query,
    });
  }

  findAttributedSpendComparisonByValue(input: {
    projectId: string;
    matches: readonly TraceAttributeMatch[];
    valueKey: string;
    previousStartMs: number;
    currentStartMs: number;
    endMs: number;
  }): Promise<TraceAttributedValueComparison[]> {
    const { projectId, ...query } = input;
    return this.#attributedRollupRead().findAttributedSpendComparisonByValue({
      tenantId: projectId,
      ...query,
    });
  }

  findSpendByProjectAndValue(input: {
    projectIds: readonly string[];
    valueKey: string;
    window: TraceModelSpendWindow;
  }): Promise<TraceProjectValueSpend[]> {
    const { projectIds, ...query } = input;
    return this.#attributedRollupRead().findSpendByProjectAndValue({
      tenantIds: projectIds,
      ...query,
    });
  }

  findDailyAttributedSpend(input: {
    projectId: string;
    matches: readonly TraceAttributeMatch[];
    groupBy: TraceDailySpendGroup;
    window: TraceModelSpendWindow;
  }): Promise<TraceDailyGroupSpend[]> {
    const { projectId, ...query } = input;
    return this.#attributedRollupRead().findDailyAttributedSpend({ tenantId: projectId, ...query });
  }

  countAttributedTracesByValue(input: {
    projectId: string;
    matches: readonly TraceAttributeMatch[];
    valueKey: string;
    values: readonly string[];
    valuePrefixes?: readonly string[];
    sinceMs: number;
  }): Promise<{ value: string; count: number }[]> {
    const { projectId, ...query } = input;
    return this.#attributedRollupRead().countAttributedTracesByValue({
      tenantId: projectId,
      ...query,
    });
  }

  findAttributedTracesBefore(input: {
    projectId: string;
    matches: readonly TraceAttributeMatch[];
    attributeKeys: readonly string[];
    beforeMs: number;
    limit: number;
  }): Promise<TraceAttributedTraceDetail[]> {
    const { projectId, ...query } = input;
    return this.#attributedRollupRead().findAttributedTracesBefore({
      tenantId: projectId,
      ...query,
    });
  }

  getAttributedTraceRecency(input: {
    projectId: string;
    matches: readonly TraceAttributeMatch[];
    countSinceMs: readonly number[];
  }): Promise<TraceAttributedRecency> {
    const { projectId, ...query } = input;
    return this.#attributedRollupRead().getAttributedTraceRecency({
      tenantId: projectId,
      ...query,
    });
  }

  #attributedRollupRead(): TraceAttributedRollupRepository {
    if (!this.#attributedRollup) {
      throw new TraceCapabilityUnavailableError("this process", "the attributed trace rollup read");
    }
    return this.#attributedRollup;
  }

  #attributeSpendRead(): TraceAttributeSpendRepository {
    if (!this.#attributeSpend) {
      throw new TraceCapabilityUnavailableError("this process", "the attributed trace spend read");
    }
    return this.#attributeSpend;
  }

  #modelSpendRead(): TraceModelSpendRepository {
    if (!this.#modelSpend) {
      throw new TraceCapabilityUnavailableError("this process", "the trace spend read");
    }
    return this.#modelSpend;
  }

  countIngestionByProject(input: {
    projectIds: string[];
    since: number;
    until: number;
  }): Promise<TraceIngestionCount[]> {
    if (!this.#ingestionCounts) {
      throw new TraceCapabilityUnavailableError("this process", "the ingestion count read");
    }
    return this.#ingestionCounts.countIngestionByProject(input);
  }

  async countStoredSpanContent(input: StoredSpanContentQuery): Promise<StoredSpanContentCount> {
    if (!this.#storedContent) {
      throw new TraceCapabilityUnavailableError("this process", "the stored span content count");
    }
    return this.#storedContent.countStoredSpanContent(input);
  }

  findTraceStartTimes(input: {
    projectId: string;
    traceIds: readonly string[];
    occurredAt: { from: number; to: number };
  }): Promise<TraceStartTime[]> {
    return this.#dependencies.traces.existence.findTraceStartTimes(input);
  }

  findTracePresence(input: { projectId: string; traceId: string }): Promise<TracePresence[]> {
    return this.#dependencies.traces.existence.findTracePresence(input);
  }

  #usageCountRead(): TraceUsageCountRepository {
    if (!this.#usageCount) {
      throw new TraceCapabilityUnavailableError("this process", "the trace count read");
    }
    return this.#usageCount;
  }

  readRecentSpansByModels(input: {
    authorization: Authorization;
    models: string[];
    fromMs: number;
    perModelLimit: number;
    limit: number;
  }): Promise<ModelSpanSampleRow[]> {
    return this.#spanReads.read("getRecentSpansByModels", {
      authorization: input.authorization,
      models: input.models,
      fromMs: input.fromMs,
      perModelLimit: input.perModelLimit,
      limit: input.limit,
    });
  }

  // -------------------------------------------------------------------------
  // The trace's log records
  // -------------------------------------------------------------------------

  /** Every log record correlated to one trace. */
  readTraceLogRecords(input: {
    projectId: string;
    traceId: string;
    occurredAtMs?: number;
    limit?: number;
  }): Promise<TraceLogRecordReadRow[]> {
    return this.#dependencies.traces.logRecords.getLogsByTraceId({
      tenantId: input.projectId,
      traceId: input.traceId,
      occurredAtMs: input.occurredAtMs,
      limit: input.limit,
    });
  }

  // -------------------------------------------------------------------------
  // The two things a reader may change about a trace
  // -------------------------------------------------------------------------

  /**
   * Renames a trace, attributed to the caller. Attribution is a property of the act, not the
   * transport. Name is validated by the door.
   */
  changeTraceName(
    input: { projectId: string; traceId: string; newName: string; occurredAt?: number },
    by: TraceCaller,
  ): Promise<unknown> {
    return this.#dependencies.traces.changeTraceName({
      tenantId: input.projectId,
      traceId: input.traceId,
      newName: input.newName,
      changedByUserId: by.id,
      occurredAt: input.occurredAt ?? nowInstant().epochMilliseconds,
    });
  }

  /** The correction stored on a trace, before any reader-specific redaction. */
  findTraceEditOverlay(input: {
    projectId: string;
    traceId: string;
  }): Promise<TraceEditOverlayDto | null> {
    return this.#dependencies.traces.editOverlay.findByTraceId({
      projectId: input.projectId,
      traceId: input.traceId,
    });
  }

  // -------------------------------------------------------------------------
  // What other verticals answer about a trace
  // -------------------------------------------------------------------------

  /** The evaluation runs recorded against one trace; with a proof, the member's, gated. */
  async readEvaluationRuns(
    input:
      | EvaluationRunsByTraceQuery
      | {
          projectId: string;
          traceId: string;
          tenantId?: string | undefined;
          authorization: Authorization;
          viewerUserId: string;
        },
  ): Promise<EvaluationRunData[]> {
    if (!("authorization" in input))
      return this.#dependencies.evaluationRuns.findRunsByTraceId(input);
    const { tenantId, protections, authorization } = await this.#readTraceMember(input);
    if (tenantId === undefined) return [];
    const runs = await this.#dependencies.evaluationRuns.findReadableRunsByTraceId({
      authorization,
      traceId: input.traceId,
    });
    return runs.map((evaluation) => gateEvaluationContent({ evaluation, protections }));
  }

  /** The trace member's kept Instant Evals results, asked of instant-eval (ADR-189 section 3). */
  async readInstantEvalResults(input: {
    projectId: string;
    traceId: string;
    tenantId?: string | undefined;
    occurredFrom: number;
    occurredUntil: number;
    authorization: Authorization;
    viewerUserId: string;
  }): Promise<InstantEvalTraceResultWire[]> {
    const results = this.#dependencies.instantEvalResults;
    if (!results) {
      throw new TraceCapabilityUnavailableError("this process", "the Instant Evals results read");
    }
    const { tenantId, protections, authorization } = await this.#readTraceMember(input);
    if (tenantId === undefined) return [];
    await this.assertTraceNotWithheld({
      authorization,
      traceId: input.traceId,
      tenantId,
      occurredAtMs: input.occurredFrom,
      protections,
    });
    return results.findResultsByTrace({
      projectId: tenantId,
      traceId: input.traceId,
      occurredFrom: input.occurredFrom,
      occurredUntil: input.occurredUntil,
    });
  }

  /** The trace's member (none while the proof reads several), and protections through it. */
  async #readTraceMember(input: {
    projectId: string;
    traceId: string;
    tenantId?: string | undefined;
    authorization: Authorization;
    viewerUserId: string;
  }): Promise<{
    tenantId: string | undefined;
    protections: Protections;
    authorization: Authorization;
  }> {
    const authorization = await this.authorizationForTrace(input);
    const memberIds = projectIdsReadBy(authorization);
    const protections = await this.resolveViewerProtections({
      projectId: input.projectId,
      userId: input.viewerUserId,
      authorization,
    });
    return {
      tenantId: memberIds.length === 1 ? memberIds[0] : undefined,
      protections,
      authorization,
    };
  }

  /** Port of main's `codingAgentTranscript`: the viewer's protections, then the shared read. */
  async readCodingAgentTranscript(input: {
    projectId: string;
    traceId: string;
    occurredAtMs?: number | undefined;
    viewerUserId: string;
    /** The door's proof, so an aggregate's members are readable (ADR-177 block F). */
    authorization?: Authorization;
  }): Promise<CodingAgentTranscript> {
    const protections = await this.resolveViewerProtections({
      projectId: input.projectId,
      userId: input.viewerUserId,
      ...(input.authorization ? { authorization: input.authorization } : {}),
    });

    return this.#readTranscriptWithProtections({
      ...input,
      protections,
      codePath: "api/routers/traces",
      route: "traces.codingAgentTranscript",
    });
  }

  async updateTraceMetadata(input: {
    projectId: string;
    traceId: string;
    metadata: TraceMetadataUpdate;
  }): Promise<void> {
    this.#traceIdAdmission.assertNamesATrace({
      traceId: input.traceId,
      entry: "metadata",
      projectId: input.projectId,
    });
    const ingest = this.#dependencies.spanIngest;
    if (!ingest) {
      throw new TraceIngestionUnavailableError();
    }
    await TraceMetadataWriteService.create({ ingest }).updateTraceMetadata(input);
  }

  /**
   * `GET /api/traces/:traceId` for an API key. A miss is looked for only in the organisation's
   * other projects the key itself may read and served from there; otherwise trace_not_found.
   * Spec: trace-lookup-by-id.feature.
   */
  async getTraceByIdForApiKey(input: {
    projectId: string;
    traceId: string;
    format: "digest" | "json";
    projectSlug: string;
    principal: PrincipalRef | null;
  }): Promise<Record<string, unknown>> {
    try {
      return await this.#renderTraceForApiKey(input);
    } catch (error) {
      if (!(error instanceof TraceNotFoundError)) throw error;
      const normalisedId = normaliseTraceLookupId(input.traceId);
      const lookup = this.#dependencies.otherProjectLookup
        ? await this.#dependencies.otherProjectLookup.locate({
            projectId: input.projectId,
            traceId: normalisedId,
            principal: input.principal,
          })
        : { searchedProjectSlugs: [] };
      const located = lookup.located;
      if (located) {
        const served = await this.#renderTraceForApiKey({
          ...input,
          projectId: located.project.id,
          projectSlug: located.project.slug,
          outsideOwnProject: true,
        });
        return {
          ...served,
          project: {
            id: located.project.id,
            slug: located.project.slug,
            name: located.project.name,
          },
        };
      }
      throw new TraceNotFoundError(input.traceId, {
        searched: {
          normalisedId,
          projectSlugs: [input.projectSlug, ...lookup.searchedProjectSlugs],
          as: traceIdLookupKinds(normalisedId),
        },
      });
    }
  }

  async #renderTraceForApiKey(input: {
    projectId: string;
    traceId: string;
    format: "digest" | "json";
    projectSlug: string;
    principal: PrincipalRef | null;
    outsideOwnProject?: boolean;
  }): Promise<Record<string, unknown>> {
    const protections = input.outsideOwnProject
      ? await this.#publicProtectionsElsewhere(input)
      : await this.resolveApiKeyProtections(input);
    const trace = await this.#getTraceByIdOrPrefix({
      ...input,
      protections,
      withEditOverlay: true,
    });
    const resolvedTraceId = trace.trace_id;
    const evaluationsMap = await this.readEvaluations({
      projectId: input.projectId,
      traceIds: [resolvedTraceId],
      protections,
    });
    const evaluations = evaluationsMap[resolvedTraceId] ?? [];
    const platformUrl = this.platformUrl({
      projectSlug: input.projectSlug,
      path: tracePath({ traceId: resolvedTraceId, occurredAtMs: trace.timestamps?.started_at }),
    });
    const notes = {
      ...(trace.lookup
        ? {
            requested_id: trace.lookup.requestedId,
            resolved_from: trace.lookup.resolvedFrom,
          }
        : {}),
      ...(trace.stillIngesting ? { still_ingesting: true } : {}),
    };
    const { lookup: _lookup, stillIngesting: _stillIngesting, ...plain } = trace;
    if (input.format === "digest") {
      return {
        trace_id: resolvedTraceId,
        formatted_trace: await this.formatSpansDigest({ spans: plain.spans ?? [] }),
        timestamps: plain.timestamps,
        metadata: plain.metadata,
        evaluations,
        platformUrl,
        ...notes,
      };
    }
    return {
      ...plain,
      evaluations,
      ascii_tree: generateAsciiTree(plain.spans),
      platformUrl,
      ...notes,
    };
  }

  async readTraceTranscript(input: {
    projectId: string;
    traceId: string;
    principal: PrincipalRef | null;
  }): Promise<CodingAgentTranscript> {
    const protections = await this.resolveApiKeyProtections(input);
    const trace = await this.#getTraceByIdOrPrefix({ ...input, protections });

    return this.#readTranscriptWithProtections({
      projectId: input.projectId,
      traceId: trace.trace_id,
      occurredAtMs: trace.timestamps.started_at,
      protections,
      codePath: "app/api/traces/[[...route]]/app.v1",
      route: "api/v1/traces/:traceId/transcript",
    });
  }

  async #getTraceByIdOrPrefix(input: {
    projectId: string;
    traceId: string;
    protections: Protections;
    withEditOverlay?: boolean;
  }): Promise<TraceByIdRead> {
    let trace: TraceByIdRead | undefined;
    try {
      trace = await this.#findTraceById(input);
    } catch (err) {
      if (err instanceof AmbiguousTraceIdPrefixError) {
        throw new TraceIdAmbiguousError(input.traceId, err.candidateTraceIds);
      }
      throw err;
    }
    if (!trace) throw new TraceNotFoundError(input.traceId);
    refuseWithheldTrace({ trace, protections: input.protections });
    return trace;
  }

  /** The own-only proof the content reads' store reads go through (ruling TRACE-PROOF-SHARE). */
  #authorizeContentRead({
    projectId,
    route,
  }: {
    projectId: string;
    route: string;
  }): Promise<Authorization> {
    return this.#authorizeOwnRead({ projectId, codePath: "api/routers/traces", route });
  }

  /** The own-only proof for a read the door minted none for (ruling TRACE-PROOF-SHARE). */
  #authorizeOwnRead(input: {
    projectId: string;
    codePath: string;
    route: string;
  }): Promise<Authorization> {
    if (!this.#dependencies.authorizeRead) throw new Error("Trace read authorizer is unavailable");
    return this.#dependencies.authorizeRead({
      codePath: input.codePath,
      projectId: input.projectId,
      purpose: { kind: "route", route: input.route },
    });
  }

  async #readTranscriptWithProtections(input: {
    projectId: string;
    traceId: string;
    occurredAtMs?: number | undefined;
    protections: Protections;
    codePath: string;
    route: string;
    authorization?: Authorization;
  }): Promise<CodingAgentTranscript> {
    const { protections } = input;
    const authorization = input.authorization ?? (await this.#authorizeOwnRead(input));
    await this.assertTraceNotWithheld({
      authorization,
      traceId: input.traceId,
      ...(input.occurredAtMs === undefined ? {} : { occurredAtMs: input.occurredAtMs }),
      protections,
    });
    return this.#transcriptRead.readCodingAgentTranscript({
      reads: this,
      ports: {
        getVisibilityWindow: async () => ({
          visibilityCutoffMs: protections.visibilityCutoffMs ?? null,
        }),
        mappers: traceReadMapperPorts,
        derivedAttrPrefixes: traceDerivedAttrPrefixes,
      },
      projectId: input.projectId,
      authorization,
      traceId: input.traceId,
      occurredAtMs: input.occurredAtMs,
      protections,
    });
  }

  /** One export's progress frames, ending at `done` or `error` (main's `export` router). */
  streamExportProgress(input: {
    projectId: string;
    exportId: string;
    signal?: AbortSignal | undefined;
  }): AsyncGenerator<ExportProgressEvent> {
    return this.#exportProgress.stream(input);
  }

  // -------------------------------------------------------------------------
  // The anonymous share read
  // -------------------------------------------------------------------------

  /**
   * Redeems a share token for one viewer. Every resolve consumes one view and
   * enforces expiry, view cap, audience and the sharing kill switch.
   */
  resolveShareForViewer(input: {
    token: string;
    viewer: ShareViewer;
    viewerKey?: string;
  }): Promise<ResolvedShare> {
    return this.#dependencies.share.resolveForViewer(input);
  }

  /** The cached share payload for this token AND these redactions, if any. */
  readCachedSharePayload(input: { token: string; protections: Protections }): Promise<unknown> {
    return this.#dependencies.share.findCachedPayload(input);
  }

  /** Caches the share payload against this token and these redactions. */
  writeCachedSharePayload(input: {
    token: string;
    protections: Protections;
    payload: SharedTraceDto;
  }): Promise<void> {
    return this.#dependencies.share.cachePayload(input);
  }

  getSharedTrace(input: {
    token: string;
    viewerUserId: string | null;
    clientIp: string | null;
    userAgent: string | null;
  }): Promise<SharedTraceDto> {
    if (!this.#sharedRead) {
      throw new Error(
        "The public share read was asked for, and this process composed Trace without protections or a rate limiter",
      );
    }

    return this.#sharedRead.getSharedTrace(input);
  }

  /** The project card the share page prints above the trace. */
  findProject(projectId: string): Promise<{
    name: string | null;
    slug: string | null;
    language: string | null;
    framework: string | null;
  } | null> {
    return this.#dependencies.projects.findById(projectId);
  }

  // -- the platform's own links ------------------------------------------

  /**
   * The platform's own address for one trace resource. A deployment that
   * serves these families but named no public origin refuses by name.
   */
  platformUrl(input: { projectSlug: string; path: string }): string {
    if (this.#dependencies.publicBaseUrl === undefined) {
      throw new Error(
        "The traces REST family was asked for a platform link, but this deployment named no public base URL",
      );
    }

    return tracePlatformUrl({ publicBaseUrl: this.#dependencies.publicBaseUrl, ...input });
  }

  // -- the deprecated /api/trace family's own members ----------------------
  // `transport/trace-legacy.rest.ts` reads this application through an
  // operations-only proxy — every member below is a METHOD because a
  // property member throws where the proxy reads it.

  /** The four reads those addresses answer from: the application itself. */
  traces(): TraceLegacyReads {
    return this;
  }

  /** The public-link ledger its share pair writes to. */
  shares(): TraceLegacyShare {
    return this.#dependencies.share;
  }

  /** The body `POST /api/trace/search` accepts, parsed strictly. */
  searchBodySchema(): z.ZodType<TraceLegacySearchFields, unknown> {
    return traceLegacySearchBodySchema;
  }

  /** Renders a schema failure as the one sentence that family answers with. */
  describeValidationError(error: unknown): string {
    return describeTraceLegacyValidationError(error);
  }

  // -- the SDK collector's own members --------------------------------------
  // `transport/collector.rest.ts` reads this application through the same
  // operations-only proxy — every member below is a METHOD for that reason.

  /**
   * The project credential that door resolves for itself. Raises rather
   * than refusing when uncomposed: hiding a mis-wired process behind a
   * customer's SDK 401 sends them off rotating a credential that's fine.
   */
  collectorCredential(input: { request: Request }): Promise<CollectorCredential> {
    if (!this.#dependencies.ingestCredential) {
      throw new Error(
        "The collector asked for a credential, and this process composed Trace without the API-key directory it resolves through",
      );
    }

    return this.#dependencies.ingestCredential.resolveForCollector(input);
  }

  /** The plan's monthly allowance: throws the plan limit; a failed reading admits the batch. */
  async collectorUsageLimit({ project }: { project: CollectorProject }): Promise<void> {
    await this.#dependencies.ingestAllowance?.assertWithinAllowance({
      projectId: project.id,
      organizationId: project.organizationId,
    });
  }

  /** Where one already-normalized span goes: the receiver both doors share. */
  ingestSpan(input: CollectorSpanIngestInput): Promise<CollectorSpanIngestResult> {
    const ingestion = this.#dependencies.ingestion;
    if (!ingestion) {
      throw new TraceIngestionUnavailableError();
    }

    return ingestion.ingestNormalizedSpan(input);
  }

  /**
   * One custom SDK evaluation, recorded as trace's "evaluations received" fact that evaluation
   * reports from its own side (T1 D1). Unbound in a process with no such pipeline, it refuses.
   */
  reportEvaluation(input: CollectorEvaluationReportInput): Promise<unknown> {
    if (!this.#collectorEvaluations) {
      throw new TraceCapabilityUnavailableError(
        "this process",
        "the trace_collector_evaluations commands",
      );
    }
    return this.#collectorEvaluations.record(input);
  }

  /** The evaluator-id slug rule evaluation-contract exports (CI-1 precedent; T1 D3). */
  deriveEvaluatorId(name: string): string {
    return deriveEvaluatorId({ name });
  }

  /** One validated collector body, fanned out to the span and evaluation pipelines. */
  collectorIngest(input: CollectorIngestInput): Promise<CollectorIngestOutcome> {
    return TraceCollectorDispatchService.create({
      ingestSpan: (span) => this.ingestSpan(span),
      reportEvaluation: (evaluation) => this.reportEvaluation(evaluation),
      deriveEvaluatorId: (name) => this.deriveEvaluatorId(name),
    }).ingest(input);
  }

  /**
   * A payload the door refused with a 400, kept off the customer's body. Every caller is a
   * validation refusal: the sender's mistake, watched by rate, so it logs at warn. At error it
   * would page as a new error signature for each new kind of bad payload a customer sends.
   */
  collectorReportError(
    error: Error,
    context: Readonly<{ projectId: string; traceId?: string | undefined }>,
  ): void {
    logger.warn(
      { error, projectId: context.projectId, traceId: context.traceId },
      "the collector refused a payload",
    );
  }

  // -- the tracked-event family's own members --------------------------------
  // `transport/tracked-event.rest.ts` reads this application through the same
  // operations-only proxy - every member below is a METHOD for that reason.

  /**
   * Refuses a payload whose `event_type` is one of the predefined kinds but
   * whose body does not match that kind's schema. A custom event type is left
   * alone: it has already satisfied the base schema and owns no second one.
   */
  assertPredefinedEventPayload(rawBody: Record<string, unknown>): void {
    const eventType = rawBody.event_type;
    if (typeof eventType !== "string") return;
    if (!predefinedEventTypes.some((predefined) => predefined === eventType)) return;
    predefinedEventsSchemas.parse(rawBody);
  }

  /** A fresh tracked-event id, for a caller that did not send one. */
  generateEventId(): string {
    return generate(TRACKED_EVENT_KSUID_RESOURCE).toString();
  }

  /** A rejected payload, kept in the log rather than in the customer's body. */
  reportError(error: unknown): void {
    logger.warn({ error }, "the tracked-event route rejected a payload");
  }

  /** What both tracked-event addresses do; a body that fails to parse or validate is a 400. */
  async trackEventFromRequest(input: {
    projectId: string;
    raw: string | Uint8Array | undefined;
  }): Promise<{ message: "Event tracked" }> {
    const text = typeof input.raw === "string" ? input.raw : new TextDecoder().decode(input.raw);
    let rawBody: Record<string, unknown>;
    try {
      rawBody = JSON.parse(text);
    } catch {
      throw new TrackedEventInvalidError("Bad request");
    }
    const body = this.#validTrackedEvent({ rawBody, projectId: input.projectId });
    this.#traceIdAdmission.assertNamesATrace({
      traceId: body.trace_id,
      entry: "tracked_event",
      projectId: input.projectId,
      subject: "trace_id",
      refuse: (message) => new TrackedEventInvalidError(message),
    });
    const eventId = body.event_id ?? this.generateEventId();
    try {
      await this.recordTrackedEvent({ project: { id: input.projectId }, body, eventId });
    } catch (error) {
      // A process with no recorder refuses by name (parity Trace 9); other failures stay swallowed.
      if (error instanceof TraceIngestionUnavailableError) throw error;
      logger.error({ error }, "unable to dispatch tracked event span");
    }
    return { message: "Event tracked" };
  }

  #validTrackedEvent({
    rawBody,
    projectId,
  }: {
    rawBody: Record<string, unknown>;
    projectId: string;
  }): TrackEventRESTParamsValidator {
    try {
      const body = trackEventRESTParamsValidatorSchema.parse(rawBody);
      this.assertPredefinedEventPayload(rawBody);
      return body;
    } catch (error) {
      logger.warn({ error, projectId }, "invalid event received");
      this.reportError(error);
      throw new TrackedEventInvalidError(this.describeValidationError(error));
    }
  }

  /**
   * Dispatches the event's synthetic span through the same ingress command the
   * collector uses, so a tracked event lands on its trace by exactly the route
   * a span does. Refuses by name when the process registered no recorder.
   */
  async recordTrackedEvent(
    input: Readonly<{
      project: Readonly<{ id: string }>;
      body: TrackEventRESTParamsValidator;
      eventId: string;
    }>,
  ): Promise<void> {
    const ingest = this.#dependencies.spanIngest;
    if (!ingest) {
      throw new TraceIngestionUnavailableError();
    }
    const occurredAtMs = input.body.timestamp ?? nowInstant().epochMilliseconds;
    await ingest.recordSpan({
      tenantId: input.project.id,
      span: buildTrackedEventSpan({
        body: input.body,
        eventId: input.eventId,
        occurredAtMs,
      }),
      resource: null,
      instrumentationScope: { name: TRACK_EVENT_SPAN_NAME },
      piiRedactionLevel: DEFAULT_PII_REDACTION_LEVEL,
      occurredAt: occurredAtMs,
    });
  }

  // -- the OTLP receiver's own members ---------------------------------------
  // `transport/otlp-ingest.rest.ts` reads this application through the same
  // operations-only proxy; all five members are required and each is a METHOD
  // for the same reason.

  /**
   * The project credential the receiver resolves for itself — same
   * raise-rather-than-refuse reasoning as {@link collectorCredential}.
   */
  otlpCredential(input: OtlpIngestCredentialInput): Promise<OtlpIngestCredential> {
    if (!this.#dependencies.ingestCredential) {
      throw new Error(
        "The OTLP receiver asked for a credential, and this process composed Trace without the API-key directory it resolves through",
      );
    }

    return this.#dependencies.ingestCredential.resolveForOtlp(input);
  }

  otlpTracesMaxBodyBytes(): number {
    return this.#otlpTracesMaxBodyBytes;
  }

  otlpMarkCredentialUsed(input: { apiKeyId: string }): void {
    if (!this.#dependencies.ingestCredential) {
      throw new Error(
        "The OTLP receiver asked to record credential usage, and this process composed Trace without the API-key directory it resolves through",
      );
    }

    this.#dependencies.ingestCredential.markOtlpCredentialUsed(input);
  }

  /** The same allowance as {@link collectorUsageLimit}, so neither door is the way around. */
  async otlpUsageLimit({
    project,
    customerTraceIds,
  }: {
    project: OtlpIngestProject;
    customerTraceIds: string[];
  }): Promise<void> {
    await this.#dependencies.ingestAllowance?.assertWithinAllowance({
      projectId: project.id,
      organizationId: project.organizationId,
      customerTraceIds,
    });
  }

  /** The trace signal: the same receiver `POST /api/collector` writes through. */
  otlpTraces(input: OtlpTracesInput): Promise<OtlpTraceCollectionResult> {
    const ingestion = this.#dependencies.ingestion;
    if (!ingestion) {
      throw new TraceIngestionUnavailableError();
    }

    const collecting =
      input.backfillMaxPastDays === undefined
        ? ingestion.handleOtlpTraceRequest(
            input.tenantId,
            input.traceRequest,
            DEFAULT_PII_REDACTION_LEVEL,
          )
        : ingestion.handleOtlpTraceBackfill({
            tenantId: input.tenantId,
            traceRequest: input.traceRequest,
            piiRedactionLevel: DEFAULT_PII_REDACTION_LEVEL,
            backfillMaxPastDays: input.backfillMaxPastDays,
          });
    return collecting.then((result) => result ?? {});
  }
}

/** The pipeline handoff, as the receiver's own abstract command. */
class TraceComposedIngressCommand extends TraceIngressCommand {
  static create(commands: TraceProcessingCommands): TraceComposedIngressCommand {
    return new TraceComposedIngressCommand(commands);
  }

  #commands: TraceProcessingCommands;

  private constructor(commands: TraceProcessingCommands) {
    super();
    this.#commands = commands;
  }

  async recordSpan(data: RecordSpanCommandData): Promise<void> {
    await this.#commands.recordSpan(data);
  }

  /** A span the queue staged or folded into one already staged is recorded; else it failed. */
  async recordSpans(data: readonly RecordSpanCommandData[]): Promise<RecordSpanOutcome[]> {
    const results = await this.#commands.recordSpans(data);
    return results.map((result) =>
      result.status === "staged" || result.status === "deduplicated"
        ? { status: "recorded" }
        : { status: "failed", error: result.error },
    );
  }
}

type FoldedSummaryDeps = Readonly<{
  store: FoldProjectionStore<TraceSummaryData>;
  cache?: CachedTraceSummaryReader;
  removals?: Pick<TraceRemovalRepository, "findRows">;
}>;

/** The trace's summary: what its fold cached, else the `trace_summaries` row the fold wrote. */
export class FoldedTraceSummaryReader extends TraceSummaryReaderRepository {
  static create(deps: FoldedSummaryDeps): FoldedTraceSummaryReader {
    return new FoldedTraceSummaryReader(deps);
  }

  #store: FoldProjectionStore<TraceSummaryData>;
  #cache: FoldedSummaryDeps["cache"];
  #removals: FoldedSummaryDeps["removals"];

  private constructor({ store, cache, removals }: FoldedSummaryDeps) {
    super();
    this.#store = store;
    this.#cache = cache;
    this.#removals = removals;
  }

  async findSummary({
    tenantId,
    traceId,
    occurredAtMs,
    widen = true,
  }: {
    tenantId: string;
    traceId: string;
    occurredAtMs?: number;
    widen?: boolean;
  }): Promise<TraceSummaryData | null> {
    const [cached] = await this.#findCached({ tenantId, traceId });
    if (cached) return cached;
    const context = { aggregateId: traceId, tenantId: createTenantId(tenantId) };
    if (occurredAtMs === undefined) {
      const read = await this.#store.get(traceId, context);
      return read.kind === "folded" ? read.state : null;
    }

    // Anchored: adjacent bounded slices, narrowest first; a miss at the widest is final.
    const steps = widen
      ? TRACE_SUMMARY_LOOKUP_LOOKBACK_STEPS_MS
      : TRACE_SUMMARY_LOOKUP_LOOKBACK_STEPS_MS.slice(0, 1);
    let toMs = occurredAtMs + TRACE_SUMMARY_LOOKUP_FORWARD_MS;
    for (const lookbackMs of steps) {
      const fromMs = occurredAtMs - lookbackMs;
      const read = await this.#store.get(traceId, { ...context, readWindow: { fromMs, toMs } });
      if (read.kind === "folded") return read.state;
      // Both bounds are inclusive, so the next slice ends one millisecond before this one.
      toMs = fromMs - 1;
    }

    return null;
  }

  /**
   * The state the fold cached after it wrote the row, as a read of the row answers it. None for a
   * state the store would not have written, or a trace with a removal or whose removals cannot be
   * read: the store decides those.
   */
  async #findCached({
    tenantId,
    traceId,
  }: {
    tenantId: string;
    traceId: string;
  }): Promise<TraceSummaryData[]> {
    if (!this.#cache || !this.#removals) return [];
    const [state] = await this.#cache.findCachedSummary({ tenantId, traceId });
    if (!state || !hasPersistableSignal(state)) return [];
    try {
      const removed = await this.#removals.findRows({ tenantId, traceIds: [traceId] });
      if (removed.length > 0) return [];
    } catch {
      return [];
    }
    return [summaryAsStored({ state, traceId })];
  }
}

class TraceReadQueryFieldValues extends TraceQueryFieldValuesRepository {
  static create(listReader: TraceListService): TraceReadQueryFieldValues {
    return new TraceReadQueryFieldValues(listReader);
  }

  #listReader: TraceListService;

  private constructor(listReader: TraceListService) {
    super();
    this.#listReader = listReader;
  }

  findAll(input: TraceQueryFieldValuesInput): Promise<TraceQueryFieldValuesResult> {
    return this.#listReader.getFacetValues({
      authorization: input.authorization,
      timeRange: input.timeRange,
      facetKey: input.facetKey,
      limit: input.limit,
      offset: input.offset,
    });
  }
}

class NullTraceSummaryReader extends TraceSummaryReaderRepository {
  async findSummary(): Promise<null> {
    return null;
  }
}

class NullTraceRecordRepository extends TraceRecordRepository {
  async getById(input: TraceByIdInput): Promise<never> {
    throw new TraceNotFoundError(input.traceId);
  }
}

class NullTraceEventDerivation implements TraceEventDerivation {
  async derive(_input: TraceDerivedEventsInput): Promise<[]> {
    return [];
  }
}

class NullTraceQueryClassificationAdapter implements TraceQueryClassifier {
  private constructor() {}

  static create(): NullTraceQueryClassificationAdapter {
    return new NullTraceQueryClassificationAdapter();
  }

  classify() {
    return { evaluations: false, events: false, spans: false };
  }
}

/** The internal actor fold stores mint their own-only proof as. */
const FOLD_READ_CODE_PATH = "trace.fold-read";

/** The own-only proof minted as `codePath` (ADR-177; M8487-FOLD-PROOF, TRACE-PROOF-SHARE). */
function foldReadAuthorizer({
  authz,
  codePath,
}: {
  authz: Pick<AuthzApi, "authorizeInternal">;
  codePath: string;
}): FoldReadAuthorizer {
  return ({ projectId, purpose }) =>
    authz.authorizeInternal({
      actor: internalActor(codePath),
      projectId,
      permission: "traces:view",
      purpose,
    });
}
