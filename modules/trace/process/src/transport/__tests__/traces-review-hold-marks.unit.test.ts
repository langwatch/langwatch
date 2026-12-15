/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * The AI search and action procedures ask the project's model, so each carries `spends`.
 */
import type { TrpcProcedureFactory, TrpcProcedureRequest } from "@langwatch/api/trpc";
import { describe, expect, it } from "vitest";

import { tracesTrpcTransport } from "../traces.trpc.ts";

type RouterRead = (capture: TrpcProcedureFactory<object>, refuse: () => never) => unknown;

/** Each procedure's declared request, by member name, read without running one. */
function declared(read: RouterRead): ReadonlyMap<string, TrpcProcedureRequest<object>> {
  const requests = new Map<string, TrpcProcedureRequest<object>>();
  const capture: TrpcProcedureFactory<object> = {
    procedure: (request) =>
      requests.set(request.procedure.slice(request.procedure.lastIndexOf(".") + 1), request),
    router: (record) => record,
  };
  read(capture, () => {
    throw new Error("no procedure runs while its declaration is read");
  });
  return requests;
}

describe("traces review hold marks", () => {
  /** @scenario "Creating keys, saving a provider credential, webhooks and model calls carry their marks" */
  it("marks the AI query, AI action and route search spends", () => {
    const requests = declared((capture, refuse) => tracesTrpcTransport.router(capture, refuse));

    expect({
      aiQuery: requests.get("aiQuery")?.spends,
      aiAction: requests.get("aiAction")?.spends,
      routeSearch: requests.get("routeSearch")?.spends,
    }).toEqual({ aiQuery: true, aiAction: true, routeSearch: true });
  });
});
