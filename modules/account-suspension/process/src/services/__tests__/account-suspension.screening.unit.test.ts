/**
 * The sign-up screening's switch-off (ADR-223): a company refused in enforce suspends its
 * founder through the one operation, with the screening as the actor.
 * Spec: modules/account-suspension/specs/account-suspension.feature
 */
import { describe, expect, it } from "vitest";

import { SuspensionWorld } from "./support/suspension-world.ts";

const SAM = "user_sam";
const SCREENING_ACTOR = "system:sign-up-screening";

const OLIVIA = "user_olivia";
const KIM = "user_kim";
const THREE_MINUTES = 3 * 60 * 1000;

/** Sam also an enabled member of Kim's team organization, with a virtual key attributed there. */
function joinKimsTeam(world: SuspensionWorld): SuspensionWorld {
  world
    .addUser(KIM)
    .addOrganization("org_team", { members: [KIM, SAM], projects: ["project_team"] });
  world.virtualKeys.push({ organizationId: "org_team", revoked: false, principalUserId: SAM });
  return world;
}

/** Sam alone in his organization, his sign-up review still waiting on staff. */
function samsWorld(): SuspensionWorld {
  const world = new SuspensionWorld()
    .addUser(OLIVIA, { operator: true })
    .addUser(SAM)
    .addOrganization("org_sam", { members: [SAM], projects: ["project_sam"] });
  world.waitingOnReview.add(SAM);
  return world;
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

    /** @scenario "The sign-up screening switches an account off through the same operation" */
    it("suspends Sam no second time after an operator's own suspension came and went", async () => {
      const world = samsWorld();
      const service = world.service();
      const asOlivia = { kind: "operator", operatorUserId: OLIVIA } as const;
      await service.suspendForRefusedCompany({ userId: SAM, screeningId: "screening_1" });
      await service.unsuspend({ userId: SAM, reason: "looked fine", operatorUserId: OLIVIA });
      await service.suspend({ userIds: [SAM], reason: "abuse report", actor: asOlivia });
      await service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });

      await service.suspendForRefusedCompany({ userId: SAM, screeningId: "screening_1" });

      expect(world.users.get(SAM)?.deactivatedAt).toBeNull();
      const [newest] = await world.repository.findNewest({ userId: SAM });
      expect(newest?.actor).toEqual(asOlivia);
    });

    /** @scenario "The sign-up screening switches an account off through the same operation" */
    it("throws while an earlier lift is still restoring, so the delivery is retried", async () => {
      const world = samsWorld();
      const service = world.service();
      await service.suspend({
        userIds: [SAM],
        reason: "abuse report",
        actor: { kind: "operator", operatorUserId: OLIVIA },
      });
      world.failing.add("audit");
      await service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });
      world.failing.delete("audit");

      await expect(
        service.suspendForRefusedCompany({ userId: SAM, screeningId: "screening_1" }),
      ).rejects.toThrow("account_suspension_lift_unfinished");
    });

    /** @scenario "The sign-up screening switches an account off through the same operation" */
    it("throws when an owner fails unexpectedly, so the delivery is retried", async () => {
      const world = samsWorld();
      world.failing.add("isOperator");

      await expect(
        world.service().suspendForRefusedCompany({ userId: SAM, screeningId: "screening_1" }),
      ).rejects.toThrow("is to be retried");
    });

    /** @scenario "A company refusal never switches off a paying organization's member, an accepted account, or anybody in watch" */
    it("suspends nobody once staff accepted Sam's sign-up, however late the refusal arrives", async () => {
      const world = samsWorld();
      world.waitingOnReview.delete(SAM);

      await world.service().suspendForRefusedCompany({ userId: SAM, screeningId: "screening_1" });

      expect(await world.repository.findNewest({ userId: SAM })).toEqual([]);
      expect(world.users.get(SAM)?.deactivatedAt).toBeNull();
    });

    /** @scenario "A company refusal never switches off a paying organization's member, an accepted account, or anybody in watch" */
    it("suspends nobody once Sam holds a seat in a paying organization when the refusal arrives", async () => {
      const world = samsWorld();
      world.payingMembers.add(SAM);

      await world.service().suspendForRefusedCompany({ userId: SAM, screeningId: "screening_1" });

      expect(await world.repository.findNewest({ userId: SAM })).toEqual([]);
      expect(world.users.get(SAM)?.deactivatedAt).toBeNull();
    });
  });

  describe("given Sam also shares a team organization with other people", () => {
    /** @scenario "A company refusal leaves a founder who shares an organization with other people under review, not switched off" */
    it("suspends nobody and leaves the team membership and the key attributed there alone", async () => {
      const world = joinKimsTeam(samsWorld());

      await world.service().suspendForRefusedCompany({ userId: SAM, screeningId: "screening_1" });

      expect(await world.repository.findNewest({ userId: SAM })).toEqual([]);
      expect(world.users.get(SAM)?.deactivatedAt).toBeNull();
      expect(world.membershipOf("org_team", SAM).disabledAt).toBeNull();
      expect(world.virtualKeys.every((key) => !key.revoked)).toBe(true);
      expect(world.waitingOnReview.has(SAM)).toBe(true);
    });
  });

  describe("given the screening's suspension of Sam failed part way and Sam joined a team since", () => {
    /** @scenario "A company refusal leaves a founder who shares an organization with other people under review, not switched off" */
    it("reruns it without disabling the team membership or revoking the key attributed there", async () => {
      const world = samsWorld();
      const service = world.service();
      world.failing.add("attributedVirtualKeys");
      await service.suspendForRefusedCompany({ userId: SAM, screeningId: "screening_1" });
      world.failing.delete("attributedVirtualKeys");
      joinKimsTeam(world);
      world.tick(THREE_MINUTES);

      expect(await service.retryStuck()).toEqual({ retried: 1, failed: 0 });

      expect(world.membershipOf("org_team", SAM).disabledAt).toBeNull();
      expect(world.virtualKeys.every((key) => !key.revoked)).toBe(true);
    });
  });
});
