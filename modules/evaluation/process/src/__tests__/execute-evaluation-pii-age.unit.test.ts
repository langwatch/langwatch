/**
 * @vitest-environment node
 * @see modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import { PII_CHECKS_PAYER_SINCE } from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./support/evaluation-execution.fixtures.ts";

const PII = "presidio/pii_detection";
const START = Date.parse(PII_CHECKS_PAYER_SINCE);
const BEFORE = new Date(START - 3_600_000);
const AFTER = new Date(START + 3_600_000);

/** What the queued run of an online evaluation is handed. */
async function runOf({
  createdAt = BEFORE,
  evaluatorSince = null,
  evaluatorCreatedAt = BEFORE,
  keepsPiiAge,
}: {
  createdAt?: Date;
  evaluatorSince?: Date | null;
  /** Null for one that runs no saved evaluator. */
  evaluatorCreatedAt?: Date | null;
  keepsPiiAge?: boolean;
}) {
  const monitor = buildMonitor({
    id: "monitor_p",
    projectId: "project_p",
    checkType: PII,
    createdAt,
    evaluatorSince,
    keepsPiiAge,
    evaluatorId: evaluatorCreatedAt && "evaluator_p",
    evaluator: evaluatorCreatedAt && {
      id: "evaluator_p",
      projectId: "project_p",
      version: 1,
      type: "evaluator",
      config: { evaluatorType: PII, settings: {} },
      createdAt: evaluatorCreatedAt,
    },
  });
  const deps = buildExecutionDeps({ monitor });

  await EvaluationExecutionIntentService.create(deps).handle(
    buildExecuteCommand({
      tenantId: "project_p",
      evaluatorId: "monitor_p",
      evaluatorType: PII,
      evaluationId: "eval_p",
      traceId: "trace_p",
    }),
  );

  const run = deps.evaluations.executeForTrace.mock.calls[0]?.[0] as
    | { evaluatorId?: string; monitor?: { piiDatedAt?: number } }
    | undefined;
  return { evaluatorId: run?.evaluatorId ?? null, datedAt: run?.monitor?.piiDatedAt };
}

describe("given an online evaluation that runs PII detection", () => {
  describe("when its queued run is executed", () => {
    /** @scenario "A queued PII evaluation names its evaluator and its own age" */
    it("hands the run its own date where no saved evaluator runs", async () => {
      await expect(runOf({ evaluatorCreatedAt: null })).resolves.toEqual({
        evaluatorId: null,
        datedAt: BEFORE.getTime(),
      });
    });

    /** @scenario "A queued PII evaluation names its evaluator and its own age" */
    it.each([
      { what: "from before", run: {} },
      { what: "it was moved to later", run: { evaluatorSince: AFTER, evaluatorCreatedAt: AFTER } },
    ])("leaves the date to an evaluator $what", async ({ run }) => {
      await expect(runOf(run)).resolves.toEqual({ evaluatorId: "evaluator_p", datedAt: undefined });
    });

    /** @scenario "An older online evaluation that got its evaluator by an edit stays an older one" */
    it("hands the run its own date with an evaluator an edit gave it later", async () => {
      await expect(runOf({ evaluatorCreatedAt: AFTER })).resolves.toEqual({
        evaluatorId: "evaluator_p",
        datedAt: BEFORE.getTime(),
      });
    });

    /** @scenario "An older PII evaluation moved to a newer PII evaluator stays an older one" */
    it("hands the run a date before every price once it keeps its age", async () => {
      const moved = { evaluatorSince: AFTER, evaluatorCreatedAt: AFTER, keepsPiiAge: true };

      await expect(runOf(moved)).resolves.toEqual({ evaluatorId: "evaluator_p", datedAt: 0 });
    });

    /** @scenario "An LLM judge that became PII detection counts from the change" */
    it("hands the run the time it became PII detection", async () => {
      await expect(runOf({ evaluatorCreatedAt: null, evaluatorSince: AFTER })).resolves.toEqual({
        evaluatorId: null,
        datedAt: AFTER.getTime(),
      });
    });
  });
});
