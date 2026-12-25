/**
 * Traces procedures, declared once — the explorer's reads merged with the
 * legacy list/detail reads (merge-traces-v2). Anonymous reads are in
 * sharedTrace (ADR-057); getSampleTraces stays on the API.
 */
import { sharedFiltersInputSchema } from "@langwatch/analytics-contract";
import { instantEvalTraceResultSchema } from "@langwatch/instant-eval-contract";
import { defineTrpcContract, type Named } from "@langwatch/module";
import { resolveRequestBound } from "@langwatch/plans";
import { z } from "zod";

import {
  braidActivityInputSchema,
  braidActivitySchema,
  braidAttributeKeysInputSchema,
  braidAttributeKeysSchema,
  braidPreviewInputSchema,
  braidPreviewSchema,
  braidTestTraceInputSchema,
  braidTestTraceSchema,
} from "./features/braid/trace-braid.schemas.ts";
import { explorerInstantEvalRunsSchema } from "./features/evaluation/trace-instant-eval.schemas.ts";
import { FIRST_TRACE_RECORDED_EVENT_TYPE } from "./features/ingest/trace-project-milestones.events.ts";
import { discoverResultSchema, facetValuesResultSchema } from "./features/list/trace-list-view.ts";
import { aiActionResultSchema, aiQueryResultSchema } from "./features/query/trace-ai-query.ts";
import {
  routeSearchInputSchema,
  routeSearchResultSchema,
} from "./features/query/trace-search-route.ts";
import { evaluationSchema, traceSchema } from "./trace-format.schemas.ts";
import { checkPreconditionsSchema } from "./trace-precondition.schemas.ts";
import {
  agentCallGraphSchema,
  customersAndLabelsResultSchema,
  distinctFieldNamesResultSchema,
  tracesForProjectResultSchema,
} from "./trace-read.contract.ts";
import { traceMetadataResponseSchema, traceMetadataUpdateSchema } from "./trace-rest.schemas.ts";
import { sharedTraceDtoSchema } from "./trace-share.schemas.ts";
import {
  spanDetailSchema,
  traceHeaderSchema,
  traceResourceInfoSchema,
} from "./trace-view.contract.ts";
import { TRACE_NAME_CHANGED_EVENT_TYPE } from "./trace.constants.ts";
import {
  spanTreeDeltaTransportInputSchema,
  spanTreeTransportInputSchema,
} from "./trace.queries.ts";
import {
  tracesChangedNameSchema,
  tracesConversationContextSchema,
  tracesEvaluationRunsSchema,
  tracesFieldRedactionStatusSchema,
  tracesListEventsSchema,
  tracesListPageSchema,
  tracesNewCountSchema,
  spanDetailsReadSchema,
  tracesSpanDetailsSchema,
  tracesSpanLangwatchSignalsSchema,
  tracesSpansDeltaSchema,
  tracesSpansPageSchema,
  tracesSpanTreeNodesSchema,
  tracesSuggestSchema,
  tracesTraceEventsSchema,
  tracesTraceLogsSchema,
  promptStudioSpanSchema,
  spansForTraceSchema,
} from "./trace.responses.ts";
import {
  erasureOrganizationInputSchema,
  erasureRequestDetailSchema,
  erasureRequestInputSchema,
  erasureRequestListSchema,
  erasureRetryResultSchema,
  spanTreePageSchema,
  TRACE_ARCHIVED_EVENT_TYPE,
  TRACE_ERASURE_COMPLETED_EVENT_TYPE,
  TRACE_ERASURE_ERASING_STARTED_EVENT_TYPE,
  TRACE_ERASURE_FAILED_EVENT_TYPE,
  TRACE_ERASURE_REQUESTED_EVENT_TYPE,
  TRACE_ERASURE_RETRIED_EVENT_TYPE,
  TRACE_ERASURE_TRACES_ERASED_EVENT_TYPE,
  TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
  TRACE_RESTORED_EVENT_TYPE,
  traceArchiveResultSchema,
  traceErasureFiledSchema,
  traceErasureInputSchema,
  traceRemovalStateInputSchema,
  traceRemovalStateSchema,
  traceRestoreResultSchema,
  tracesByUserInputSchema,
  tracesByUserSchema,
  traceSelectionInputSchema,
  userErasureInputSchema,
} from "./trace.ts";

