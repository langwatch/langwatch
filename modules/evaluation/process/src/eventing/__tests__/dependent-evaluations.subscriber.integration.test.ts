/**
 * A reported result heard by the installed evaluation module, through the dependentEvaluations
 * subscriber, to the micro-batch queue of the evaluation that runs after it. ADR-249.
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-dependent.feature
 */
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import {
  call,
  column,
  literal,
  planOf,
  queryMonitor,
  traceIdIn,
} from "../../__tests__/support/evaluation-query-match.fixtures.ts";
import { ONLINE_EVALUATIONS_EDITOR_FLAG } from "../../features/execution/services/evaluation-editor-flag.service.ts";
import { ONLINE_EVALUATIONS_MICROBATCH_FLAG } from "../../features/microbatch/services/evaluation-microbatch-flag.service.ts";
import { MemoryEvaluationMicrobatchQueueRepository } from "../../repositories/memory/memory.evaluation-microbatch-queue.repository.ts";
import {
  installedEvaluation,
  RESULT_TRACE_ID,
  resultLogRecord,
} from "./otel-evaluation-result.fixtures.ts";
import { TENANT_ID } from "./trace-span-event.fixtures.ts";

/** The evaluator id a `gen_ai.evaluation.result` named "studio.probe" reports under. */
const UPSTREAM = "customeval_studioprobe";

describe("given an online evaluation that runs after another one's result", () => {
  describe("when that result is reported to the installed module", () => {
    /** @scenario "A reported result reaches the dependent evaluation's queue through the subscriber" */
    it("queues the trace for the dependent evaluation with the upstream result", async () => {
      const created = vi.spyOn(MemoryEvaluationMicrobatchQueueRepository, "create");
      const dependent = queryMonitor({
        plan: planOf([
          traceIdIn("evaluations", [call("equals", column("EvaluatorId"), literal(UPSTREAM))]),
        ]),
      });
      const findDependents = vi.fn<MonitorApi["findDependents"]>(async () => [
        { monitor: dependent, chainPlace: 2 },
      ]);
      const evaluation = await installedEvaluation({
        monitor: createApiFixture<MonitorApi>({
          getEnabledOnMessageMonitors: async () => [],
          findDependents,
        }),
        "feature-flag": createApiFixture<FeatureFlagApi>({
          isEnabled: async (flag) =>
            flag === ONLINE_EVALUATIONS_EDITOR_FLAG || flag === ONLINE_EVALUATIONS_MICROBATCH_FLAG,
        }),
        project: createApiFixture<ProjectApi>({
          findOrganizationId: async () => "organization-1",
        }),
      });
      const queue = created.mock.results.at(-1)?.value as MemoryEvaluationMicrobatchQueueRepository;

      await evaluation.hearLog(resultLogRecord());

      expect(findDependents).toHaveBeenCalledWith({ projectId: TENANT_ID, id: UPSTREAM });
      const queued = await queue.takeDue({
        projectId: TENANT_ID,
        monitorId: dependent.id,
        now: Number.MAX_SAFE_INTEGER,
        limit: 10,
      });
      expect(queued).toHaveLength(1);
      expect(queued[0]?.entry?.data).toMatchObject({
        traceId: RESULT_TRACE_ID,
        evaluatorId: dependent.id,
        dependency: { evaluatorId: UPSTREAM, status: "processed", label: "relevant" },
      });
    });
  });
});
