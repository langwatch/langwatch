import type { RestTransportRoute } from "@langwatch/api/rest";
/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * Every suite and run-plan run reaches the workflow runner, so each carries `runsCode`.
 */
import type { TrpcProcedureFactory, TrpcProcedureRequest } from "@langwatch/api/trpc";
import { describe, expect, it } from "vitest";

import { createRunPlansRest } from "../run-plans.rest.ts";
import { suiteTrpcTransport } from "../suite.trpc.ts";
import { createSuitesAliasRest } from "../suites-alias.rest.ts";
import { createTestSuitesRest } from "../test-suites.rest.ts";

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

describe("suite runner marks", () => {
  /** @scenario "Every door that reaches the workflow runner carries the runsCode mark" */
  it("marks every suite and run-plan run runsCode, on tRPC and REST", () => {
    expect(runsCode((capture, refuse) => suiteTrpcTransport.router(capture, refuse))).toEqual([
      "run",
      "runAll",
      "runPlan",
    ]);
    expect(
      restRunsCode(
        createSuitesAliasRest().router(),
        createTestSuitesRest().router(),
        createRunPlansRest().router(),
      ),
    ).toEqual(["postApiSuitesByIdRun", "rerunRunPlan", "runRunPlan", "runTestSuite"]);
  });
});
