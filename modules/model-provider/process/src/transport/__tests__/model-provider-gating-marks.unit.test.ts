/**
 * @vitest-environment node
 * @see packages/api/specs/email-confirmed-door.feature
 * Costly procedures here carry `spends`, as their REST twins do; a provider save, which asks the
 * stored provider's model list, carries `sendsToUrl` for every input (ADR-220).
 */
import type { TrpcProcedureFactory, TrpcProcedureRequest } from "@langwatch/api/trpc";
import { describe, expect, it } from "vitest";

import { modelProviderRest } from "../model-provider.rest.ts";
import { modelProviderTrpcTransport } from "../model-provider.trpc.ts";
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
  const refuse = () => {
    throw new Error("no procedure runs while its declaration is read");
  };
  read(capture, refuse);

  return requests;
}

/** A save naming a custom address, one naming only a key, and one leaving its keys out. */
const SAVES = {
  customAddress: { customKeys: { OPENAI_API_KEY: "sk-1", OPENAI_BASE_URL: "https://llm.test" } },
  keyOnly: { customKeys: { OPENAI_API_KEY: "sk-1" } },
  keysLeftOut: { enabled: true },
};

/** What a `sendsToUrl` predicate answers for each save, input fields merged in. */
function answersFor(
  when: ((input: Readonly<Record<string, unknown>>) => boolean) | undefined,
  fields: Readonly<Record<string, unknown>>,
) {
  return Object.fromEntries(
    Object.entries(SAVES).map(([name, save]) => [name, when?.({ ...fields, ...save }) ?? false]),
  );
}

const EVERY_SAVE_GATED = { customAddress: true, keyOnly: true, keysLeftOut: true };

describe("model-provider tRPC gating marks", () => {
  describe("given the procedures behind a model translation", () => {
    /** @scenario "The tRPC twins of costly and outbound routes carry the same marks" */
    it("marks each one spends", () => {
      const procedures = declared((capture, refuse) =>
        translateTrpcTransport.router(capture, refuse),
      );

      expect(["translate"].filter((name) => procedures.get(name)?.spends !== true)).toEqual([]);
    });
  });

  describe("given the update procedure", () => {
    /** @scenario "A model provider save is gated even when it names no address" */
    it("marks sendsToUrl for every save, keys left out included", () => {
      const when = declared((capture, refuse) =>
        modelProviderTrpcTransport.router(capture, refuse),
      ).get("update")?.sendsToUrl?.when;

      expect(answersFor(when, { projectId: "project_1", provider: "openai" })).toEqual(
        EVERY_SAVE_GATED,
      );
    });
  });
});

describe("model-provider REST gating marks", () => {
  describe("given the provider write route", () => {
    /** @scenario "A model provider save is gated even when it names no address" */
    it("marks sendsToUrl for every save, keys left out included", () => {
      const when = modelProviderRest
        .router()
        .routes.find((route) => route.operation === "putApiModelProvidersByProvider")
        ?.sendsToUrl?.when;

      expect(answersFor(when, { provider: "openai" })).toEqual(EVERY_SAVE_GATED);
    });
  });
});