/**
 * The outer validation shell is the registry's enterprise ceiling; the
 * tier-effective value (free 1000 / paid 2000 / enterprise 4000) is enforced
 * where the organization's plan is known, in the trace application.
 */
const TRACES_PAGE_SIZE_MAX = resolveRequestBound("tracesPageSizeMax", "ENTERPRISE");
const TRACE_IDS_MAX = resolveRequestBound("traceIdsMax", "ENTERPRISE");
const TRACES_DOWNLOAD_PAGE_SIZE_MAX = resolveRequestBound(
  "tracesDownloadPageSizeMax",
  "ENTERPRISE",
);

/**
 * Offset pagination was dropped for ClickHouse (deep OFFSET degrades badly;
 * keyset `scrollId` replaced it). Kept on the schema so sending it produces
 * an explanatory error, not silent discard.
 */
const pageOffsetInput = z
  .number()
  .optional()
  .describe(
    "Removed. Offset pagination is no longer supported and any value other " +
      "than 0 is rejected. Page with the scrollId returned by the previous " +
      "response instead. The field remains on the schema so that sending it " +
      "produces an explanatory error rather than being silently discarded.",
  )
  .refine((value) => value === undefined || value === 0, {
    message:
      "pageOffset is no longer supported - offset pagination was removed. Use the scrollId returned by the previous response to fetch the next page.",
  });

/** What a legacy trace read may be scoped by, and what a caller may send. */
const traceFilterInputSchemaDefinition = z.object({
  ...sharedFiltersInputSchema.shape,
  pageOffset: pageOffsetInput,
  // Non-negative integers only (#2163): a fractional or negative page size
  // reaches ClickHouse as a LIMIT and fails there instead of at the boundary.
  // The ceiling is the registry's enterprise tier; the application clamps to
  // the caller's tier.
  pageSize: z.number().int().positive().max(TRACES_PAGE_SIZE_MAX).optional(),
});
export interface TraceFilterInputSchema extends Named<typeof traceFilterInputSchemaDefinition> {}
export const traceFilterInputSchema: TraceFilterInputSchema = traceFilterInputSchemaDefinition;

/** The same, plus the paging and ordering the list/search read understands. */
const traceListInputSchemaDefinition = z.object({
  ...traceFilterInputSchema.shape,
  groupBy: z.string().optional(),
  sortBy: z.string().optional(),
  sortDirection: z.string().optional(),
  updatedAt: z.number().optional(),
  scrollId: z.string().optional().nullable(),
});
export interface TraceListInputSchema extends Named<typeof traceListInputSchemaDefinition> {}
export const traceListInputSchema: TraceListInputSchema = traceListInputSchemaDefinition;

/**
 * Opt-in for reviewer corrections. Default false so every existing consumer
 * (evaluations, exports, automations, the REST surface) keeps reading exactly
 * what was ingested; only the add-to-dataset flow asks for the corrected trace.
 */
const withEditOverlayInput = z.boolean().default(false);

const traceScopeSchema = z.object({ projectId: z.string(), traceId: z.string() });

const sampleExtrasSchema = z.object({ sortBy: z.string().optional() });

const downloadExtrasSchema = z.object({ includeSpans: z.boolean() });

const timeRangeSchema = z.object({
  from: z.number(),
  to: z.number(),
  live: z.boolean().optional(),
});

const sortSchema = z.object({
  columnId: z.string(),
  direction: z.enum(["asc", "desc"]),
});

/** One Sessions lens page request, which coding-agent serves as `codingAgents.sessionGroups`. */
const traceSessionGroupsInputSchemaDefinition = z.object({
  projectId: z.string(),
  timeRange: timeRangeSchema,
  sort: sortSchema.optional(),
  pageSize: z.number().int().min(1).max(100).default(50),
  cursor: z.string().optional(),
  query: z.string().nullish(),
  evalRuns: explorerInstantEvalRunsSchema,
});
export interface TraceSessionGroupsInputSchema extends Named<
  typeof traceSessionGroupsInputSchemaDefinition
