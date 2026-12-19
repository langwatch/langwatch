/** Spec: modules/scenario/specs/scenario-error-redaction.feature */
import { describe, expect, it } from "vitest";

import { MemorySimulationStoredErrorRepository } from "../../repositories/memory/memory.simulation-stored-error.repository.ts";
import { SimulationStoredErrorRedactionService } from "../simulation-stored-error-redaction.service.ts";

const LEAKED = `Error code: 401 - Incorrect API key provided: sk-proj-${"abcd1234wxyz"}.`;
const REDACTED = "Error code: 401 - Incorrect API key provided: [redacted]";

describe("SimulationStoredErrorRedactionService over the memory runs", () => {
  /** @scenario "Scenario errors stored before the fix are redacted by a background step" */
  it("redacts the run error and errored judge details, and nothing on a second run", async () => {
    const storedErrors = MemorySimulationStoredErrorRepository.create();
    storedErrors.store({
      tenantId: "p1",
      row: {
        key: "run_1",
        version: "1000",
        error: LEAKED,
        evaluationStatuses: ["error", "passed"],
        evaluationDetails: [LEAKED, "token: 1234 used"],
      },
    });
    const service = SimulationStoredErrorRedactionService.create({ storedErrors });
    const redact = () =>
      service.redact({
        dryRun: false,
        signal: new AbortController().signal,
        resumeFrom: null,
        save: async () => {},
      });

    const first = await redact();
    const second = await redact();

    const [run] = storedErrors.findLatest({ tenantId: "p1" });
    expect(run!.error).toBe(REDACTED);
    expect(run!.evaluationDetails).toEqual([REDACTED, "token: 1234 used"]);
    expect([first.rowsRewritten, second.rowsRewritten]).toEqual([1, 0]);
  });
});
