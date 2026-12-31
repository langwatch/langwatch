/**
 * Seeing which traces an online evaluation picks, testing its judge on them and a short backtest,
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
  onlineEvaluationRestBacktestInputSchema,
  onlineEvaluationRestBacktestResultSchema,
  onlineEvaluationRestDatasetBacktestInputSchema,
  onlineEvaluationRestDatasetBacktestResultSchema,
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
  "Judge calls are paid, so an evaluator that can cost money needs `limitUsd`; the answer says what the run cost. Costs LangWatch cannot read are counted in `unknownCostCalls`, and the limit cannot stop them: those of a workflow, of custom code, of the organization's own decision model and of a model with no known price. Nothing is saved as an evaluation result. Sending the request again judges and pays again, so do not retry it blindly after a lost connection.";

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
  action,
  body,
}: {
  resource?: "online evaluation" | "evaluator";
  action: "test" | "backtest";
  body: Readonly<{ parse(input: unknown): OnlineEvaluationTestSpendingRequest["input"] }>;
}): RestSpendingConfirmation<EvaluationApi> {
  return {
    resource,
    action,
    starts: async ({ app, projectId, input }) => {
      const asked = { projectId, action, input: body.parse(input) };
      const start = await app.previewKeyTestSpending(asked);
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
  .confirmsSpending(runSpends({ action: "test", body: onlineEvaluationRestTestInputSchema }))
  .runsCode()
  .withMiddlewareContext(onlineEvaluationReaderCredential)
  .withOutput(onlineEvaluationRestTestResultSchema)
  .withDocs({
    tags: ["Monitors"],
    summary: "Test an online evaluation on recent traces",
    description: `Run the judge of a saved online evaluation, or of one that is not saved, on the latest traces its query picks. ${SPENDING}`,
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

  .post("/backtest", "postApiMonitorsBacktest")
  .withAudit("monitors.backtest")
  .withSharedPath({
    owner: "monitor",
    reason: "evaluation runs the judge of an online evaluation, and monitor cannot depend on it",
    deprecate: "move under a namespace evaluation owns in the next API version",
  })
  .withInput(onlineEvaluationRestBacktestInputSchema)
  .withPermission(["evaluations:manage", "traces:view", "cost:view"])
  .keepsRecords()
  .spends()
  .confirmsSpending(
    runSpends({ action: "backtest", body: onlineEvaluationRestBacktestInputSchema }),
  )
  .runsCode()
  .withMiddlewareContext(onlineEvaluationReaderCredential)
  .withOutput(onlineEvaluationRestBacktestResultSchema)
  .withDocs({
    tags: ["Monitors"],
    summary: "Backtest an online evaluation on past traces",
    description: `Run the judge on up to 50 past traces and, with \`monitorId\`, compare each answer with the one that evaluation stored for the trace. ${SPENDING}`,
    responses: refusals,
  })
  .handle(({ app, input, scope, signal, assertSpendingCovered }, credential) =>
    app.backtestOnlineEvaluationForKey({
      projectId: scope.id,
      input,
      by: { credential },
      signal,
      onStart: refuseUncovered(assertSpendingCovered),
    }),
  )

  .post("/backtest/dataset", "postApiMonitorsBacktestDataset")
  .withAudit("monitors.backtest")
  .withSharedPath({
    owner: "monitor",
    reason: "evaluation runs the judge of an online evaluation, and monitor cannot depend on it",
    deprecate: "move under a namespace evaluation owns in the next API version",
  })
  .withInput(onlineEvaluationRestDatasetBacktestInputSchema)
  .withPermission(["evaluations:manage", "datasets:view", "cost:view"])
  .keepsRecords()
  .spends()
  .confirmsSpending(
    runSpends({ action: "backtest", body: onlineEvaluationRestDatasetBacktestInputSchema }),
  )
  .runsCode()
  .withMiddlewareContext(onlineEvaluationReaderCredential)
  .withOutput(onlineEvaluationRestDatasetBacktestResultSchema)
  .withDocs({
    tags: ["Monitors"],
    summary: "Backtest an online evaluation on a dataset",
    description: `Run the judge on a dataset's first rows, up to 50, and compare each answer with the expected one. ${SPENDING}`,
    responses: refusals,
  })
  .handle(({ app, input, scope, signal, assertSpendingCovered }, credential) =>
    app.backtestOnlineEvaluationOnDatasetForKey({
      projectId: scope.id,
      input,
      by: { credential },
      signal,
      onStart: refuseUncovered(assertSpendingCovered),
    }),
  )
  .build();
