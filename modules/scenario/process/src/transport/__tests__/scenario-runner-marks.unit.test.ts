import type { RestTransportRoute } from "@langwatch/api/rest";
/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * Running a scenario and testing an agent reach the workflow runner, so each carries `runsCode`.
 */
import type { TrpcProcedureFactory, TrpcProcedureRequest } from "@langwatch/api/trpc";
import { describe, expect, it } from "vitest";

import { scenarioAgentTestRest } from "../scenario-agent-test.rest.ts";
import { scenarioTrpcTransport } from "../scenario.trpc.ts";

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

describe("scenario runner marks", () => {
  /** @scenario "Every door that reaches the workflow runner carries the runsCode mark" */
  it("marks the scenario run and every agent test runsCode, and nothing else", () => {
    expect(runsCode((capture, refuse) => scenarioTrpcTransport.router(capture, refuse))).toEqual([
      "run",
      "testAgentRun",
      "testAgentTurn",
      "testHttpAgent",
    ]);
    expect(restRunsCode(scenarioAgentTestRest.router())).toEqual(["testAgent"]);
  });
});
