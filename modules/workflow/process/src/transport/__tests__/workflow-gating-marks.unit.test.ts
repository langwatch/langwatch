/**
 * @vitest-environment node
 * @see packages/api/specs/email-confirmed-door.feature
 * Costly procedures here carry `spends`, as their REST twins do (ADR-219).
 */
import type { TrpcProcedureFactory, TrpcProcedureRequest } from "@langwatch/api/trpc";
import { describe, expect, it } from "vitest";

import { workflowOptimizationTrpcTransport } from "../workflow-optimization.trpc.ts";
import { workflowStudioRest } from "../workflow-studio.rest.ts";
import { workflowTrpcTransport } from "../workflow.trpc.ts";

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
  workflowOptimizationTrpcTransport.router(capture, refuse);
  workflowTrpcTransport.router(capture, refuse);

  return requests;
}

describe("workflow tRPC gating marks", () => {
  describe("given the procedures behind a published workflow chat or a generated commit message", () => {
    /** @scenario "The tRPC twins of costly and outbound routes carry the same marks" */
    it("marks each one spends", () => {
      const procedures = declared();

      expect(
        ["chat", "generateCommitMessage"].filter((name) => procedures.get(name)?.spends !== true),
      ).toEqual([]);
    });
  });
});

describe("workflow studio REST gating marks", () => {
  describe("given the door the studio editor posts its run events to", () => {
    /** @scenario "The door the workflow studio posts its run events to carries spends" */
    it("marks it spends, as the code-completion door beside it is", () => {
      const spending = workflowStudioRest
        .router()
        .routes.filter((route) => route.spends)
        .map((route) => route.operation);

      expect(spending).toEqual(["completeWorkflowCode", "postWorkflowStudioEvent"]);
    });
  });
});
