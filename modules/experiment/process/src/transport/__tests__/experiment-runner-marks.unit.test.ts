import type { RestTransportRoute } from "@langwatch/api/rest";
/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * Running an experiment, and saving one as a monitor, reach the workflow runner: each carries
 * `runsCode`.
 */
import type { TrpcProcedureFactory, TrpcProcedureRequest } from "@langwatch/api/trpc";
import { describe, expect, it } from "vitest";

import { experimentDatasetEvaluationRest } from "../experiment-dataset-evaluation.rest.ts";
import {
  experimentV3LegacyRest,
  experimentWorkbenchRunLegacyRest,
} from "../experiment-v3-legacy.rest.ts";
import { experimentV3Rest } from "../experiment-v3.rest.ts";
import { experimentWorkbenchRunRest } from "../experiment-workbench-run.rest.ts";
import { experimentWorkflowEvaluationRest } from "../experiment-workflow-evaluation.rest.ts";
import { experimentTrpcTransport } from "../experiment.trpc.ts";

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

describe("experiment runner marks", () => {
  /** @scenario "Every door that reaches the workflow runner carries the runsCode mark" */
  it("marks every experiment run and the save as a monitor runsCode", () => {
    expect(runsCode((capture, refuse) => experimentTrpcTransport.router(capture, refuse))).toEqual([
      "saveAsMonitor",
    ]);
    expect(
      restRunsCode(
        experimentWorkflowEvaluationRest.router(),
        experimentDatasetEvaluationRest.router(),
        experimentWorkbenchRunRest.router(),
        experimentV3LegacyRest.router(),
        experimentWorkbenchRunLegacyRest.router(),
        experimentV3Rest.router(),
      ),
    ).toEqual([
      "executeEvaluationsV3Experiment",
      "executeExperiment",
      "postApiDatasetEvaluate",
      "postApiEvaluationsV3BySlugRun",
      "postApiExperimentsBySlugRun",
      "postApiWorkflowsByIdEvaluate",
    ]);
  });
});
