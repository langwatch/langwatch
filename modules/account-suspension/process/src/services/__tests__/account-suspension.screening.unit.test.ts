/**
 * The sign-up screening's switch-off (ADR-223): a company refused in enforce suspends its
 * founder through the one operation, with the screening as the actor.
 * Spec: modules/account-suspension/specs/account-suspension.feature
 */
import { beforeEach, describe, expect, it } from "vitest";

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
    let world: SuspensionWorld;
    let service: ReturnType<SuspensionWorld["service"]>;
    beforeEach(async () => {
      world = samsWorld();
      service = world.service();
      world.failing.add("attributedVirtualKeys");
      await service.suspendForRefusedCompany({ userId: SAM, screeningId: "screening_1" });
      world.failing.delete("attributedVirtualKeys");
      joinKimsTeam(world);
    });

    /** @scenario "A company refusal leaves a founder who shares an organization with other people under review, not switched off" */
    it("reruns it without disabling the team membership or revoking the key attributed there", async () => {
      world.tick(THREE_MINUTES);

      expect(await service.retryStuck()).toEqual({ retried: 1, failed: 0 });

      expect(world.membershipOf("org_team", SAM).disabledAt).toBeNull();
      expect(world.virtualKeys.every((key) => !key.revoked)).toBe(true);
    });

    /** @scenario "A company refusal leaves a founder who shares an organization with other people under review, not switched off" */
    it("keeps the screening's scope when an operator's suspend finishes the open row", async () => {
      const asOlivia = { kind: "operator", operatorUserId: OLIVIA } as const;
      await service.suspend({ userIds: [SAM], reason: "abuse report", actor: asOlivia });

      expect(world.membershipOf("org_team", SAM).disabledAt).toBeNull();
      expect(world.virtualKeys.every((key) => !key.revoked)).toBe(true);
    });
  });

  describe("given a suspension the screening started finds Sam already sharing a team", () => {
    /** @scenario "A company refusal leaves a founder who shares an organization with other people under review, not switched off" */
    it("stops before any step, so the account stays active and the team is left for staff", async () => {
      const world = joinKimsTeam(samsWorld());
      const asScreening = { kind: "screening", screeningId: "screening_1" } as const;

      await world.service().suspend({ userIds: [SAM], reason: "refused", actor: asScreening });

      const [row] = await world.repository.findNewest({ userId: SAM });
      expect(world.users.get(SAM)?.deactivatedAt).toBeNull();
      expect(world.membershipOf("org_team", SAM).disabledAt).toBeNull();
      expect(world.virtualKeys.every((key) => !key.revoked)).toBe(true);
      expect(row?.needsHuman.map((org) => org.organizationId)).toEqual(["org_team"]);
    });
  });

  describe("given Kim joins Sam's organization while the screening's suspension runs", () => {
    /** @scenario "A company refusal leaves a founder who shares an organization with other people under review, not switched off" */
    it("stops at the next step and names the organization for staff, the retirement kept", async () => {
      const world = samsWorld();
      world.virtualKeys.push({ organizationId: "org_sam", revoked: false, principalUserId: SAM });
      world.before.set("deactivate", async () => {
        world.addUser(KIM);
        world.memberships.push({ organizationId: "org_sam", userId: KIM, disabledAt: null });
      });

      await world.service().suspendForRefusedCompany({ userId: SAM, screeningId: "screening_1" });

      const [row] = await world.repository.findNewest({ userId: SAM });
      expect(world.membershipOf("org_sam", SAM).disabledAt).toBeNull();
      expect(world.virtualKeys.every((key) => !key.revoked)).toBe(true);
      expect(world.runners.get("project_sam")).toBe("running");
      expect(world.users.get(SAM)?.deactivatedAt).not.toBeNull();
      expect(row?.needsHuman.map((org) => org.organizationId)).toEqual(["org_sam"]);
    });
  });

  describe("given Kim joins Sam's organization during the screening suspension's last step", () => {
    /** @scenario "A company refusal leaves a founder who shares an organization with other people under review, not switched off" */
    it("names the organization for staff, read again once the steps are done", async () => {
      const world = samsWorld();
      world.before.set("memberships", async () => {
        world.addUser(KIM);
        world.memberships.push({ organizationId: "org_sam", userId: KIM, disabledAt: null });
      });

      await world.service().suspendForRefusedCompany({ userId: SAM, screeningId: "screening_1" });

      const [row] = await world.repository.findNewest({ userId: SAM });
      expect(row?.needsHuman.map((org) => org.organizationId)).toEqual(["org_sam"]);
    });
  });

  describe("given Kim joins mid-run and is disabled again before the run's last read", () => {
    /** @scenario "A company refusal leaves a founder who shares an organization with other people under review, not switched off" */
    it("keeps naming the organization that stopped the run", async () => {
      const world = samsWorld();
      const kimLeaves = async () => {
        world.membershipOf("org_sam", KIM).disabledAt = world.now();
      };
      world.before.set("deactivate", async () => {
        world.addUser(KIM);
        world.memberships.push({ organizationId: "org_sam", userId: KIM, disabledAt: null });
        world.before.set("standing", async () => {
          world.before.set("standing", kimLeaves);
        });
      });

      await world.service().suspendForRefusedCompany({ userId: SAM, screeningId: "screening_1" });

      const [row] = await world.repository.findNewest({ userId: SAM });
      expect(row?.needsHuman.map((org) => org.organizationId)).toEqual(["org_sam"]);
    });
  });
});
