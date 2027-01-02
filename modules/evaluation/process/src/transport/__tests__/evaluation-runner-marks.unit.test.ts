import type { RestTransportRoute } from "@langwatch/api/rest";
/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * Running an evaluation, and warming the runner for one, reach the workflow runner: each carries
 * `runsCode`.
 */
import type { TrpcProcedureFactory, TrpcProcedureRequest } from "@langwatch/api/trpc";
import { describe, expect, it } from "vitest";

import { evaluationTrpcTransport } from "../evaluation.trpc.ts";
import { evaluationsLegacyRest } from "../evaluations-legacy.rest.ts";

type RouterRead = (capture: TrpcProcedureFactory<object>, refuse: () => never) => unknown;

/** The procedures marked `runsCode`, by member name, read without running one. */
function runsCode(read: RouterRead): string[] {
  const marked: string[] = [];
  const capture: TrpcProcedureFactory<object> = {
    procedure: (request: TrpcProcedureRequest<object>) => {
      if (request.runsCode)
        marked.push(request.procedure.slice(request.procedure.lastIndexOf(".") + 1));
    },
    router: (record) => record,
  };
  read(capture, () => {
    throw new Error("no procedure runs while its declaration is read");
  });
  return marked.toSorted();
}

/** The REST operations marked `runsCode`. */
function restRunsCode(
  ...routers: readonly Readonly<{ routes: readonly RestTransportRoute<unknown>[] }>[]
): string[] {
  return routers
    .flatMap((router) => router.routes)
    .filter((route) => route.runsCode)
    .map((route) => route.operation)
    .toSorted();
}

describe("evaluation runner marks", () => {
  /** @scenario "Every door that reaches the workflow runner carries the runsCode mark" */
  it("marks the evaluation run, the draft test, the run over past traces, the warmup and every legacy evaluate runsCode", () => {
    expect(runsCode((capture, refuse) => evaluationTrpcTransport.router(capture, refuse))).toEqual([
      "backtestOnlineEvaluation",
      "backtestOnlineEvaluationOnTraces",
      "runEvaluation",
      "startOnlineEvaluationBackfill",
      "testEvaluator",
      "testOnlineEvaluation",
      "warmupLambda",
    ]);
    expect(restRunsCode(evaluationsLegacyRest.router())).toEqual([
      "postApiEvaluationsByEvaluatorBySubpathEvaluate",
      "postApiEvaluationsByEvaluatorEvaluate",
      "postApiGuardrailsByEvaluatorBySubpathEvaluate",
      "postApiGuardrailsByEvaluatorEvaluate",
    ]);
  });
});
