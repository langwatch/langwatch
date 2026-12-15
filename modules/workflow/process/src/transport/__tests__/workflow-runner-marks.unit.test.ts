import type { RestTransportRoute } from "@langwatch/api/rest";
/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * Running, executing, optimising and studio-running a workflow reach the runner: each carries
 * `runsCode`.
 */
import type { TrpcProcedureFactory, TrpcProcedureRequest } from "@langwatch/api/trpc";
import { describe, expect, it } from "vitest";

import { workflowExecuteSyncRest } from "../workflow-execute-sync.rest.ts";
import { workflowOptimizationTrpcTransport } from "../workflow-optimization.trpc.ts";
import { workflowRunRest } from "../workflow-run.rest.ts";
import { workflowStudioRest } from "../workflow-studio.rest.ts";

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

describe("workflow runner marks", () => {
  /** @scenario "Every door that reaches the workflow runner carries the runsCode mark" */
  it("marks each workflow run door runsCode, and the code completion not", () => {
    expect(
      runsCode((capture, refuse) => workflowOptimizationTrpcTransport.router(capture, refuse)),
    ).toEqual(["chat"]);
    expect(
      restRunsCode(
        workflowStudioRest.router(),
        workflowRunRest.router(),
        workflowExecuteSyncRest.router(),
      ),
    ).toEqual([
      "postApiOptimizationByWorkflowIdByVersionId",
      "postApiScenarioExecuteSync",
      "postApiWorkflowsByWorkflowIdByVersionIdRun",
      "postApiWorkflowsByWorkflowIdRun",
      "postWorkflowStudioEvent",
    ]);
  });
});
