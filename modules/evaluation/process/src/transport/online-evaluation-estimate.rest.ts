/**
 * `POST /api/v1/monitors/estimate`: what a draft online evaluation matches and costs a day, for
 * a caller with an API key. The editor's own count (ADR-243): numbers and issues, never content.
 */
import { findPreconditionProblems } from "@langwatch/analytics-contract";
import {
  defineMiddlewareContext,
  defineRestRouter,
  MANAGEMENT_API_VERSION,
} from "@langwatch/api/rest";
import {
  EvaluationApi,
  onlineEvaluationEstimateInputSchema,
  onlineEvaluationEstimateSchema,
} from "@langwatch/evaluation-contract";
import { instantEvalRestCredentialSchema } from "@langwatch/instant-eval-contract";

/** The credential a request arrived on: the estimate counts what that key may read. */
export const onlineEvaluationEstimateCredential = defineMiddlewareContext(
  "onlineEvaluationEstimateCredential",
  instantEvalRestCredentialSchema,
);

/** A batch reads no conditions, so only a level that runs them refuses one no run can apply. */
const estimateBodySchema = onlineEvaluationEstimateInputSchema
  .omit({ projectId: true })
  .superRefine(({ level, preconditions }, ctx) => {
    if (level === "batch") return;
    for (const { path, message } of findPreconditionProblems(preconditions)) {
      ctx.addIssue({ code: "custom", path: ["preconditions", ...path], message });
    }
  });

export const onlineEvaluationEstimateRest = defineRestRouter(EvaluationApi)
  .withNamespace("monitors")
  .withVersion(MANAGEMENT_API_VERSION)
  .withCredential("project")

  .post("/estimate", "postApiMonitorsEstimate")
  .keepsRecords()
  .withSharedPath({
    owner: "monitor",
    reason: "evaluation counts and prices a draft, and monitor cannot depend on it",
    deprecate: "move under a namespace evaluation owns in the next API version",
  })
  .withInput(estimateBodySchema)
  .withPermission(["evaluations:view", "traces:view"])
  .withoutAudit("read sent as a POST")
  .withMiddlewareContext(onlineEvaluationEstimateCredential)
  .withOutput(onlineEvaluationEstimateSchema)
  .withDocs({
    tags: ["Monitors"],
    summary: "Count what a query matches",
    description:
      "Count what a draft online evaluation matches a day and what judging it costs, before saving it. Counts the last 7 days, or the last day when the project sends over 100,000 traces a day; `isAtLeast` marks a count that stopped at its limit. `preconditions` counts only the matches that also meet the monitor's own conditions, as a run checks them; a batch ignores them. An invalid query answers 200 with `valid: false` and its issues. No trace content is returned. Answers are cached for 5 minutes and count against the project's LangWatchQL rate limit.",
  })
  .handle(({ app, input, scope }, credential) =>
    app.estimateOnlineEvaluationCost({ ...input, projectId: scope.id }, { credential }),
  )
  .build();
