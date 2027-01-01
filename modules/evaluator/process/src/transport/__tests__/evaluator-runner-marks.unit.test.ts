import type { RestTransportRoute } from "@langwatch/api/rest";
/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * An evaluator may run code or wrap a workflow, which grades runs through the workflow runner:
 * saving one carries `runsCode`.
 */
import type { TrpcProcedureFactory, TrpcProcedureRequest } from "@langwatch/api/trpc";
import { describe, expect, it } from "vitest";

import { createEvaluatorRest } from "../evaluator.rest.ts";
import { evaluatorTrpcTransport } from "../evaluator.trpc.ts";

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

describe("evaluator runner marks", () => {
  /** @scenario "Every door that reaches the workflow runner carries the runsCode mark" */
  it("marks creating, changing, restoring and copying an evaluator, and saving a workflow as one, runsCode", () => {
    expect(runsCode((capture, refuse) => evaluatorTrpcTransport.router(capture, refuse))).toEqual([
      "copy",
      "create",
      "toggleSaveAsEvaluator",
      "update",
    ]);
    expect(restRunsCode(createEvaluatorRest().router())).toEqual([
      "postApiEvaluators",
      "postApiEvaluatorsVersionRestore",
      "putApiEvaluatorsById",
    ]);
  });
});
