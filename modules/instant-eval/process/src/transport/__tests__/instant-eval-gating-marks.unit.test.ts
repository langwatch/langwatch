/**
 * @vitest-environment node
 * @see packages/api/specs/email-confirmed-door.feature
 * Costly procedures here carry `spends`, as their REST twins do (ADR-220).
 */
import type { TrpcProcedureFactory, TrpcProcedureRequest } from "@langwatch/api/trpc";
import { describe, expect, it } from "vitest";

import { instantEvalTrpcTransport } from "../instant-eval.trpc.ts";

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
  instantEvalTrpcTransport.router(capture, refuse);

  return requests;
}

describe("instant-eval tRPC gating marks", () => {
  describe("given the procedures behind an instant evaluation run or a judged search", () => {
    /** @scenario "The tRPC twins of costly and outbound routes carry the same marks" */
    it("marks each one spends", () => {
      const procedures = declared();

      expect(
        ["start", "classifySearch"].filter((name) => procedures.get(name)?.spends !== true),
      ).toEqual([]);
    });
  });
});
