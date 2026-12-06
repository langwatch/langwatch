/**
 * The sign-up screening's switch-off (ADR-223): a company refused in enforce suspends its
 * founder through the one operation, with the screening as the actor.
 * Spec: modules/account-suspension/specs/account-suspension.feature
 */
import { describe, expect, it } from "vitest";

import { SuspensionWorld } from "./support/suspension-world.ts";

const SAM = "user_sam";
const SCREENING_ACTOR = "system:sign-up-screening";

function samsWorld(): SuspensionWorld {
  return new SuspensionWorld()
    .addUser("user_olivia", { operator: true })
    .addUser(SAM)
    .addOrganization("org_sam", { members: [SAM], projects: ["project_sam"] });
}

describe("AccountSuspensionService.suspendForRefusedCompany", () => {
  describe("given the sign-up screening refused a company Sam created", () => {
    /** @scenario "The sign-up screening switches an account off through the same operation" */
    /** @scenario "A refused company switches the account off through ADR-209's suspension, as the sign-up screening" */
    it("suspends Sam as the sign-up screening, retired and audited as the system", async () => {
      const world = samsWorld();

      await world.service().suspendForRefusedCompany({ userId: SAM, screeningId: "screening_1" });

      const [row] = await world.repository.findNewest({ userId: SAM });
      expect(row).toMatchObject({
        status: "active",
        actor: { kind: "screening", screeningId: "screening_1" },
      });
      expect(world.users.get(SAM)?.deactivatedAt).not.toBeNull();
      expect(world.deactivatedBy).toEqual([
        { id: SAM, actor: { type: "system", id: SCREENING_ACTOR } },
      ]);
      expect(world.audit).toEqual([
        expect.objectContaining({ action: "accountSuspension.suspended", userId: SCREENING_ACTOR }),
      ]);
    });

    /** @scenario "The sign-up screening switches an account off through the same operation" */
    /** @scenario "A refused company switches the account off through ADR-209's suspension, as the sign-up screening" */
    it("suspends Sam no second time when the refusal is delivered again, even after a lift", async () => {
      const world = samsWorld();
      const service = world.service();
      await service.suspendForRefusedCompany({ userId: SAM, screeningId: "screening_1" });
      await service.unsuspend({
        userId: SAM,
        reason: "looked fine",
        operatorUserId: "user_olivia",
      });

      await service.suspendForRefusedCompany({ userId: SAM, screeningId: "screening_1" });

      const [newest] = await world.repository.findNewest({ userId: SAM });
      expect(newest?.liftedAt).not.toBeNull();
      expect(world.users.get(SAM)?.deactivatedAt).toBeNull();
    });
  });
});
