/**
 * Seeing which traces an online evaluation picks, and testing its judge on them or on a dataset,
 * for a caller with an API key: the page's own runs, under a spending limit.
 * @see modules/evaluation/specs/online-evaluation-test-api.feature
 */
import {
  type AssertSpendingCovered,
  badRequestSchema,
  defineRestRouter,
  documentedResponses,
  MANAGEMENT_API_VERSION,
  type RestSpendingConfirmation,
  type RestSpendingStart,
} from "@langwatch/api/rest";
import {
  EvaluationApi,
  type OnlineEvaluationPaidTest,
  onlineEvaluationRestDatasetTestInputSchema,
  onlineEvaluationRestDatasetTestResultSchema,
  onlineEvaluationRestPreviewInputSchema,
  onlineEvaluationRestPreviewSchema,
  onlineEvaluationRestTestInputSchema,
  onlineEvaluationRestTestResultSchema,
  type OnlineEvaluationTestSpendingRequest,
  type OnlineEvaluationTestStart,
} from "@langwatch/evaluation-contract";

import { testCostSentence } from "../rules/online-evaluation-test-spending.rules.ts";
import { onlineEvaluationReaderCredential } from "./online-evaluation-estimate.rest.ts";

const refusals = documentedResponses({
  402: badRequestSchema,
  403: badRequestSchema,
  404: badRequestSchema,
});

const SPENDING =
  "Judge calls are paid, so an evaluator that can cost money needs `limitUsd`; the answer says what the run cost. Costs LangWatch cannot read are counted in `unknownCostCalls`, and the limit cannot stop them: those of a workflow, of custom code, of the organization's own decision model and of a model with no known price. A topic evaluation groups up to 100 texts in one go, which the limit cannot stop either. Nothing is saved as an evaluation result. Sending the request again judges and pays again, so do not retry it blindly after a lost connection.";

/** What the card says of a paid run, and what its Yes covers. */
function cardOf(start: OnlineEvaluationPaidTest): RestSpendingStart {
  const { subject: resource, name, runsOn } = start;
  return { resource, name, cost: testCostSentence(start), runsOn };
}

/** Refuses a run unless its card said what it starts now; one that costs nothing goes on. */
export const refuseUncovered =
  (assertSpendingCovered: AssertSpendingCovered): ((start: OnlineEvaluationTestStart) => void) =>
  (start) =>
    assertSpendingCovered(start.isPaid ? cardOf(start) : null);

/**
 * Asks the person before Langy's key starts a run that can cost money, with what it judges and
 * its limit. A run that costs nothing, or that would be refused, asks nothing.
 */
export function runSpends({
  resource = "online evaluation",
  body,
}: {
  resource?: "online evaluation" | "evaluator";
  body: Readonly<{ parse(input: unknown): OnlineEvaluationTestSpendingRequest["input"] }>;
}): RestSpendingConfirmation<EvaluationApi> {
  return {
    resource,
    action: "test",
    starts: async ({ app, projectId, input }) => {
      const start = await app.previewKeyTestSpending({ projectId, input: body.parse(input) });
      return start.isPaid ? cardOf(start) : null;
    },
  };
}

export const onlineEvaluationTestRest = defineRestRouter(EvaluationApi)
  .withNamespace("monitors")
  .withVersion(MANAGEMENT_API_VERSION)
  .withCredential("project")

  .post("/preview-traces", "postApiMonitorsPreview")
  .keepsRecords()
  .withSharedPath({
    owner: "monitor",
    reason: "evaluation reads the traces a query picks, and monitor cannot depend on it",
    deprecate: "move under a namespace evaluation owns in the next API version",
  })
  .withInput(onlineEvaluationRestPreviewInputSchema)
  .withPermission(["evaluations:manage", "traces:view"])
  .withoutAudit("read sent as a POST")
  .withMiddlewareContext(onlineEvaluationReaderCredential)
  .withOutput(onlineEvaluationRestPreviewSchema)
  .withDocs({
    tags: ["Monitors"],
    summary: "Preview the traces an online evaluation picks",
    description:
      "List the latest traces a saved online evaluation, or a query that is not saved, picks, with the variables its evaluator would read. At conversation level each trace stands for the conversation it ends. No judge runs and nothing is spent. Text is read as this key may see it, and `contentHidden` is true when the project hides captured content from it.",
    responses: refusals,
  })
  .handle(({ app, input, scope, signal }, credential) =>
    app.previewOnlineEvaluationForKey({
      projectId: scope.id,
      input,
      by: { credential },
      signal,
    }),
  )

  .post("/test", "postApiMonitorsTest")
  .withAudit("monitors.test")
  .withSharedPath({
    owner: "monitor",
    reason: "evaluation runs the judge of an online evaluation, and monitor cannot depend on it",
    deprecate: "move under a namespace evaluation owns in the next API version",
  })
  .withInput(onlineEvaluationRestTestInputSchema)
  .withPermission(["evaluations:manage", "traces:view", "cost:view"])
  .keepsRecords()
  .spends()
  .confirmsSpending(runSpends({ body: onlineEvaluationRestTestInputSchema }))
  .runsCode()
  .withMiddlewareContext(onlineEvaluationReaderCredential)
  .withOutput(onlineEvaluationRestTestResultSchema)
  .withDocs({
    tags: ["Monitors"],
    summary: "Test an online evaluation on your traces",
    description: `Run the judge of a saved online evaluation, or of one that is not saved, on the latest traces its query picks. With \`monitorId\` each answer is set beside the one that evaluation stored for the trace, in \`previous\` and \`agrees\`. ${SPENDING}`,
    responses: refusals,
  })
  .handle(({ app, input, scope, signal, assertSpendingCovered }, credential) =>
    app.testOnlineEvaluationForKey({
      projectId: scope.id,
      input,
      by: { credential },
      signal,
      onStart: refuseUncovered(assertSpendingCovered),
    }),
  )

  .post("/test/dataset", "postApiMonitorsTestDataset")
  .withAudit("monitors.test")
  .withSharedPath({
    owner: "monitor",
    reason: "evaluation runs the judge of an online evaluation, and monitor cannot depend on it",
    deprecate: "move under a namespace evaluation owns in the next API version",
  })
  .withInput(onlineEvaluationRestDatasetTestInputSchema)
  .withPermission(["evaluations:manage", "datasets:view", "cost:view"])
  .keepsRecords()
  .spends()
  .confirmsSpending(runSpends({ body: onlineEvaluationRestDatasetTestInputSchema }))
  .runsCode()
  .withMiddlewareContext(onlineEvaluationReaderCredential)
  .withOutput(onlineEvaluationRestDatasetTestResultSchema)
  .withDocs({
    tags: ["Monitors"],
    summary: "Test an online evaluation on a dataset",
    description: `Run the judge on a dataset's first rows, up to 50, and compare each answer with the expected one. ${SPENDING}`,
    responses: refusals,
  })
  .handle(({ app, input, scope, signal, assertSpendingCovered }, credential) =>
    app.testOnlineEvaluationOnDatasetForKey({
      projectId: scope.id,
      input,
      by: { credential },
      signal,
      onStart: refuseUncovered(assertSpendingCovered),
    }),
  )
  .build();
