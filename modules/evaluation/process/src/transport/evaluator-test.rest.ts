/**
 * Trying an evaluator on rows the caller typed, for a caller with an API key: the page's own run,
 * under a spending limit.
 * @see modules/evaluation/specs/evaluator-test-api.feature
 */
import {
  badRequestSchema,
  defineRestRouter,
  documentedResponses,
  MANAGEMENT_API_VERSION,
} from "@langwatch/api/rest";
import {
  EvaluationApi,
  evaluatorRestTestInputSchema,
  evaluatorRestTestResultSchema,
} from "@langwatch/evaluation-contract";

import { onlineEvaluationReaderCredential } from "./online-evaluation-estimate.rest.ts";
import { refuseUncovered, runSpends } from "./online-evaluation-test.rest.ts";

export const evaluatorTestRest = defineRestRouter(EvaluationApi)
  .withNamespace("evaluators")
  .withVersion(MANAGEMENT_API_VERSION)
  .withCredential("project")

  .post("/test", "postApiEvaluatorsTest")
  .withAudit("evaluators.test")
  .withSharedPath({
    owner: "evaluator",
    reason: "evaluation runs the evaluator, and evaluator cannot depend on it",
    deprecate: "move under a namespace evaluation owns in the next API version",
  })
  .withInput(evaluatorRestTestInputSchema)
  .withPermission(["evaluations:manage", "traces:view", "cost:view"])
  .keepsRecords()
  .spends()
  .confirmsSpending(
    runSpends({ resource: "evaluator", action: "test", body: evaluatorRestTestInputSchema }),
  )
  .runsCode()
  .withMiddlewareContext(onlineEvaluationReaderCredential)
  .withOutput(evaluatorRestTestResultSchema)
  .withDocs({
    tags: ["Evaluators"],
    summary: "Test an evaluator on rows you send",
    description:
      "Run a saved evaluator, at its latest version, a label or a version, or one that is not saved, on up to 50 rows, and compare each answer with the expected one. Judge calls are paid, so an evaluator that can cost money needs `limitUsd`; the answer says what the run cost. Costs LangWatch cannot read are counted in `unknownCostCalls`, and the limit cannot stop them: those of a workflow, of custom code, of the organization's own decision model and of a model with no known price. Nothing is saved as an evaluation result. Sending the request again judges and pays again, so do not retry it blindly after a lost connection.",
    responses: documentedResponses({
      402: badRequestSchema,
      403: badRequestSchema,
      404: badRequestSchema,
    }),
  })
  .handle(({ app, input, scope, signal, assertSpendingCovered }, credential) =>
    app.testEvaluatorForKey({
      projectId: scope.id,
      input,
      by: { credential },
      signal,
      onStart: refuseUncovered(assertSpendingCovered),
    }),
  )
  .build();
