/**
 * LangyTurnWorkerAccessService.ensure mints the key the turn's role names. A role missing at run
 * time refuses the turn rather than starting a worker that holds no key of its own.
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { workerCredentials } from "../../../../__tests__/support/langy-turn-deps.ts";
import { LangyTurnWorkerAccessService } from "../langy-turn-worker-access.service.ts";

type WorkerAccessOptions = Parameters<typeof LangyTurnWorkerAccessService.create>[0];
type EnsureArgs = Parameters<LangyTurnWorkerAccessService["ensure"]>[0];

describe("LangyTurnWorkerAccessService", () => {
  describe("when a turn reaches the key step with no key role", () => {
    it("throws and mints no key", async () => {
      const mint = vi.fn();
      const mintTeamTurnKey = vi.fn();
      const probeWorker = vi.fn(async () => true);
      const access = LangyTurnWorkerAccessService.create({
        credentials: createApiFixture<WorkerAccessOptions["credentials"]>(
          { mintTeamTurnKey },
          "credentials",
        ),
        sessionKeys: createApiFixture<WorkerAccessOptions["sessionKeys"]>({ mint }, "sessionKeys"),
        permits: createApiFixture<WorkerAccessOptions["permits"]>({}, "permits"),
        perDayPrCap: 5,
      });
      const withoutRole = {
        projectId: "project-1",
        userId: "user-1",
        credentials: workerCredentials({ organizationId: "organization-1" }),
        keyRole: undefined,
      };
      // wrong-typed input: a role missing at run time (an old caller) is the case under test
      const args = withoutRole as unknown as EnsureArgs;

      await expect(access.ensure(args, probeWorker)).rejects.toThrow(
        "Langy turn has no known key role (got undefined)",
      );
      expect(probeWorker).not.toHaveBeenCalled();
      expect(mint).not.toHaveBeenCalled();
      expect(mintTeamTurnKey).not.toHaveBeenCalled();
    });
  });
});
