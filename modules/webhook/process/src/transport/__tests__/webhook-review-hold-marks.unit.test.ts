/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * Creating a webhook endpoint, or moving where it delivers, carries `sendsToUrl` on tRPC and REST,
 * so an account under sign-up review is held from it (ADR-223 decision 3).
 */
import type { TrpcProcedureFactory, TrpcProcedureRequest } from "@langwatch/api/trpc";
import { describe, expect, it } from "vitest";

import { webhookEndpointTrpcTransport } from "../webhook-endpoint.trpc.ts";
import { webhookRest } from "../webhook.rest.ts";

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

describe("webhook review hold marks", () => {
  /** @scenario "Creating keys, saving a provider credential, webhooks and model calls carry their marks" */
  it("marks every create sendsToUrl and an update that names an address", () => {
    const procedures = declared((capture, refuse) =>
      webhookEndpointTrpcTransport.router(capture, refuse),
    );
    const routes = webhookRest.router().routes;
    const restWhen = (operation: string) =>
      routes.find((route) => route.operation === operation)?.sendsToUrl?.when;

    expect({
      trpcCreate: procedures.get("create")?.sendsToUrl?.when({ organizationId: "org_acme" }),
      trpcUpdate: procedures.get("update")?.sendsToUrl?.when({ url: "https://hooks.example.test" }),
      trpcRename: procedures.get("update")?.sendsToUrl?.when({ enabledEvents: [] }),
      restCreate: restWhen("postApiWebhooksV1Endpoints")?.({ url: "https://hooks.example.test" }),
      restUpdate: restWhen("patchApiWebhooksV1EndpointsById")?.({ url: "https://h.example.test" }),
    }).toEqual({
      trpcCreate: true,
      trpcUpdate: true,
      trpcRename: false,
      restCreate: true,
      restUpdate: true,
    });
  });
});
