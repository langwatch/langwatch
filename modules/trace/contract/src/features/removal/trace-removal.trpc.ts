/**
 * Every `traceRemoval.*` procedure (ADR-217). Removing a trace needs `traces:delete`; reading a
 * trace's removal state needs `traces:view`. Org-wide procedures cover only the projects where
 * the caller holds `traces:delete`. Spec: modules/trace/specs/trace-removal.feature
 */
import { defineTrpcContract } from "@langwatch/module";

import {
  TRACE_ARCHIVED_EVENT_TYPE,
  TRACE_ERASURE_COMPLETED_EVENT_TYPE,
  TRACE_ERASURE_ERASING_STARTED_EVENT_TYPE,
  TRACE_ERASURE_FAILED_EVENT_TYPE,
  TRACE_ERASURE_REQUESTED_EVENT_TYPE,
  TRACE_ERASURE_RETRIED_EVENT_TYPE,
  TRACE_ERASURE_TRACES_ERASED_EVENT_TYPE,
  TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
  TRACE_RESTORED_EVENT_TYPE,
} from "./trace-removal.events.ts";
import {
  erasureOrganizationInputSchema,
  erasureRequestDetailSchema,
  erasureRequestInputSchema,
  erasureRequestListSchema,
  erasureRetryResultSchema,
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
} from "./trace-removal.schemas.ts";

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
  .query("findTracesByUser")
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
