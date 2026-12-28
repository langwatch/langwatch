/**
 * What online evaluations answered, for a caller with an API key: the reads of the list and the
 * Results tab (ADR-245), under the same permission and limits.
 * @see modules/evaluation/specs/online-evaluation-results-api.feature
 */
import {
  badRequestSchema,
  defineRestRouter,
  documentedResponses,
  MANAGEMENT_API_VERSION,
} from "@langwatch/api/rest";
import {
  EvaluationApi,
  onlineEvaluationBatchesSchema,
  onlineEvaluationLatestResultsSchema,
  onlineEvaluationRestBatchesQuerySchema,
  onlineEvaluationRestLatestQuerySchema,
  onlineEvaluationRestParamsSchema,
  onlineEvaluationRestResultsQuerySchema,
  onlineEvaluationRestSummariesQuerySchema,
  onlineEvaluationRestTopicsQuerySchema,
  onlineEvaluationRestWindowOf,
  onlineEvaluationResultsSchema,
  onlineEvaluationSummariesSchema,
  onlineEvaluationTopicsSchema,
} from "@langwatch/evaluation-contract";
import { nowInstant } from "@langwatch/time";

import { onlineEvaluationReaderCredential } from "./online-evaluation-estimate.rest.ts";

const notFound = documentedResponses({ 404: badRequestSchema });

const windowOf = (query: { days?: number; start?: number; end?: number }) =>
  onlineEvaluationRestWindowOf({ query, nowMs: nowInstant().epochMilliseconds });