> {}
export const traceSessionGroupsInputSchema: TraceSessionGroupsInputSchema =
  traceSessionGroupsInputSchemaDefinition;
export type TraceSessionGroupsInput = z.infer<typeof traceSessionGroupsInputSchema>;

/**
 * Ceiling on one `listEvents` call, matching the list's largest page size.
 * The read is a primary-key `IN` over `(TenantId, TraceId, SpanId)`, so it
 * scales with the page rather than the project — but only if the page does.
 */
const MAX_LIST_EVENT_TRACE_IDS = 1000;

/**
 * The project that owns the trace a detail read is for, as the list row or the
 * header named it (ADR-177 block F). Optional: a plain project's reads never need
 * it, and an aggregate's reads fall back to the member the summary read finds.
 */
const traceTenantShape = { tenantId: z.string().min(1).optional() } as const;

/**
 * Reusable Zod fields for span-read endpoints: the partition-pruning hint the
 * drawer carries in the URL and the owning member. Spread with `...`.
 */
const spanReadHintShape = {
  occurredAtMs: z.number().int().optional(),
  ...traceTenantShape,
} as const;

export const tracesTrpc = defineTrpcContract("traces")
  .query("getAllForProject", {
    invalidatedBy: [{ event: FIRST_TRACE_RECORDED_EVENT_TYPE, scope: "projectId" }],
  })
  .withInput(traceListInputSchema)
  .withOutput(tracesForProjectResultSchema)

  .query("getById")
  .withInput(z.object({ ...traceScopeSchema.shape, withEditOverlay: withEditOverlayInput }))
  .withOutput(traceSchema)

  .query("getEvaluations")
  .withInput(z.object({ ...traceScopeSchema.shape, ...traceTenantShape }))
  .withOutput(evaluationSchema.array().optional())

  .query("getEvaluationsMultiple")
  .withInput(z.object({ projectId: z.string(), traceIds: z.array(z.string()).max(TRACE_IDS_MAX) }))
  .withOutput(z.record(z.string(), evaluationSchema.array()))

  .query("getCustomersAndLabels")
  .withInput(traceFilterInputSchema)
  .withOutput(customersAndLabelsResultSchema)

  .query("getTracesByThreadId")
  .withInput(z.object({ projectId: z.string(), threadId: z.string() }))
  .withOutput(traceSchema.array())

  .query("getTracesWithSpans")
  .withInput(
    z.object({
      projectId: z.string(),
      traceIds: z.array(z.string()).max(TRACE_IDS_MAX),
      withEditOverlay: withEditOverlayInput,
    }),
  )
  .withOutput(traceSchema.array())

  .query("getFormattedSpansDigest")
  .withInput(
    z.object({
      projectId: z.string(),
      traceIds: z.array(z.string()).max(TRACE_IDS_MAX),
      withEditOverlay: withEditOverlayInput,
    }),
  )
  .withOutput(z.record(z.string(), z.string()))

  .query("getTracesWithSpansByThreadIds")
  .withInput(
    z.object({
      projectId: z.string(),
      threadIds: z.array(z.string()).max(TRACE_IDS_MAX),
      withEditOverlay: withEditOverlayInput,
    }),
  )
  .withOutput(traceSchema.array())

  .query("getSampleTracesDataset")
  .withInput(z.object({ ...traceFilterInputSchema.shape, ...sampleExtrasSchema.shape }))
  .withOutput(traceSchema.array())

  .query("getSampleTraces")
  .withInput(
    z.object({
      ...traceFilterInputSchema.shape,
      ...sampleExtrasSchema.shape,
      query: z.string().optional(),
      evaluatorType: z.string(),
      preconditions: checkPreconditionsSchema,
      expectedResults: z.number(),
    }),
  )
  .withOutput(z.object({ ...traceSchema.shape, passesPreconditions: z.boolean() }).array())

  .query("getFieldNames")
  .withInput(z.object({ projectId: z.string(), startDate: z.number(), endDate: z.number() }))
  .withOutput(distinctFieldNamesResultSchema)

  // Whether this viewer may read captured input and output, and who can if they may not.
  .query("getFieldRedactionStatus")
  .withInput(z.object({ projectId: z.string() }))
  .withOutput(tracesFieldRedactionStatusSchema)

  .mutation("getAllForDownload")
  .withInput(
    z.object({
      ...traceListInputSchema.shape,
      ...downloadExtrasSchema.shape,
      pageSize: z.number().int().positive().max(TRACES_DOWNLOAD_PAGE_SIZE_MAX).optional(),
    }),
  )
  .withOutput(tracesForProjectResultSchema)

  /**
   * The stream carries the process's own `trace_updated` broadcast payload
   * verbatim, which this feature does not shape.
   */
  .subscription("onTraceUpdate")
  .withInput(z.object({ projectId: z.string() }))
  .withOutput(z.unknown())

  // ---------------------------------------------------------------------
  // The explorer's grid, sidebar and drawer reads (formerly `traces.*`)
  // ---------------------------------------------------------------------

  .query("list")
  .withInput(
    z.object({
      projectId: z.string(),
      timeRange: timeRangeSchema,
      sort: sortSchema,
      page: z.number().int().min(1).default(1),
      pageSize: z.number().int().min(1).max(1000).default(50),
      cursor: z
        .object({
          sortValue: z.number().finite(),
          traceId: z.string().min(1),
          // Absent on a cursor minted before the tenant was carried; the
          // service reads such a cursor as the project's own tenant.
          tenantId: z.string().min(1).optional(),
        })
        .optional(),
      query: z.string().nullish(),
      evalRuns: explorerInstantEvalRunsSchema,
    }),
  )
  .withOutput(tracesListPageSchema)

  .query("listEvents")
  .withInput(
    z.object({
      projectId: z.string(),
      traceIds: z.array(z.string().min(1)).max(MAX_LIST_EVENT_TRACE_IDS),
      timeRange: timeRangeSchema,
    }),
  )
  .withOutput(tracesListEventsSchema)

  .query("newCount")
  .withInput(
    z.object({
      projectId: z.string(),
      timeRange: timeRangeSchema,
      since: z.number(),
      query: z.string().nullish(),
      evalRuns: explorerInstantEvalRunsSchema,
    }),
  )
  .withOutput(tracesNewCountSchema)

  .query("suggest")
  .withInput(
    z.object({
      projectId: z.string(),
      field: z.string(),
      prefix: z.string(),
      limit: z.number().int().min(1).max(100).default(20),
    }),
  )
  .withOutput(tracesSuggestSchema)

  /**
   * Conversation/thread context for the trace drawer. Bypasses the search
   * query language so conversationIds with arbitrary characters work
   * unconditionally — the server builds a typed WHERE fragment itself.
   */
  .query("conversationContext")
  .withInput(
    z.object({
      projectId: z.string(),
      conversationId: z.string().min(1),
      /** The member whose conversation this is, on an aggregate. */
      ...traceTenantShape,
    }),
  )
  .withOutput(tracesConversationContextSchema)

  /**
   * The sidebar's facets: with no `query` field the tenant's cached snapped
   * discovery, with one (empty string included) every facet counted under it in
   * the window the list reads, each exempt from its own terms. ADR-139.
   */
  .query("discover")
  .withInput(
    z.object({
      projectId: z.string(),
      timeRange: timeRangeSchema,
      query: z.string().nullish(),
      evalRuns: explorerInstantEvalRunsSchema,
    }),
  )
  .withOutput(discoverResultSchema)

  /** Main's facet counts under a query: every facet exempt from its own terms. */
  .query("facets")
  .withInput(
    z.object({
      projectId: z.string(),
      timeRange: timeRangeSchema,
      query: z.string().nullish(),
      evalRuns: explorerInstantEvalRunsSchema,
    }),
  )
  .withOutput(discoverResultSchema)

  /**
   * Pushes `discover_updated` when a tenant's facet payload finishes
   * background refresh, so the client invalidates its TanStack cache and
   * refetches without polling. Mirrors `traces.onTraceUpdate`.
   */
  .subscription("onDiscoverUpdate")
  .withInput(z.object({ projectId: z.string() }))
  .withOutput(z.unknown())

  .query("facetValues")
  .withInput(
    z.object({
      projectId: z.string(),
      timeRange: timeRangeSchema,
      facetKey: z.string(),
      prefix: z.string().optional(),
      limit: z.number().int().min(1).max(1000).default(50),
      offset: z.number().int().min(0).default(0),
    }),
  )
  .withOutput(facetValuesResultSchema)

  /** The AI composer's query translation, on the project's `traces.ai_search` model. */
  .mutation("aiQuery")
  .withInput(
    z.object({
      projectId: z.string(),
      prompt: z.string().min(1).max(2000),
      timeRange: timeRangeSchema,
    }),
  )
  .withOutput(aiQueryResultSchema)

  /** Higher-level AI action: the model picks between filtering and creating a saved lens. */
  .mutation("aiAction")
  .withInput(
    z.object({
      projectId: z.string(),
      prompt: z.string().min(1).max(2000),
      timeRange: timeRangeSchema,
    }),
  )
  .withOutput(aiActionResultSchema)

  /**
   * Enter on a sentence. The client calls this only when the submitted text
   * has bare words; a pure `field:value` query is applied without a call.
   */
  .mutation("routeSearch")
  .withInput(routeSearchInputSchema)
  .withOutput(routeSearchResultSchema)

  // Trace events are appended under the project, so a rename hints there.
  .query("header", { invalidatedBy: [TRACE_NAME_CHANGED_EVENT_TYPE] })
  .withInput(
    z.object({
      projectId: z.string(),
      traceId: z.string(),
      occurredAtMs: z.number().int().optional(),
      full: z.boolean().default(true),
      ...traceTenantShape,
    }),
  )
  .withOutput(traceHeaderSchema)

  .mutation("changeName")
  .withInput(
    z.object({
      projectId: z.string(),
      traceId: z.string(),
      newName: z.string(),
    }),
  )
  .withOutput(tracesChangedNameSchema)

  .mutation("changeMetadata")
  .withInput(
    z.object({
      projectId: z.string(),
      traceId: z.string(),
      metadata: traceMetadataUpdateSchema,
    }),
  )
  .withOutput(traceMetadataResponseSchema)

  .query("evals")
  .withInput(
    z.object({
      projectId: z.string(),
      traceId: z.string(),
      ...traceTenantShape,
    }),
  )
  .withOutput(tracesEvaluationRunsSchema)

  /** The trace's kept Instant Evals results, over its time window (ADR-189 section 3). */
  .query("instantEvalResults")
  .withInput(
    z.object({
      projectId: z.string(),
      traceId: z.string(),
      occurredFrom: z.number().int(),
      occurredUntil: z.number().int(),
      ...traceTenantShape,
    }),
  )
  .withOutput(instantEvalTraceResultSchema.array())

  .query("traceLogs")
  .withInput(
    z.object({
      projectId: z.string(),
      traceId: z.string(),
      ...spanReadHintShape,
    }),
  )
  .withOutput(tracesTraceLogsSchema)

  .query("spansPaginated")
  .withInput(
    z.object({
      projectId: z.string(),
      traceId: z.string(),
      limit: z.number().int().min(1).max(1000).default(250),
      offset: z.number().int().min(0).default(0),
      ...spanReadHintShape,
    }),
  )
  .withOutput(tracesSpansPageSchema)

  .query("spansDelta")
  .withInput(
    z.object({
      projectId: z.string(),
      traceId: z.string(),
      sinceStartTimeMs: z.number(),
      ...spanReadHintShape,
    }),
  )
  .withOutput(tracesSpansDeltaSchema)

  /**
   * One page of the span tree in `(startTimeMs, spanId)` order. Traces can
   * carry 20k-100k+ spans, so the client assembles the tree page by page.
   * `nextCursor` is null on the final page.
   */
  .query("spanTreePaginated")
  .withInput(z.object({ ...spanTreeTransportInputSchema.shape, ...traceTenantShape }))
  .withOutput(spanTreePageSchema)

  /**
   * Spans of a live trace newer than `sinceUpdatedAtMs`, keyed on row
   * version rather than span start so an in-place update (end time,
   * duration, status, cost) is picked up too.
   */
  .query("spanTreeDelta")
  .withInput(z.object({ ...spanTreeDeltaTransportInputSchema.shape, ...traceTenantShape }))
  .withOutput(tracesSpanTreeNodesSchema)

  /**
   * Whole-tree read in one response. The frontend no longer fetches the
   * tree through this — `spanTreePaginated` pages instead — but this stays
   * as that cache entry's type/key anchor.
   */
  .query("spanTree")
  .withInput(
    z.object({
      projectId: z.string(),
      traceId: z.string(),
      ...spanReadHintShape,
    }),
  )
  .withOutput(tracesSpanTreeNodesSchema)

  /**
   * Per-span LangWatch instrumentation signals (prompt, scenario, user,
   * thread, evaluation, rag, metadata, genai) — fired secondarily so the
   * primary `spanTree` query stays cheap.
   */
  .query("spanLangwatchSignals")
  .withInput(
    z.object({
      projectId: z.string(),
      traceId: z.string(),
      ...spanReadHintShape,
    }),
  )
  .withOutput(tracesSpanLangwatchSignalsSchema)

  /**
   * Full span data for every span in a trace — used by the LLM Optimized
   * Trace markdown view to render per-span attributes and input/output.
   * Heavier than spanTree; fetch lazily.
   */
  .query("spansFull")
  .withInput(
    z.object({
      projectId: z.string(),
      traceId: z.string(),
      ...spanReadHintShape,
    }),
  )
  .withOutput(tracesSpanDetailsSchema)

  /** `spansFull` plus the cut when the read's ceiling dropped spans; the trace views read this. */
  .query("spansFullWithTotal")
  .withInput(
    z.object({
      projectId: z.string(),
      traceId: z.string(),
      ...spanReadHintShape,
    }),
  )
  .withOutput(spanDetailsReadSchema)

  /** Agents in the trace and the calls between them, A2A hops included. */
  .query("agentCallGraph")
  .withInput(
    z.object({
      projectId: z.string(),
      traceId: z.string(),
      ...spanReadHintShape,
    }),
  )
  .withOutput(agentCallGraphSchema)

  .query("spanDetail")
  .withInput(
    z.object({
      projectId: z.string(),
      traceId: z.string(),
      spanId: z.string(),
      /** A braided span's owner (ADR-201 §5); absent, the reader's own span. */
      ownerProjectId: z.string().optional(),
      ...spanReadHintShape,
    }),
  )
  .withOutput(spanDetailSchema)

  /**
   * OTel resource attributes + instrumentation scope per span. Surfaced in
   * the drawer's metadata section and as the "scope" chip on traces and
   * spans. Standard span mapping drops both, so this reads them raw.
   */
  .query("resourceInfo")
  .withInput(
    z.object({
      projectId: z.string(),
      traceId: z.string(),
      ...spanReadHintShape,
    }),
  )
  .withOutput(traceResourceInfoSchema)

  /**
   * Trace-level events ({spanId, timestamp, name, attributes}) for the
   * drawer. Split off the header so the header stays a pure summary read.
   */
  .query("traceEvents")
  .withInput(
    z.object({
      projectId: z.string(),
      traceId: z.string(),
      ...spanReadHintShape,
    }),
  )
  .withOutput(tracesTraceEventsSchema)

  /**
   * ADR-201 §7: the braid dialog's counts with the pair's live braids and the draft, and with the
   * live ones alone, the owner's spans read under the owner's proof, and one example trace.
   */
  .query("braidPreview")
  .withInput(braidPreviewInputSchema)
  .withOutput(braidPreviewSchema)

  /** The owner's span attribute keys over the last 7 days, for the condition editor. */
  .query("braidAttributeKeys")
  .withInput(braidAttributeKeysInputSchema)
  .withOutput(braidAttributeKeysSchema)

  /** Each braid's spans in the last 24 hours, counted for the page's own project. */
  .query("braidActivity")
  .withInput(braidActivityInputSchema)
  .withOutput(braidActivitySchema)

  /** One reader trace, the owner's spans marked by the pair's live braids and the draft. */
  .query("braidTestTrace")
  .withInput(braidTestTraceInputSchema)
  .withOutput(braidTestTraceSchema)

  .build();

