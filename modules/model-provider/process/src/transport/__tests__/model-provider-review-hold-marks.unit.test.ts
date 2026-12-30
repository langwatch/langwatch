/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * Saving a provider credential carries `sendsToUrl` for every save, and a model call on the
 * platform's keys carries `spends`, so an account under sign-up review is held from both.
 */
import type { TrpcProcedureFactory, TrpcProcedureRequest } from "@langwatch/api/trpc";
import { describe, expect, it } from "vitest";

import { modelProviderRest } from "../model-provider.rest.ts";
import { modelProviderTrpcTransport } from "../model-provider.trpc.ts";
import { playgroundRest } from "../playground.rest.ts";
import { translateTrpcTransport } from "../translate.trpc.ts";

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

describe("model provider review hold marks", () => {
  /** @scenario "Creating keys, saving a provider credential, webhooks and model calls carry their marks" */
  it("marks every provider save sendsToUrl, keys left out included, on tRPC and REST", () => {
    const update = declared((capture, refuse) =>
      modelProviderTrpcTransport.router(capture, refuse),
    ).get("update");
    const put = modelProviderRest
      .router()
      .routes.find((route) => route.operation === "putApiModelProvidersByProvider");

    expect(update?.sendsToUrl?.when({ projectId: "project_1", provider: "openai" })).toBe(true);
    expect(put?.sendsToUrl?.when({ provider: "openai", enabled: true })).toBe(true);
  });

  /** @scenario "Creating keys, saving a provider credential, webhooks and model calls carry their marks" */
  it.each([
    "putApiModelProvidersOrganizationByProvider",
    "postApiModelProvidersOrganizationByProvider",
  ])("marks the organization-level %s sendsToUrl over REST", (operation) => {
    const route = modelProviderRest.router().routes.find((each) => each.operation === operation);

    expect(route?.sendsToUrl?.when({ provider: "openai", enabled: true })).toBe(true);
  });

  /** @scenario "Creating keys, saving a provider credential, webhooks and model calls carry their marks" */
  it("marks the playground's model call and a translation spends", () => {
    const playground = playgroundRest
      .router()
      .routes.find((route) => route.operation === "runPlaygroundCompletion");
    const translate = declared((capture, refuse) =>
      translateTrpcTransport.router(capture, refuse),
    ).get("translate");

    expect({ playground: playground?.spends, translate: translate?.spends }).toEqual({
      playground: true,
      translate: true,
    });
  });
});
