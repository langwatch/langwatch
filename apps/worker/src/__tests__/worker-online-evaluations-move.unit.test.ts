import { MigrationPassAlreadyRunningError, type OpsApi } from "@langwatch/ops-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CLAIM_WAIT_MS,
  MONITOR_STEP,
  OPERATOR,
  runStep,
} from "./worker-online-evaluations-move.fixture.ts";

const organizationId = "organization_acme";
const finished = { status: "migrated", waiting: false } as const;

describe("given the worker's own pass holds the organization", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  describe("when the check runs a step as an operator", () => {
    it("runs the step again once that pass lets the organization go", async () => {
      const run = vi
        .fn<OpsApi["runSystemMigrationForOrganization"]>()
        .mockRejectedValueOnce(new MigrationPassAlreadyRunningError())
        .mockRejectedValueOnce(new MigrationPassAlreadyRunningError())
        .mockResolvedValue(finished);
      const ops = createApiFixture<OpsApi>({ runSystemMigrationForOrganization: run });

      const outcome = runStep({ ops, organizationId, step: MONITOR_STEP });
      await Promise.all([expect(outcome).resolves.toEqual(finished), vi.runAllTimersAsync()]);

      expect(run).toHaveBeenCalledTimes(3);
      expect(run).toHaveBeenLastCalledWith({
        organizationId,
        migrationName: MONITOR_STEP,
        operator: OPERATOR,
      });
    });

    it("fails with the refusal when the organization is never let go", async () => {
      const ops = createApiFixture<OpsApi>({
        runSystemMigrationForOrganization: () =>
          Promise.reject(new MigrationPassAlreadyRunningError()),
      });

      const outcome = runStep({ ops, organizationId, step: MONITOR_STEP });
      await Promise.all([
        expect(outcome).rejects.toMatchObject({ code: "migration_pass_already_running" }),
        vi.advanceTimersByTimeAsync(CLAIM_WAIT_MS * 2),
      ]);
    });

    it("does not retry any other failure", async () => {
      const run = vi
        .fn<OpsApi["runSystemMigrationForOrganization"]>()
        .mockRejectedValue(new Error("the step broke"));
      const ops = createApiFixture<OpsApi>({ runSystemMigrationForOrganization: run });

      await expect(runStep({ ops, organizationId, step: MONITOR_STEP })).rejects.toThrow(
        "the step broke",
      );
      expect(run).toHaveBeenCalledTimes(1);
    });
  });
});
