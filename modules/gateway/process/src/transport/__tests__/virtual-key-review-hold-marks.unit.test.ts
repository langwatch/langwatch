/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * Creating or rotating a virtual key carries `mintsCredential` on tRPC and REST, so an account
 * under sign-up review is held from the gateway's paid path until accepted (ADR-219 decision 3).
 */
import type { TrpcProcedureFactory, TrpcProcedureRequest } from "@langwatch/api/trpc";
import { describe, expect, it } from "vitest";

import { gatewayPlatformRest } from "../gateway-platform.rest.ts";
import { virtualKeyTrpcTransport } from "../virtual-key.trpc.ts";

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

describe("virtual key review hold marks", () => {
  /** @scenario "Creating keys, saving a provider credential, webhooks and model calls carry their marks" */
  it("marks create and rotate mintsCredential, on tRPC and REST", () => {
    const procedures = declared((capture, refuse) =>
      virtualKeyTrpcTransport.router(capture, refuse),
    );
    const routes = gatewayPlatformRest.router().routes;
    const restMints = ["postApiGatewayV1VirtualKeys", "postApiGatewayV1VirtualKeysByIdRotate"];

    expect(
      ["create", "rotate"].filter((name) => procedures.get(name)?.mintsCredential !== true),
    ).toEqual([]);
    expect(
      restMints.filter(
        (operation) =>
          routes.find((route) => route.operation === operation)?.mintsCredential !== true,
      ),
    ).toEqual([]);
  });
});