export const onlineEvaluationResultsRest = defineRestRouter(EvaluationApi)
  .withNamespace("monitors")
  .withVersion(MANAGEMENT_API_VERSION)
  .withCredential("project")

  .get("/results/summary", "getApiMonitorsResultsSummary")
  .withSharedPath({
    owner: "monitor",
    reason: "evaluation keeps the results of an online evaluation, and monitor cannot depend on it",
    deprecate: "move under a namespace evaluation owns in the next API version",
  })
  .withQuery(onlineEvaluationRestSummariesQuerySchema)
  .withPermission("evaluations:view")
  // Each evaluation answers the stored text of its most common skip.
  .servesContent()
  .withMiddlewareContext(onlineEvaluationReaderCredential)
  .withOutput(onlineEvaluationSummariesSchema)
  .withDocs({
    tags: ["Monitors"],
    summary: "Read every online evaluation's week",
    description:
      "Read the runs, result, cost and prompt cache share of every online evaluation in the project over the last seven days, one point a day. Times are epoch milliseconds. Details, error text and reasons are left out, and `contentHidden` is true, for a key the project's captured content is hidden from. Costs are null, and `costHidden` is true, without cost:view.",
  })
  .handle(({ app, input, scope }, credential) =>
    app.listOnlineEvaluationSummaries({ ...input, projectId: scope.id }, { credential }),
  )

  .get("/:monitorId/results", "getApiMonitorsByMonitorIdResults")
  .withSharedPath({
    owner: "monitor",
    reason: "evaluation keeps the results of an online evaluation, and monitor cannot depend on it",
    deprecate: "move under a namespace evaluation owns in the next API version",
  })
  .withParams(onlineEvaluationRestParamsSchema)
  .withQuery(onlineEvaluationRestResultsQuerySchema)
  .withPermission("evaluations:view")
  // The reasons quote stored error and skip text.
  .servesContent()
  .withMiddlewareContext(onlineEvaluationReaderCredential)
  .withOutput(onlineEvaluationResultsSchema)
  .withDocs({
    tags: ["Monitors"],
    summary: "Read an online evaluation's results",
    description:
      "Read one online evaluation over a window: totals, the chart by hour, day or week, each evaluator version, the score spread and the most frequent error and skip texts. Times are epoch milliseconds. Details, error text and reasons are left out, and `contentHidden` is true, for a key the project's captured content is hidden from. Costs are null, and `costHidden` is true, without cost:view.",
    responses: notFound,
  })
  .handle(({ app, input: { monitorId, timeZone, ...query }, scope }, credential) =>
    app.getOnlineEvaluationResults(
      { projectId: scope.id, monitorId, timeZone, ...windowOf(query) },
      { credential },
    ),
  )

  .get("/:monitorId/results/latest", "getApiMonitorsByMonitorIdResultsLatest")
  .withSharedPath({
    owner: "monitor",
    reason: "evaluation keeps the results of an online evaluation, and monitor cannot depend on it",
    deprecate: "move under a namespace evaluation owns in the next API version",
  })
  .withParams(onlineEvaluationRestParamsSchema)
  .withQuery(onlineEvaluationRestLatestQuerySchema)
  .withPermission("evaluations:view")
  // Each result answers the judge's explanation or its error text.
  .servesContent()
  .withMiddlewareContext(onlineEvaluationReaderCredential)
  .withOutput(onlineEvaluationLatestResultsSchema)
  .withDocs({
    tags: ["Monitors"],
    summary: "List an online evaluation's latest results",
    description:
      "List one online evaluation's newest results, each with its trace, conversation, status and verdict, score or label. Send failed=true to list only what answered fail or ended with an error. Times are epoch milliseconds. Details and error text are left out, and `contentHidden` is true, for a key the project's captured content is hidden from.",
    responses: notFound,
  })
  .handle(({ app, input: { monitorId, limit, failed, ...query }, scope }, credential) =>
    app.listOnlineEvaluationLatestResults(
      {
        projectId: scope.id,
        monitorId,
        limit,
        failedOnly: failed === "true",
        ...windowOf(query),
      },
      { credential },
    ),
  )

  .get("/:monitorId/batches", "getApiMonitorsByMonitorIdBatches")
  .withSharedPath({
    owner: "monitor",
    reason: "evaluation keeps the results of an online evaluation, and monitor cannot depend on it",
    deprecate: "move under a namespace evaluation owns in the next API version",
  })
  .withParams(onlineEvaluationRestParamsSchema)
  .withQuery(onlineEvaluationRestBatchesQuerySchema)
  .withPermission("evaluations:view")
  // A failed batch answers its stored error text.
  .servesContent()
  .withMiddlewareContext(onlineEvaluationReaderCredential)
  .withOutput(onlineEvaluationBatchesSchema)
  .withDocs({
    tags: ["Monitors"],
    summary: "List a batch evaluation's batches",
    description:
      "List the batches of an online evaluation at batch level, newest first: the period each one read, its status, and how many items it matched, sent, judged, skipped and failed. Times are epoch milliseconds. Error text is left out, and `contentHidden` is true, for a key the project's captured content is hidden from.",
    responses: notFound,
  })
  .handle(({ app, input: { monitorId, limit }, scope }, credential) =>
    app.listOnlineEvaluationBatches({ projectId: scope.id, monitorId, limit }, { credential }),
  )

  .get("/:monitorId/topics", "getApiMonitorsByMonitorIdTopics")
  .withSharedPath({
    owner: "monitor",
    reason: "evaluation keeps the results of an online evaluation, and monitor cannot depend on it",
    deprecate: "move under a namespace evaluation owns in the next API version",
  })
  .withParams(onlineEvaluationRestParamsSchema)
  .withQuery(onlineEvaluationRestTopicsQuerySchema)
  .withPermission("evaluations:view")
  // Topic names are written from what users said.
  .servesContent()
  .withOutput(onlineEvaluationTopicsSchema)
  .withDocs({
    tags: ["Monitors"],
    summary: "Read a topic evaluation's topics",
    description:
      "Read the topics a topic clustering evaluation put its items in over a window, largest first, with each topic's share and the share another evaluation passed. Times are epoch milliseconds.",
    responses: notFound,
  })
  .handle(({ app, input: { monitorId, outcomeMonitorId, ...query }, scope }) =>
    app.listOnlineEvaluationTopics({
      projectId: scope.id,
      monitorId,
      ...windowOf(query),
      ...(outcomeMonitorId ? { outcomeMonitorId } : {}),
    }),
  )
  .build();
