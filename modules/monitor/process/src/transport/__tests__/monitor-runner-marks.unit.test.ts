import type { RestTransportRoute } from "@langwatch/api/rest";
/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * A monitor runs its evaluators on every trace, through the workflow runner: saving one carries
 * `runsCode`.
 */
import type { TrpcProcedureFactory, TrpcProcedureRequest } from "@langwatch/api/trpc";
import { describe, expect, it } from "vitest";

import { createMonitorsRest } from "../monitor.rest.ts";
import { monitorTrpcTransport } from "../monitor.trpc.ts";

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

describe("monitor runner marks", () => {
  /** @scenario "Every door that reaches the workflow runner carries the runsCode mark" */
  it("marks creating, changing, switching and copying a monitor runsCode", () => {
    expect(runsCode((capture, refuse) => monitorTrpcTransport.router(capture, refuse))).toEqual([
      "applyTemplates",
      "copy",
      "create",
      "patch",
      "toggle",
      "update",
    ]);
    expect(restRunsCode(createMonitorsRest().router())).toEqual([
      "patchApiMonitorsById",
      "postApiMonitors",
      "postApiMonitorsByIdToggle",
      "postApiMonitorsTemplatesApply",
    ]);
  });
});
