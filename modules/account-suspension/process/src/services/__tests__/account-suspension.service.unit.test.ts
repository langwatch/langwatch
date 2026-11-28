/**
 * The one suspension operation over every owner it calls (ADR-209).
 * Spec: modules/account-suspension/specs/account-suspension.feature
 */
import { describe, expect, it } from "vitest";

import { SuspensionWorld } from "./support/suspension-world.ts";

const OLIVIA = "user_olivia";
const SAM = "user_sam";
const AS_OLIVIA = { kind: "operator", operatorUserId: OLIVIA } as const;

/** Sam alone in his own organization, with a key of his own and everything an org holds. */
function samsWorld(): SuspensionWorld {
  const world = new SuspensionWorld()
    .addUser(OLIVIA, { operator: true })
    .addUser(SAM)
    .addOrganization("org_sam", { members: [SAM], projects: ["project_sam"] });
  world.apiKeys.push(
    { id: "key_personal", userId: SAM, organizationId: "org_sam", revoked: false },
    { id: "key_org", userId: null, organizationId: "org_sam", revoked: false },
  );
  world.virtualKeys.push({ organizationId: "org_sam", revoked: false });
  world.triggers.push({ projectId: "project_sam", active: true });
  return world;
}

function withSharedOrganization(world: SuspensionWorld): SuspensionWorld {
  world
    .addUser("user_ravi")
    .addOrganization("org_shared", { members: [SAM, "user_ravi"], projects: ["project_shared"] });
  world.apiKeys.push({
    id: "key_shared_org",
    userId: null,
    organizationId: "org_shared",
    revoked: false,
  });
  world.virtualKeys.push({ organizationId: "org_shared", revoked: false });
  world.triggers.push({ projectId: "project_shared", active: true });
  return world;
}

