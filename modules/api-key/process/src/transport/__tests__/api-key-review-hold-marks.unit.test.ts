/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * Every door that creates an API key carries `mintsCredential`, so an account under sign-up review
 * is held from it (ADR-223 decision 3).
 */
import type { TrpcProcedureFactory, TrpcProcedureRequest } from "@langwatch/api/trpc";
import { describe, expect, it } from "vitest";

import { apiKeyRest } from "../api-key.rest.ts";
import { apiKeyTrpcTransport } from "../api-key.trpc.ts";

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

describe("API key review hold marks", () => {
  /** @scenario "Creating keys, saving a provider credential, webhooks and model calls carry their marks" */
  it("marks every API key create mintsCredential, on tRPC and REST", () => {
    const procedures = declared((capture, refuse) => apiKeyTrpcTransport.router(capture, refuse));
    const routes = apiKeyRest.router().routes;
    const restMints = ["createApiKey", "createIngestionApiKey", "createFullAccessApiKey"];

    expect(procedures.get("create")?.mintsCredential).toBe(true);
    expect(
      restMints.filter(
        (operation) =>
          routes.find((route) => route.operation === operation)?.mintsCredential !== true,
      ),
    ).toEqual([]);
  });
});
