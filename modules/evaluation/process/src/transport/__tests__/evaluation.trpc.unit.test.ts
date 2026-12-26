/**
 * @vitest-environment node
 * The binding half of `evaluations.*`: the wire names and the access decision
 * each declares, read off the declaration rather than off a mount.
 */
import type { TrpcProcedureFactory, TrpcProcedureRequest } from "@langwatch/api/trpc";
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import { describe, expect, it } from "vitest";

import { evaluationTrpcTransport } from "../evaluation.trpc.ts";

/** Every procedure the declaration asks a runtime to build, with its decision. */
function declaredAccess(): Record<string, unknown> {
  const declared: Record<string, unknown> = {};
  const factory: TrpcProcedureFactory<{ evaluations: EvaluationApi }> = {
    procedure(request: TrpcProcedureRequest<{ evaluations: EvaluationApi }>) {
      declared[request.procedure] = request.access;

      return request.procedure;
    },
    router: (record) => record,
  };

  evaluationTrpcTransport.router(factory, (context) => context.evaluations);

  return declared;
}

describe("given the evaluations tRPC transport", () => {
  describe("when a process mounts it on its own root", () => {
    /** @scenario "The evaluation transport moves without changing who may call it" */
    it("keeps the procedure names the browser calls and the decision each declares", () => {
      expect(declaredAccess()).toEqual({
        "evaluations.getOnlineEvaluationBackfill": {
          kind: "permission",
          permission: "evaluations:view",
        },
        "evaluations.previewOnlineEvaluationBackfill": {
          kind: "permission-all",
          permissions: ["evaluations:manage", "traces:view", "cost:view"],
        },
        "evaluations.startOnlineEvaluationBackfill": {
          kind: "permission-all",
          permissions: ["evaluations:manage", "traces:view", "cost:view"],
        },
        "evaluations.stopOnlineEvaluationBackfill": {
          kind: "permission",
          permission: "evaluations:manage",
        },
        "evaluations.availableEvaluators": {
          kind: "permission",
          permission: "evaluations:view",
        },
        "evaluations.availableCustomEvaluators": {
          kind: "permission",
          permission: "evaluations:view",
        },
        "evaluations.runEvaluation": { kind: "permission", permission: "evaluations:create" },
        "evaluations.testOnlineEvaluation": {
          kind: "permission-all",
          permissions: ["evaluations:manage", "traces:view"],
        },
        "evaluations.backtestOnlineEvaluation": {
          kind: "permission-all",
          permissions: ["evaluations:manage", "datasets:view"],
        },
        "evaluations.testEvaluator": {
          kind: "permission-all",
          permissions: ["evaluations:manage", "traces:view"],
        },
        "evaluations.backtestOnlineEvaluationOnTraces": {
          kind: "permission-all",
          permissions: ["evaluations:manage", "traces:view"],
        },
        "evaluations.startOnlineEvaluationBacktestRun": {
          kind: "permission-all",
          permissions: ["evaluations:manage", "traces:view", "datasets:view"],
        },
        "evaluations.stopOnlineEvaluationBacktestRun": {
          kind: "permission",
          permission: "evaluations:manage",
        },
        "evaluations.getOnlineEvaluationBacktestRun": {
          kind: "permission",
          permission: "evaluations:view",
        },
        "evaluations.listOnlineEvaluationBacktestRunRows": {
          kind: "permission-all",
          permissions: ["evaluations:view", "datasets:view"],
        },
        "evaluations.previewOnlineEvaluationTest": {
          kind: "permission-all",
          permissions: ["evaluations:manage", "traces:view"],
        },
        "evaluations.warmupLambda": { kind: "permission", permission: "evaluations:view" },
        "evaluations.getMonitorPerformanceForProject": {
          kind: "permission-all",
          permissions: ["evaluations:view", "analytics:view"],
        },
        "evaluations.getEvaluationInputs": { kind: "permission", permission: "traces:view" },
        "evaluations.estimateOnlineEvaluationCost": {
          kind: "permission-all",
          permissions: ["evaluations:view", "traces:view"],
        },
        "evaluations.listOnlineEvaluationSummaries": {
          kind: "permission",
          permission: "evaluations:view",
        },
        "evaluations.getOnlineEvaluationResults": {
          kind: "permission",
          permission: "evaluations:view",
        },
        "evaluations.listOnlineEvaluationLatestResults": {
          kind: "permission",
          permission: "evaluations:view",
        },
        "evaluations.listOnlineEvaluationBatches": {
          kind: "permission",
          permission: "evaluations:view",
        },
        "evaluations.listOnlineEvaluationTopics": {
          kind: "permission",
          permission: "evaluations:view",
        },
      });
    });

    /** @scenario "Reading the batches needs the editor flag and evaluations:view" */
    it("asks the batches read for evaluations:view", () => {
      expect(declaredAccess()["evaluations.listOnlineEvaluationBatches"]).toEqual({
        kind: "permission",
        permission: "evaluations:view",
      });
    });

    /** @scenario "The estimate asks for the viewer's trace read permission" */
    it("asks the cost estimate for both evaluations:view and traces:view", () => {
      expect(declaredAccess()["evaluations.estimateOnlineEvaluationCost"]).toEqual({
        kind: "permission-all",
        permissions: ["evaluations:view", "traces:view"],
      });
    });

    /** @scenario "Both reads ask only for evaluations:view" */
    it("asks the list, the Results tab and its latest results for evaluations:view alone", () => {
      const declared = declaredAccess();
      for (const procedure of [
        "evaluations.listOnlineEvaluationSummaries",
        "evaluations.getOnlineEvaluationResults",
        "evaluations.listOnlineEvaluationLatestResults",
      ]) {
        expect(declared[procedure]).toEqual({ kind: "permission", permission: "evaluations:view" });
      }
    });

    /** @scenario "Testing needs both managing evaluations and viewing traces" */
    it("asks both evaluations:manage and traces:view before a draft test runs", () => {
      expect(declaredAccess()["evaluations.testOnlineEvaluation"]).toEqual({
        kind: "permission-all",
        permissions: ["evaluations:manage", "traces:view"],
      });
    });

    /** @scenario "Previewing needs the same permissions as testing" */
    it("asks the preview for evaluations:manage and traces:view, as the test", () => {
      expect(declaredAccess()["evaluations.previewOnlineEvaluationTest"]).toEqual({
        kind: "permission-all",
        permissions: ["evaluations:manage", "traces:view"],
      });
    });

    /** @scenario "Backtesting needs managing evaluations and viewing datasets" */
    it("asks both evaluations:manage and datasets:view before a backtest runs", () => {
      expect(declaredAccess()["evaluations.backtestOnlineEvaluation"]).toEqual({
        kind: "permission-all",
        permissions: ["evaluations:manage", "datasets:view"],
      });
    });

    /** @scenario "Testing an evaluator on rows needs managing evaluations and viewing traces" */
    it("asks both evaluations:manage and traces:view before a test on rows runs", () => {
      expect(declaredAccess()["evaluations.testEvaluator"]).toEqual({
        kind: "permission-all",
        permissions: ["evaluations:manage", "traces:view"],
      });
    });

    /** @scenario "Backtesting on past traces needs managing evaluations and viewing traces" */
    it("asks both evaluations:manage and traces:view before a backtest on past traces runs", () => {
      expect(declaredAccess()["evaluations.backtestOnlineEvaluationOnTraces"]).toEqual({
        kind: "permission-all",
        permissions: ["evaluations:manage", "traces:view"],
      });
    });

    /** @scenario "Starting and stopping need managing evaluations, reading needs viewing them" */
    it("asks managing to start or stop a background backtest and viewing to read it", () => {
      const declared = declaredAccess();
      expect(declared["evaluations.startOnlineEvaluationBacktestRun"]).toEqual({
        kind: "permission-all",
        permissions: ["evaluations:manage", "traces:view", "datasets:view"],
      });
      expect(declared["evaluations.stopOnlineEvaluationBacktestRun"]).toEqual({
        kind: "permission",
        permission: "evaluations:manage",
      });
      expect(declared["evaluations.getOnlineEvaluationBacktestRun"]).toEqual({
        kind: "permission",
        permission: "evaluations:view",
      });
      expect(declared["evaluations.listOnlineEvaluationBacktestRunRows"]).toEqual({
        kind: "permission-all",
        permissions: ["evaluations:view", "datasets:view"],
      });
    });

    it("mounts under the namespace the browser caches by", () => {
      expect(evaluationTrpcTransport.namespace).toBe("evaluations");
    });
  });
});