describe("AccountSuspensionService.suspend", () => {
  describe("given Sam alone in his organization", () => {
    /** @scenario "A suspension switches the person off and ends every credential" */
    it("retires him, ends his credentials and stops everything his organization runs", async () => {
      const world = samsWorld();

      const { suspension, changed } = await world
        .service()
        .suspend({ userId: SAM, reason: "abuse report", actor: AS_OLIVIA });

      expect(world.users.get(SAM)).toMatchObject({ held: true, deactivatedAt: expect.anything() });
      expect(world.signedIn.has(SAM)).toBe(false);
      expect(world.membershipOf("org_sam", SAM).disabledAt).not.toBeNull();
      expect(world.apiKeys.every((key) => key.revoked)).toBe(true);
      expect(world.virtualKeys.every((key) => key.revoked)).toBe(true);
      expect(world.triggers.every((trigger) => !trigger.active)).toBe(true);
      expect(world.runners.get("project_sam")).toBe("stopped");
      expect(changed).toEqual({
        accountRetired: true,
        memberships: 1,
        apiKeys: 2,
        virtualKeys: 1,
        triggers: 1,
        runners: 1,
        runnersConfigured: true,
      });
      expect(suspension).toMatchObject({ status: "active", failedSteps: [], needsHuman: [] });
    });

    /** @scenario "A suspension writes an audit row naming everyone involved" */
    it("writes an accountSuspension.suspended row naming Olivia, the reason and the counts", async () => {
      const world = samsWorld();

      await world.service().suspend({ userId: SAM, reason: "abuse report", actor: AS_OLIVIA });

      expect(world.audit).toEqual([
        expect.objectContaining({
          action: "accountSuspension.suspended",
          userId: OLIVIA,
          targetKind: "user",
          targetId: SAM,
          metadata: expect.objectContaining({
            reason: "abuse report",
            actor: AS_OLIVIA,
            changed: expect.objectContaining({ apiKeys: 2, virtualKeys: 1 }),
          }),
        }),
      ]);
    });
  });

  describe("given Sam also shares an organization with Ravi", () => {
    /** @scenario "An organization with another active member is left alone and reported" */
    it("disables only Sam's membership there and reports it as needing a person", async () => {
      const world = withSharedOrganization(samsWorld());

      const { suspension } = await world
        .service()
        .suspend({ userId: SAM, reason: "abuse report", actor: AS_OLIVIA });

      expect(world.membershipOf("org_shared", SAM).disabledAt).not.toBeNull();
      expect(world.membershipOf("org_shared", "user_ravi").disabledAt).toBeNull();
      expect(world.apiKeys.find((key) => key.id === "key_shared_org")?.revoked).toBe(false);
      expect(world.virtualKeys.find((key) => key.organizationId === "org_shared")?.revoked).toBe(
        false,
      );
      expect(world.triggers.find((trigger) => trigger.projectId === "project_shared")?.active).toBe(
        true,
      );
      expect(world.runners.get("project_shared")).toBe("running");
      expect(suspension.needsHuman).toEqual([
        {
          organizationId: "org_shared",
          organizationName: "org_shared name",
          otherActiveMembers: 1,
          otherMembers: [{ userId: "user_ravi", email: "user_ravi@example.test" }],
          projects: 1,
        },
      ]);
    });
  });

  describe("given Sam was suspended once", () => {
    /** @scenario "Suspending twice gives the same end state" */
    it("changes nothing more, counts no new change and keeps one open suspension", async () => {
      const world = samsWorld();
      const service = world.service();
      const first = await service.suspend({
        userId: SAM,
        reason: "abuse report",
        actor: AS_OLIVIA,
      });

      const second = await service.suspend({ userId: SAM, reason: "again", actor: AS_OLIVIA });

      expect(second.changed).toEqual({
        accountRetired: false,
        memberships: 0,
        apiKeys: 0,
        virtualKeys: 0,
        triggers: 0,
        runners: 0,
        runnersConfigured: true,
      });
      expect(second.suspension.id).toBe(first.suspension.id);
      expect(second.suspension.counts).toEqual(first.suspension.counts);
      expect(await world.repository.findOpen({ userId: SAM })).toHaveLength(1);
    });
  });

  describe("given the virtual key step fails", () => {
    /** @scenario "A suspension that failed part way is finished by the next run" */
    it("still runs every other step, stays suspending, and the next run finishes it", async () => {
      const world = samsWorld();
      const service = world.service();
      world.failing.add("virtualKeys");

      const failed = await service.suspend({
        userId: SAM,
        reason: "abuse report",
        actor: AS_OLIVIA,
      });

      expect(failed.suspension).toMatchObject({
        status: "suspending",
        failedSteps: ["virtual_keys"],
      });
      expect(world.runners.get("project_sam")).toBe("stopped");
      expect(world.membershipOf("org_sam", SAM).disabledAt).not.toBeNull();

      world.failing.delete("virtualKeys");
      const finished = await service.suspend({
        userId: SAM,
        reason: "abuse report",
        actor: AS_OLIVIA,
      });

      expect(finished.suspension).toMatchObject({ status: "active", failedSteps: [] });
      expect(world.virtualKeys.every((key) => key.revoked)).toBe(true);
    });
  });

  describe("when the person may not be suspended", () => {
    /** @scenario "A platform operator cannot be suspended" */
    it("refuses an operator and changes nothing", async () => {
      const world = samsWorld().addUser("user_priya", { operator: true });

      await expect(
        world.service().suspend({ userId: "user_priya", reason: "r", actor: AS_OLIVIA }),
      ).rejects.toMatchObject({ code: "account_suspension_operator_refused" });
      expect(world.users.get("user_priya")).toMatchObject({ held: false, deactivatedAt: null });
      expect(await world.repository.findOpen({ userId: "user_priya" })).toEqual([]);
    });

    /** @scenario "Nobody suspends themself" */
    it("refuses the caller suspending themself", async () => {
      const world = samsWorld();

      await expect(
        world.service().suspend({
          userId: SAM,
          reason: "r",
          actor: { kind: "operator", operatorUserId: SAM },
        }),
      ).rejects.toMatchObject({ code: "account_suspension_self_refused" });
      expect(world.users.get(SAM)).toMatchObject({ held: false, deactivatedAt: null });
    });

    /** @scenario "An unknown person is refused by name" */
    it("refuses an id that names nobody", async () => {
      await expect(
        samsWorld().service().suspend({ userId: "user_nobody", reason: "r", actor: AS_OLIVIA }),
      ).rejects.toMatchObject({ code: "account_suspension_user_not_found" });
    });
  });
});

