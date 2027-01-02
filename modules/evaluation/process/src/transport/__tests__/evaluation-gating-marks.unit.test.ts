/**
 * @vitest-environment node
 * @see packages/api/specs/email-confirmed-door.feature
 * Costly procedures here carry `spends`, as their REST twins do (ADR-220).
 */
import type { TrpcProcedureFactory, TrpcProcedureRequest } from "@langwatch/api/trpc";
import { describe, expect, it } from "vitest";

import { evaluationTrpcTransport } from "../evaluation.trpc.ts";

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
  evaluationTrpcTransport.router(capture, refuse);

  return requests;
}

describe("evaluation tRPC gating marks", () => {
  describe("given the procedures behind a trace evaluation run", () => {
    /** @scenario "The tRPC twins of costly and outbound routes carry the same marks" */
    it("marks each one spends", () => {
      const procedures = declared();

      expect(
        [
          "runEvaluation",
          "testEvaluator",
          "testOnlineEvaluation",
          "backtestOnlineEvaluation",
          "backtestOnlineEvaluationOnTraces",
          "generateOnlineEvaluationSampleRows",
        ].filter((name) => procedures.get(name)?.spends !== true),
      ).toEqual([]);
    });
  });
});