/** The one public trace read (ADR-057): the share token in the input is the whole authorization. */
const sharedTraceGetInputSchema = z.object({ token: z.string() });

export const sharedTraceTrpc = defineTrpcContract("sharedTrace")
  .query("get")
  .withInput(sharedTraceGetInputSchema)
  .withOutput(sharedTraceDtoSchema)
  .build();

/** Every `spans.*` procedure; both take `traces:view`, since a span is trace content. */
const spanScopeSchema = z.object({ projectId: z.string(), spanId: z.string() });

export const spansTrpc = defineTrpcContract("spans")
  .query("getAllForTrace")
  .withInput(traceScopeSchema)
  .withOutput(spansForTraceSchema)

  .query("getForPromptStudio")
  .withInput(
    z.object({
      ...spanScopeSchema.shape,
      /**
       * The trace the span belongs to, when the link names it: the read then
       * goes through the proof narrowed to the member that holds the trace
       * (ADR-177 block F). A link naming only the span reads the URL project.
       */
      traceId: z.string().min(1).optional(),
      ...spanReadHintShape,
    }),
  )
  .withOutput(promptStudioSpanSchema)
  .build();

/**
 * Every `traceRemoval.*` procedure (ADR-217). Removing a trace needs `traces:delete`; reading a
 * trace's removal state needs `traces:view`. Org-wide procedures cover only the projects where
 * the caller holds `traces:delete`. Spec: modules/trace/specs/trace-removal.feature
 */

