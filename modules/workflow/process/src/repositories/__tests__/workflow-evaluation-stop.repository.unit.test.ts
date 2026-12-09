/**
 * The memory stop store: a stop is seen for its own project's run only. The Redis store's own
 * test runs against a real Redis (redis/__tests__).
 * @see specs/nlp-go/studio-evaluation-run.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryWorkflowEvaluationStopRepository } from "../memory/memory.workflow-evaluation-stop.repository.ts";

describe("the memory evaluation stop store", () => {
  it("answers stopped once a stop is recorded for the run", async () => {
    const stops = MemoryWorkflowEvaluationStopRepository.create();
    const run = { projectId: "project_1", runId: "run_1" };

    expect(await stops.isStopped(run)).toBe(false);
    await stops.requestStop(run);
    expect(await stops.isStopped(run)).toBe(true);
  });

  it("never answers stopped for another project's run with the same id", async () => {
    const stops = MemoryWorkflowEvaluationStopRepository.create();

    await stops.requestStop({ projectId: "project_2", runId: "run_1" });

    expect(await stops.isStopped({ projectId: "project_1", runId: "run_1" })).toBe(false);
  });
});
