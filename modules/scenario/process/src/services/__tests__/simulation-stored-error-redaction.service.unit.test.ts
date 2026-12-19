/** Spec: modules/scenario/specs/scenario-error-redaction.feature */
import { createTenantId } from "@langwatch/eventing";
import { describe, expect, it } from "vitest";

import { simulationRunState } from "../../__tests__/support/simulation-run-state.fixture.ts";
import { MemoryScenarioRepositories } from "../../repositories/memory/memory.scenario.repositories.ts";
import { SimulationStoredErrorRedactionService } from "../simulation-stored-error-redaction.service.ts";

const LEAKED = `Error code: 401 - Incorrect API key provided: sk-proj-${"abcd1234wxyz"}.`;
const REDACTED = "Error code: 401 - Incorrect API key provided: [redacted]";
const PROJECT = "p1";

describe("SimulationStoredErrorRedactionService over the memory run fold", () => {
  /** @scenario "Scenario errors stored before the fix are redacted by a background step" */
  it("redacts the run error and errored judge details, and nothing on a second run", async () => {
    const repositories = MemoryScenarioRepositories.create();
    const store = repositories.simulationRunProcessing.runStateStore({
      defaultRetentionDays: () => 30,
    });
    await store.store(
      simulationRunState({
        ScenarioRunId: "run_1",
        Status: "ERROR",
        Error: LEAKED,
        Reasoning: LEAKED,
        Evaluations: [
          { evaluatorId: "judge", name: "judge", status: "error", required: true, details: LEAKED },
          {
            evaluatorId: "tokens",
            name: "tokens",
            status: "passed",
            required: false,
            passed: true,
            details: "token: 1234 used",
          },
        ],
      }),
      { tenantId: createTenantId(PROJECT), aggregateId: "run_1" },
    );
    const service = SimulationStoredErrorRedactionService.create({
      storedErrors: repositories.storedErrors,
      traces: { findErasedTraceIds: async () => [] },
    });
    const redact = () =>
      service.redact({
        dryRun: false,
        signal: new AbortController().signal,
        resumeFrom: null,
        save: async () => {},
      });

    const first = await redact();
    const second = await redact();

    const read = await store.get("run_1", {
      tenantId: createTenantId(PROJECT),
      aggregateId: "run_1",
    });
    const stored = read.kind === "folded" ? read.state : undefined;
    expect(stored?.Error).toBe(REDACTED);
    expect(stored?.Reasoning).toBe(REDACTED);
    expect(stored?.Evaluations.map(({ details }) => details)).toEqual([
      REDACTED,
      "token: 1234 used",
    ]);
    expect([first.rowsRewritten, second.rowsRewritten]).toEqual([1, 0]);
  });
});