const erasureProgress = [
  { event: TRACE_ERASURE_REQUESTED_EVENT_TYPE, scope: "organizationId" },
  { event: TRACE_ERASURE_ERASING_STARTED_EVENT_TYPE, scope: "organizationId" },
  { event: TRACE_ERASURE_TRACES_ERASED_EVENT_TYPE, scope: "organizationId" },
  { event: TRACE_ERASURE_COMPLETED_EVENT_TYPE, scope: "organizationId" },
  { event: TRACE_ERASURE_FAILED_EVENT_TYPE, scope: "organizationId" },
  { event: TRACE_ERASURE_RETRIED_EVENT_TYPE, scope: "organizationId" },
] as const;

export const traceRemovalTrpc = defineTrpcContract("traceRemoval")
  .mutation("archive")
  .withInput(traceSelectionInputSchema)
  .withOutput(traceArchiveResultSchema)

  /** Refuses with `trace_deleted` when any named trace was deleted forever. */
  .mutation("restore")
  .withInput(traceSelectionInputSchema)
  .withOutput(traceRestoreResultSchema)

  .mutation("requestErasure")
  .withInput(traceErasureInputSchema)
  .withOutput(traceErasureFiledSchema)

  /** Counts only; nothing is hidden or deleted. */
  .query("listTracesByUser")
  .withInput(tracesByUserInputSchema)
  .withOutput(tracesByUserSchema)

  /** Refuses with `no_matching_traces` when no trace carries the user ID. */
  .mutation("requestUserErasure")
  .withInput(userErasureInputSchema)
  .withOutput(traceErasureFiledSchema)

  .query("listErasureRequests", { invalidatedBy: erasureProgress })
  .withInput(erasureOrganizationInputSchema)
  .withOutput(erasureRequestListSchema)

  .query("getErasureRequest", { invalidatedBy: erasureProgress })
  .withInput(erasureRequestInputSchema)
  .withOutput(erasureRequestDetailSchema)

  /** Marks a failed request's failed chunks again; a request that is not failed is left alone. */
  .mutation("retryErasure")
  .withInput(erasureRequestInputSchema)
  .withOutput(erasureRetryResultSchema)

  .query("removalState", {
    invalidatedBy: [
      { event: TRACE_ARCHIVED_EVENT_TYPE, scope: "projectId" },
      { event: TRACE_RESTORED_EVENT_TYPE, scope: "projectId" },
      { event: TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE, scope: "projectId" },
    ],
  })
  .withInput(traceRemovalStateInputSchema)
  .withOutput(traceRemovalStateSchema)
  .build();
