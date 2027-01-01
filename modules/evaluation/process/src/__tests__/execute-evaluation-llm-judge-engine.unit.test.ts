/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-llm-judge.feature
 */
import type {
  EvaluationExecutionResult,
  EvaluationProcessingEvent,
} from "@langwatch/evaluation-contract";
import type { EvaluatorEngine } from "@langwatch/evaluator-contract";
import type { MonitorMatchPlan } from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import type { EvaluationMonitorReference } from "../features/execution/services/evaluation-monitor-judgments.service.ts";
import { MonitorErrorRateService } from "../features/monitors/services/monitor-error-rate.service.ts";
import { MemoryMonitorErrorRateRepository } from "../repositories/memory/memory.monitor-error-rate.repository.ts";
import { EvaluationLifecycleService } from "../services/evaluation-lifecycle.service.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./support/evaluation-execution.fixtures.ts";

const CATEGORIES = [
  { name: "solved", description: "The agent solved it" },
  { name: "unsolved", description: "The agent did not solve it" },
];

function judgeMonitor({
  engine,
  evaluatorType,
  model = "openai/gpt-6-luna",
}: {
  engine: EvaluatorEngine;
  evaluatorType: string;
  model?: string;
}) {
  return buildMonitor({
    id: "monitor_j",
    projectId: "project_j",
    checkType: evaluatorType,
    evaluatorLabel: "production",
    evaluator: {
      id: "evaluator_j",
      projectId: "project_j",
      version: 4,
      type: "evaluator",
      config: { evaluatorType, settings: { model, prompt: "Solved?", categories: CATEGORIES } },
      engine,
    },
  });
}

async function runMonitor({
  engine,
  evaluatorType,
  model,
  executionResult,
}: {
  engine: EvaluatorEngine;
  evaluatorType: string;
  model?: string;
  executionResult?: EvaluationExecutionResult;
}) {
  const deps = buildExecutionDeps({
    monitor: judgeMonitor({ engine, evaluatorType, ...(model ? { model } : {}) }),
    ...(executionResult ? { executionResult } : {}),
  });
  const events = await EvaluationExecutionIntentService.create(deps).handle(
    buildExecuteCommand({
      tenantId: "project_j",
      evaluatorId: "monitor_j",
      evaluatorType,
      evaluationId: "eval_j",
      traceId: "trace_j",
    }),
  );
  return { deps, events };
}

function reportedOf(events: EvaluationProcessingEvent[]) {
  const event = events.find((candidate) => candidate.type === "lw.evaluation.reported");
  if (!event || event.type !== "lw.evaluation.reported") {
    throw new Error("expected a reported evaluation event");
  }
  return event.data;
}