describe("AccountSuspensionService.unsuspend", () => {
  /** @scenario "Unsuspend gives back sign-in and nothing else" */
  it("gives back the account, the membership and the runners, and says what stays off", async () => {
    const world = samsWorld();
    const service = world.service();
    await service.suspend({ userId: SAM, reason: "abuse report", actor: AS_OLIVIA });

    const result = await service.unsuspend({
      userId: SAM,
      reason: "appeal accepted",
      operatorUserId: OLIVIA,
    });

    expect(world.users.get(SAM)).toMatchObject({ held: false, deactivatedAt: null });
    expect(world.membershipOf("org_sam", SAM).disabledAt).toBeNull();
    expect(world.runners.get("project_sam")).toBe("running");
    expect(world.apiKeys.every((key) => key.revoked)).toBe(true);
    expect(world.virtualKeys.every((key) => key.revoked)).toBe(true);
    expect(world.triggers.every((trigger) => !trigger.active)).toBe(true);
    expect(result).toMatchObject({
      accountReactivated: true,
      membershipsRestored: 1,
      membershipsNotRestored: [],
      runnersResumed: 1,
      failedSteps: [],
      staysOff: ["api_keys", "virtual_keys", "browser_sessions", "cli_logins", "triggers"],
      suspension: { status: "lifted", liftedByUserId: OLIVIA, liftReason: "appeal accepted" },
    });
    expect(world.audit.at(-1)).toMatchObject({
      action: "accountSuspension.lifted",
      userId: OLIVIA,
      targetId: SAM,
      metadata: expect.objectContaining({ reason: "appeal accepted" }),
    });
  });

  /** @scenario "Unsuspend re-enables only the memberships the suspension disabled" */
  it("leaves a membership that was disabled before the suspension disabled", async () => {
    const world = samsWorld().addOrganization("org_old", { members: [SAM] });
    world.membershipOf("org_old", SAM).disabledAt = world.now();
    const service = world.service();
    await service.suspend({ userId: SAM, reason: "abuse report", actor: AS_OLIVIA });

    await service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });

    expect(world.membershipOf("org_old", SAM).disabledAt).not.toBeNull();
    expect(world.membershipOf("org_sam", SAM).disabledAt).toBeNull();
  });

  /** @scenario "Unsuspend gives back sign-in and nothing else" */
  it("reports a membership the organization would not take back instead of throwing", async () => {
    const world = samsWorld();
    const service = world.service();
    await service.suspend({ userId: SAM, reason: "abuse report", actor: AS_OLIVIA });
    world.seatless.add("org_sam");

    const result = await service.unsuspend({
      userId: SAM,
      reason: "appeal",
      operatorUserId: OLIVIA,
    });

    expect(result.membershipsNotRestored).toEqual([
      { organizationId: "org_sam", code: "seat_limit_reached" },
    ]);
    expect(world.users.get(SAM)?.deactivatedAt).toBeNull();
  });

  /** @scenario "Unsuspend gives back sign-in and nothing else" */
  it("leaves an account that was retired before the suspension retired", async () => {
    const world = samsWorld();
    const sam = world.users.get(SAM);
    if (sam) sam.deactivatedAt = world.now();
    const service = world.service();
    await service.suspend({ userId: SAM, reason: "abuse report", actor: AS_OLIVIA });

    const result = await service.unsuspend({
      userId: SAM,
      reason: "appeal",
      operatorUserId: OLIVIA,
    });

    expect(result.accountReactivated).toBe(false);
    expect(world.users.get(SAM)).toMatchObject({ held: false, deactivatedAt: expect.anything() });
  });

  /** @scenario "Unsuspending a person with no open suspension is refused" */
  it("refuses a person who is not suspended, and refuses a second lift", async () => {
    const world = samsWorld();
    const service = world.service();

    await expect(
      service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA }),
    ).rejects.toMatchObject({ code: "account_not_suspended" });

    await service.suspend({ userId: SAM, reason: "abuse report", actor: AS_OLIVIA });
    await service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });
    await expect(
      service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA }),
    ).rejects.toMatchObject({ code: "account_not_suspended" });
  });
});

describe("AccountSuspensionService.preview", () => {
  /** @scenario "A preview lists what a suspension would change and changes nothing" */
  it("lists Sam's own and shared organizations and changes nothing", async () => {
    const world = withSharedOrganization(samsWorld());

    const preview = await world.service().preview({ userId: SAM });

    expect(preview.ownOrganizations).toEqual([
      { organizationId: "org_sam", organizationName: "org_sam name", projects: 1 },
    ]);
    expect(preview.sharedOrganizations.map((org) => org.organizationId)).toEqual(["org_shared"]);
    expect(preview.openSuspension).toBeNull();
    expect(world.users.get(SAM)).toMatchObject({ held: false, deactivatedAt: null });
    expect(world.apiKeys.some((key) => key.revoked)).toBe(false);
    expect(world.audit).toEqual([]);
  });
});
