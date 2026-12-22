/**
 * @vitest-environment node
 * @see packages/api/specs/email-confirmed-door.feature
 * A Playground run spends the organisation's money, so it carries `spends` (ADR-220, ADR-273).
 */
import type { TrpcProcedureFactory, TrpcProcedureRequest } from "@langwatch/api/trpc";
import { describe, expect, it } from "vitest";

import { langwatchModelsPlaygroundTrpcTransport } from "../langwatch-models-playground.trpc.ts";

/** Each procedure's declared request, by member name, read without running one. */
function declared(): ReadonlyMap<string, TrpcProcedureRequest<object>> {
  const requests = new Map<string, TrpcProcedureRequest<object>>();
  const capture: TrpcProcedureFactory<object> = {
    procedure: (request) =>
      requests.set(request.procedure.slice(request.procedure.lastIndexOf(".") + 1), request),
    router: (record) => record,
  };
  const refuse = () => {
    throw new Error("no procedure runs while its declaration is read");
  };
  langwatchModelsPlaygroundTrpcTransport.router(capture, refuse);

  return requests;
}

describe("Models Playground tRPC gating marks", () => {
  /** @scenario "A paid run is refused to an unconfirmed or held account" */
  it("marks the paid run spends", () => {
    expect(declared().get("run")?.spends).toBe(true);
  });
});