describe("Feature: An online evaluation's LLM judge runs in TypeScript", () => {
  describe("given a monitor whose label points at an LLM judge version marking unsolved as failing", () => {
    describe("when an evaluation runs for a trace", () => {
      /** @scenario The online run hands the execution the engine of the version it resolved */
      it("hands the execution that version's engine on the monitor, failing answers included", async () => {
        const engine: EvaluatorEngine = {
          kind: "llm_judge",
          resultType: "category",
          failOn: ["unsolved"],
        };
        const { deps } = await runMonitor({ engine, evaluatorType: "langevals/llm_category" });

        expect(deps.evaluations.executeForTrace).toHaveBeenCalledWith(
          expect.objectContaining({
            monitor: expect.objectContaining({ id: "monitor_j", engine }),
          }),
        );
      });
    });
  });

  describe("given a monitor on a saved evaluator, at the version its label points at", () => {
    const LLM: EvaluatorEngine = { kind: "llm_judge", resultType: "pass_fail" };

    /** @scenario "A moved check's online run is judged by the version it runs" */
    it("hands a judge's evaluator and version to the execution, and stores neither", async () => {
      const { deps } = await runMonitor({
        engine: LLM,
        evaluatorType: "langevals/llm_boolean",
        executionResult: { status: "processed", cost: { amount: 0.01, currency: "USD" } },
      });

      expect(deps.evaluations.executeForTrace).toHaveBeenCalledWith(
        expect.objectContaining({ evaluatorId: "evaluator_j", evaluatorVersion: 4 }),
      );
      expect(deps.costRecorder.recordCost).toHaveBeenCalledWith(
        expect.objectContaining({ evaluatorId: "monitor_j" }),
      );
    });

    /** @scenario "A moved check's online run is judged by the version it runs" */
    it("hands over neither for a check that is not a judge", async () => {
      const { deps } = await runMonitor({
        engine: LLM,
        evaluatorType: "langevals/exact_match",
      });

      const [[command] = []] = deps.evaluations.executeForTrace.mock.calls;
      expect(command).not.toHaveProperty("evaluatorId");
      expect(command).not.toHaveProperty("evaluatorVersion");
    });
  });

  describe("given an LLM judge monitor whose query selects the system instructions", () => {
    const engine: EvaluatorEngine = { kind: "llm_judge", resultType: "pass_fail" };
    const variables: MonitorMatchPlan["variables"] = [
      { name: "output", appFunction: null, text: "CapturedOutput", source: "trace_output" },
      {
        name: "system_prompt",
        appFunction: null,
        text: "Attributes['gen_ai.system_instructions']",
      },
    ];

    async function runAtRate({
      runsLastHour,
      executionMode = "ON_MESSAGE",
    }: {
      runsLastHour: number;
      executionMode?: "ON_MESSAGE" | "MANUALLY";
    }) {
      const monitor = judgeMonitor({ engine, evaluatorType: "langevals/llm_boolean" });
      const deps = buildExecutionDeps({
        monitor: {
          ...monitor,
          executionMode,
          matchPlan: {
            version: 2,
            mode: "streaming",
            conditions: [],
            end: null,
            reads: ["trace"],
            dependsOn: [],
            variables,
          },
        },
      });
      const counts = MemoryMonitorErrorRateRepository.create();
      const revision = {
        projectId: "project_j",
        monitorId: "monitor_j",
        monitorRevision: monitor.updatedAt.getTime(),
      };
      for (let run = 0; run < runsLastHour; run++) {
        await counts.record({ ...revision, outcome: "processed", now: Date.now() });
      }
      const rates = MonitorErrorRateService.create({
        counts,
        lifecycle: EvaluationLifecycleService.create(),
      });
      await EvaluationExecutionIntentService.create({ ...deps, monitorErrorRates: rates }).handle(
        buildExecuteCommand({
          tenantId: "project_j",
          evaluatorId: "monitor_j",
          evaluatorType: "langevals/llm_boolean",
          evaluationId: "eval_j",
          traceId: "trace_j",
        }),
      );
      const call = deps.evaluations.executeForTrace.mock.calls[0]?.[0] as
        | { monitor?: EvaluationMonitorReference }
        | undefined;
      return call?.monitor;
    }

    describe("when the monitor matched once a minute in the last hour", () => {
      /** @scenario The cache lifetime follows the monitor's matches in the last hour */
      it("hands the judge the stable variables and a five-minute cache lifetime", async () => {
        const monitor = await runAtRate({ runsLastHour: 60 });

        expect(monitor?.promptCache).toEqual({ stableVariables: ["system_prompt"], ttl: "5m" });
      });
    });

    describe("when the monitor matched twice in the last hour", () => {
      /** @scenario The cache lifetime follows the monitor's matches in the last hour */
      it("keeps the stable variables first but sends no cache lifetime", async () => {
        const monitor = await runAtRate({ runsLastHour: 2 });

        expect(monitor?.promptCache).toEqual({ stableVariables: ["system_prompt"] });
      });
    });

    describe("when the monitor runs only by hand, however often", () => {
      /** @scenario A judge run that is never counted gets no cache marker */
      it("keeps the stable variables first but sends no cache lifetime", async () => {
        const monitor = await runAtRate({ runsLastHour: 60, executionMode: "MANUALLY" });

        expect(monitor?.promptCache).toEqual({ stableVariables: ["system_prompt"] });
      });
    });
  });

  describe("given a decision model judge marking unsolved as failing", () => {
    describe("when the decision model answers unsolved", () => {
      /** @scenario A decision model's answer reads the judge's failing answers too */
      it("reports the run as failed with the label kept", async () => {
        const { events } = await runMonitor({
          engine: { kind: "decision", resultType: "category", failOn: ["unsolved"] },
          evaluatorType: "langevals/llm_category",
          model: "openai/decisions:gpt-6-luna",
          executionResult: { status: "processed", label: "unsolved" },
        });

        expect(reportedOf(events)).toMatchObject({ label: "unsolved", passed: false });
      });
    });

    describe("when a pass/fail decision judge marking true as failing answers true", () => {
      /** @scenario A decision model's answer reads the judge's failing answers too */
      it("reports the run as failed", async () => {
        const { events } = await runMonitor({
          engine: { kind: "decision", resultType: "pass_fail", failOn: ["true"] },
          evaluatorType: "langevals/llm_boolean",
          model: "openai/decisions:gpt-6-luna",
          executionResult: { status: "processed", passed: true, score: 1 },
        });

        expect(reportedOf(events)).toMatchObject({ passed: false, score: 0, label: "true" });
      });
    });
  });
});
