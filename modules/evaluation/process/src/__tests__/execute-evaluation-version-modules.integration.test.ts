/**
 * @vitest-environment node
 * The real monitor and evaluator modules over memory, composed with the run: the version a
 * monitor's label resolves is the engine that runs and the version the result records.
 * @see modules/evaluation/specs/evaluator-version-on-run.feature
 */
import type { EvaluationProcessingEvent } from "@langwatch/evaluation-contract";
import { evaluatorOverMemory } from "@langwatch/evaluator-process/testing";
import { monitorsOverMemory } from "@langwatch/monitor-process/testing";
import { describe, expect, it } from "vitest";

import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./support/evaluation-execution.fixtures.ts";

const PROJECT_ID = "project_modules";
const caller = { type: "user", id: "user_ada" } as const;

function reportedOf(events: EvaluationProcessingEvent[]) {
  const event = events.find((candidate) => candidate.type === "lw.evaluation.reported");
  if (!event || event.type !== "lw.evaluation.reported") throw new Error("no reported event");
  return event.data;
}

/** Version 1 runs exact match, version 2 toxicity; `label` points at version 1 when given. */
async function evaluatorWithTwoEngines({ label }: { label: string | null }) {
  const evaluators = evaluatorOverMemory();
  const created = await evaluators.create({
    id: "evaluator_modules",
    projectId: PROJECT_ID,
    name: "Judge",
    type: "evaluator",
    config: { evaluatorType: "langevals/exact_match", settings: { case_sensitive: true } },
    caller,
  });
  await evaluators.update({
    id: created.id,
    projectId: PROJECT_ID,
    data: { config: { evaluatorType: "langevals/toxicity", settings: { threshold: 3 } } },
    caller,
  });
  if (label) {
    await evaluators.assignLabel({
      projectId: PROJECT_ID,
      evaluatorId: created.id,
      label,
      version: 1,
      caller,
    });
  }
  const latest = await evaluators.getById({ id: created.id, projectId: PROJECT_ID });
  return { evaluators, latest };
}

async function runMonitor({ label }: { label: string | null }) {
  const { evaluators, latest } = await evaluatorWithTwoEngines({ label });
  const { version: _version, ...joined } = latest;
  const monitors = monitorsOverMemory({
    evaluators,
    seed: [
      buildMonitor({
        id: "monitor_modules",
        projectId: PROJECT_ID,
        checkType: "presidio/pii_detection",
        evaluatorId: latest.id,
        evaluatorLabel: label,
        evaluator: joined,
      }),
    ],
  });
  const deps = { ...buildExecutionDeps(), monitors };
  const events = await EvaluationExecutionIntentService.create(deps).handle(
    buildExecuteCommand({
      tenantId: PROJECT_ID,
      evaluatorId: "monitor_modules",
      evaluatorType: "presidio/pii_detection",
    }),
  );
  return { events, call: deps.evaluations.executeForTrace.mock.calls[0]?.[0] };
}

describe("given a monitor whose evaluator has two versions with different engines", () => {
  describe("when the monitor is pinned to a label on version 1", () => {
    /** @scenario The monitor and evaluator modules together run and record the labelled version */
    it("runs version 1's engine and settings and records version 1", async () => {
      const { events, call } = await runMonitor({ label: "production" });

      expect(call).toMatchObject({
        evaluatorType: "langevals/exact_match",
        settings: { case_sensitive: true },
      });
      expect(reportedOf(events)).toMatchObject({
        evaluatorType: "langevals/exact_match",
        evaluatorVersion: 1,
      });
    });
  });

  describe("when the monitor follows the latest version", () => {
    /** @scenario The monitor and evaluator modules together run and record the labelled version */
    it("runs version 2's engine and records version 2", async () => {
      const { events, call } = await runMonitor({ label: null });

      expect(call).toMatchObject({
        evaluatorType: "langevals/toxicity",
        settings: { threshold: 3 },
      });
      expect(reportedOf(events)).toMatchObject({
        evaluatorType: "langevals/toxicity",
        evaluatorVersion: 2,
      });
    });
  });
});
