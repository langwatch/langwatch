/**
 * The one suspension operation over every owner it calls (ADR-209).
 * Spec: modules/account-suspension/specs/account-suspension.feature
 */
import type {
  AccountSuspensionActor,
  AccountSuspensionResult,
} from "@langwatch/account-suspension-contract";
import { beforeEach, describe, expect, it } from "vitest";

import { ZERO_COUNTS } from "../../rules/account-suspension.rules.ts";
import type { AccountSuspensionService } from "../account-suspension.service.ts";
import { SuspensionWorld } from "./support/suspension-world.ts";

const OLIVIA = "user_olivia";
const SAM = "user_sam";
const AS_OLIVIA = { kind: "operator", operatorUserId: OLIVIA } as const;
const AS_AGENT = {
  kind: "agent",
  operatorUserId: OLIVIA,
  requesterId: "requester_1",
  requesterName: "Olivia's agent",
  requestId: "request_1",
} as const;
const THREE_MINUTES = 3 * 60 * 1000;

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

/** Suspends one person and answers their result; fails the test on a refusal. */
async function suspendOne({
  service,
  userId = SAM,
  reason = "abuse report",
  actor = AS_OLIVIA,
}: {
  service: AccountSuspensionService;
  userId?: string;
  reason?: string;
  actor?: AccountSuspensionActor;
}): Promise<AccountSuspensionResult> {
  const { outcomes } = await service.suspend({ userIds: [userId], reason, actor });
  const [outcome] = outcomes;
  if (outcome?.outcome !== "suspended") throw new Error(`refused: ${JSON.stringify(outcome)}`);
  return outcome.result;
}

describe("AccountSuspensionService.suspend", () => {
  describe("given Sam alone in his organization", () => {
    /** @scenario "A suspension switches the person off and ends every credential" */
    it("retires him, ends his credentials and stops everything his organization runs", async () => {
      const world = samsWorld();

      const { suspension, changed } = await suspendOne({ service: world.service() });

      expect(world.users.get(SAM)).toMatchObject({ held: true, deactivatedAt: expect.anything() });
      expect(world.signedIn.has(SAM)).toBe(false);
      // Sam is the last administrator of his own organization, so it keeps his membership.
      expect(world.membershipOf("org_sam", SAM).disabledAt).toBeNull();
      expect(world.apiKeys.every((key) => key.revoked)).toBe(true);
      expect(world.legacyKeys.get("project_sam")).toBe("retired");
      expect(world.virtualKeys.every((key) => key.revoked)).toBe(true);
      expect(world.triggers.every((trigger) => !trigger.active)).toBe(true);
      expect(world.runners.get("project_sam")).toBe("stopped");
      expect(changed).toEqual({
        accountRetired: true,
        memberships: 0,
        apiKeys: 2,
        legacyProjectKeys: 1,
        virtualKeys: 1,
        attributedVirtualKeys: 0,
        triggers: 1,
        runners: 1,
        runnersConfigured: true,
      });
      expect(suspension).toMatchObject({ status: "active", failedSteps: [], needsHuman: [] });
    });

    /** @scenario "A suspension writes an audit row naming everyone involved" */
    it("writes an accountSuspension.suspended row naming Olivia, the reason and the counts", async () => {
      const world = samsWorld();

      await suspendOne({ service: world.service() });

      expect(world.audit).toEqual([
        expect.objectContaining({
          action: "accountSuspension.suspended",
          userId: OLIVIA,
          targetKind: "user",
          targetId: SAM,
          metadata: expect.objectContaining({
            reason: "abuse report",
            actor: AS_OLIVIA,
            changed: expect.objectContaining({ apiKeys: 2, virtualKeys: 1, legacyProjectKeys: 1 }),
          }),
        }),
      ]);
    });
  });

  describe("given Sam also shares an organization with Ravi", () => {
    /** @scenario "An organization with another active member is left alone and reported" */
    it("disables only Sam's membership there and reports it as needing a person", async () => {
      const world = withSharedOrganization(samsWorld());

      const { suspension } = await suspendOne({ service: world.service() });

      expect(world.membershipOf("org_shared", SAM).disabledAt).not.toBeNull();
      expect(world.membershipOf("org_shared", "user_ravi").disabledAt).toBeNull();
      expect(world.apiKeys.find((key) => key.id === "key_shared_org")?.revoked).toBe(false);
      expect(world.legacyKeys.get("project_shared")).toBe("live");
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

    describe("and in it Sam created a virtual key, another is his and Ravi created a third", () => {
      function withKeys(): SuspensionWorld {
        const world = withSharedOrganization(samsWorld());
        world.virtualKeys.push(
          { organizationId: "org_shared", revoked: false, createdById: SAM },
          { organizationId: "org_shared", revoked: false, principalUserId: SAM },
          { organizationId: "org_shared", revoked: false, createdById: "user_ravi" },
        );
        return world;
      }

      /** @scenario "In a shared organization only the virtual keys that are the person's own are revoked" */
      it("revokes Sam's two, leaves Ravi's and the organization's runs, and still lists it", async () => {
        const world = withKeys();

        const { suspension, changed } = await suspendOne({ service: world.service() });

        const shared = world.virtualKeys.filter((key) => key.organizationId === "org_shared");
        expect(shared.filter((key) => key.revoked)).toEqual([
          expect.objectContaining({ createdById: SAM }),
          expect.objectContaining({ principalUserId: SAM }),
        ]);
        expect(shared.find((key) => key.createdById === "user_ravi")?.revoked).toBe(false);
        expect(changed.attributedVirtualKeys).toBe(2);
        expect(world.triggers.find((t) => t.projectId === "project_shared")?.active).toBe(true);
        expect(world.runners.get("project_shared")).toBe("running");
        expect(suspension.needsHuman.map((org) => org.organizationId)).toEqual(["org_shared"]);
      });

      /** @scenario "A failed attributed virtual key step is named and finished by the next run" */
      it("names the failed step, then the next run revokes them and is active", async () => {
        const world = withKeys();
        const service = world.service();
        world.failing.add("attributedVirtualKeys");

        const failed = await suspendOne({ service });
        expect(failed.suspension).toMatchObject({
          status: "suspending",
          failedSteps: ["attributed_virtual_keys"],
        });

        world.failing.delete("attributedVirtualKeys");
        const finished = await suspendOne({ service });

        expect(finished.suspension).toMatchObject({ status: "active", failedSteps: [] });
        expect(finished.changed.attributedVirtualKeys).toBe(2);
      });
    });
  });

  describe("given Sam was suspended once", () => {
    /** @scenario "Suspending twice gives the same end state" */
    it("changes nothing more, counts no new change and keeps one open suspension", async () => {
      const world = samsWorld();
      const service = world.service();
      const first = await suspendOne({ service });

      const second = await suspendOne({ service, reason: "again" });

      expect(second.changed).toEqual({
        accountRetired: false,
        memberships: 0,
        apiKeys: 0,
        legacyProjectKeys: 0,
        virtualKeys: 0,
        attributedVirtualKeys: 0,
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

      const failed = await suspendOne({ service });

      expect(failed.suspension).toMatchObject({
        status: "suspending",
        failedSteps: ["virtual_keys"],
      });
      expect(world.runners.get("project_sam")).toBe("stopped");

      world.failing.delete("virtualKeys");
      const finished = await suspendOne({ service });

      expect(finished.suspension).toMatchObject({ status: "active", failedSteps: [] });
      expect(world.virtualKeys.every((key) => key.revoked)).toBe(true);
    });
  });

  describe("when the person may not be suspended", () => {
    /** @scenario "A platform operator cannot be suspended" */
    it("refuses an operator and changes nothing", async () => {
      const world = samsWorld().addUser("user_priya", { operator: true });

      const { outcomes } = await world
        .service()
        .suspend({ userIds: ["user_priya"], reason: "r", actor: AS_OLIVIA });

      expect(outcomes).toEqual([
        expect.objectContaining({
          userId: "user_priya",
          outcome: "refused",
          code: "account_suspension_operator_refused",
        }),
      ]);
      expect(world.users.get("user_priya")).toMatchObject({ held: false, deactivatedAt: null });
      expect(await world.repository.findOpen({ userId: "user_priya" })).toEqual([]);
    });

    /** @scenario "Nobody suspends themself" */
    it("refuses the caller suspending themself", async () => {
      const world = samsWorld();

      const { outcomes } = await world.service().suspend({
        userIds: [SAM],
        reason: "r",
        actor: { kind: "operator", operatorUserId: SAM },
      });

      expect(outcomes).toEqual([
        expect.objectContaining({ outcome: "refused", code: "account_suspension_self_refused" }),
      ]);
      expect(world.users.get(SAM)).toMatchObject({ held: false, deactivatedAt: null });
    });

    /** @scenario "An unknown person is refused by name" */
    it("refuses an id that names nobody", async () => {
      const { outcomes } = await samsWorld()
        .service()
        .suspend({ userIds: ["user_nobody"], reason: "r", actor: AS_OLIVIA });

      expect(outcomes).toEqual([
        expect.objectContaining({
          userId: "user_nobody",
          outcome: "refused",
          code: "account_suspension_user_not_found",
        }),
      ]);
    });
  });

  describe("when one decision names several people", () => {
    /** @scenario "One decision suspends several people, each on their own row" */
    it("suspends Sam and Tom on their own rows, one result each in the order named", async () => {
      const world = samsWorld()
        .addUser("user_tom")
        .addOrganization("org_tom", { members: ["user_tom"], projects: ["project_tom"] });

      const { outcomes } = await world
        .service()
        .suspend({ userIds: ["user_tom", SAM], reason: "abuse report", actor: AS_OLIVIA });

      expect(outcomes.map((outcome) => [outcome.userId, outcome.outcome])).toEqual([
        ["user_tom", "suspended"],
        [SAM, "suspended"],
      ]);
      const [tom] = await world.repository.findOpen({ userId: "user_tom" });
      const [sam] = await world.repository.findOpen({ userId: SAM });
      expect(tom?.id).not.toBe(sam?.id);
      expect([tom?.reason, sam?.reason]).toEqual(["abuse report", "abuse report"]);
      expect(world.legacyKeys.get("project_tom")).toBe("retired");
    });

    /** @scenario "A refusal for one person does not stop the others" */
    it("suspends Sam and refuses the operator, Olivia herself and the unknown id by user id", async () => {
      const world = samsWorld().addUser("user_priya", { operator: true });

      const { outcomes } = await world.service().suspend({
        userIds: ["user_priya", OLIVIA, "user_nobody", SAM],
        reason: "abuse report",
        actor: AS_OLIVIA,
      });

      expect(
        outcomes.map((outcome) => [
          outcome.userId,
          outcome.outcome === "refused" ? outcome.code : outcome.outcome,
        ]),
      ).toEqual([
        ["user_priya", "account_suspension_operator_refused"],
        [OLIVIA, "account_suspension_self_refused"],
        ["user_nobody", "account_suspension_user_not_found"],
        [SAM, "suspended"],
      ]);
      expect(world.users.get(SAM)?.held).toBe(true);
    });
  });
});

describe("AccountSuspensionService.suspend, beside a retired account", () => {
  /** @scenario "An organization whose other enabled member is a retired account is switched off" */
  it("counts the organization as Sam's own and switches it off", async () => {
    const world = samsWorld()
      .addUser("user_tom")
      .addOrganization("org_pair", { members: [SAM, "user_tom"], projects: ["project_pair"] });
    world.triggers.push({ projectId: "project_pair", active: true });
    const tom = world.users.get("user_tom");
    if (tom) tom.deactivatedAt = world.now();

    const { suspension } = await suspendOne({ service: world.service() });

    expect(suspension.needsHuman.map((org) => org.organizationId)).not.toContain("org_pair");
    expect(world.triggers.find((trigger) => trigger.projectId === "project_pair")?.active).toBe(
      false,
    );
    expect(world.runners.get("project_pair")).toBe("stopped");
  });
});

describe("AccountSuspensionService.retryStuck", () => {
  describe("given an approved agent's suspension of Sam failed part way three minutes ago", () => {
    /** @scenario "The sweep finishes a suspension that failed part way, without a new approval" */
    it("finishes it with the actor it recorded", async () => {
      const world = samsWorld();
      const service = world.service();
      world.failing.add("virtualKeys");
      await suspendOne({ service, actor: AS_AGENT });
      world.failing.delete("virtualKeys");
      world.tick(THREE_MINUTES);

      const swept = await service.retryStuck();

      const [row] = await world.repository.findOpen({ userId: SAM });
      expect(swept).toEqual({ retried: 1, failed: 0 });
      expect(row).toMatchObject({ status: "active", failedSteps: [], actor: AS_AGENT });
      expect(world.virtualKeys.every((key) => key.revoked)).toBe(true);
    });
  });

  describe("given Sam's suspension failed part way a minute ago", () => {
    /** @scenario "The sweep leaves a run that may still be going alone" */
    it("retries nothing", async () => {
      const world = samsWorld();
      const service = world.service();
      world.failing.add("virtualKeys");
      await suspendOne({ service });
      world.tick(60 * 1000);

      const swept = await service.retryStuck();

      const [row] = await world.repository.findOpen({ userId: SAM });
      expect(swept).toEqual({ retried: 0, failed: 0 });
      expect(row).toMatchObject({ status: "suspending", retries: 0 });
    });
  });

  describe("given the virtual key step fails on every run", () => {
    async function failedFiveTimes(): Promise<{
      world: SuspensionWorld;
      service: AccountSuspensionService;
    }> {
      const world = samsWorld();
      const service = world.service();
      world.failing.add("virtualKeys");
      await suspendOne({ service });
      for (let sweep = 0; sweep < 5; sweep++) {
        world.tick(THREE_MINUTES);
        await service.retryStuck();
      }
      return { world, service };
    }

    /** @scenario "A suspension that keeps failing is marked failed and raises an alert" */
    it("marks it failed after five retries, alerts once and stops retrying", async () => {
      const { world, service } = await failedFiveTimes();

      const [row] = await world.repository.findOpen({ userId: SAM });
      expect(row).toMatchObject({ status: "failed", retries: 5, failedSteps: ["virtual_keys"] });
      const alerts = world.log.lines.filter(
        (line) => line.msg === "account suspension failed after retries",
      );
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toMatchObject({
        level: 50,
        suspensionId: row?.id,
        userId: SAM,
        failedSteps: ["virtual_keys"],
      });

      world.tick(THREE_MINUTES);
      await expect(service.retryStuck()).resolves.toEqual({ retried: 0, failed: 0 });
    });

    /** @scenario "An operator's run of a failed suspension retries it" */
    it("is active again with no retries once an operator reruns it and the step works", async () => {
      const { world, service } = await failedFiveTimes();
      world.failing.delete("virtualKeys");

      const rerun = await suspendOne({ service });

      expect(rerun.suspension).toMatchObject({ status: "active", retries: 0, failedSteps: [] });
    });

    /** @scenario "A failed suspension can still be lifted" */
    it("can still be lifted", async () => {
      const { service } = await failedFiveTimes();

      const lifted = await service.unsuspend({
        userId: SAM,
        reason: "appeal accepted",
        operatorUserId: OLIVIA,
      });

      expect(lifted.suspension.status).toBe("lifted");
    });
  });
});

describe("AccountSuspensionService.unsuspend", () => {
  /** @scenario "Unsuspend gives back sign-in and nothing else" */
  it("gives back the account, the membership and the runners, and says what stays off", async () => {
    const world = withSharedOrganization(samsWorld());
    const service = world.service();
    await suspendOne({ service });

    const result = await service.unsuspend({
      userId: SAM,
      reason: "appeal accepted",
      operatorUserId: OLIVIA,
    });

    expect(world.users.get(SAM)).toMatchObject({ held: false, deactivatedAt: null });
    expect(world.membershipOf("org_shared", SAM).disabledAt).toBeNull();
    expect(world.runners.get("project_sam")).toBe("running");
    expect(world.apiKeys.find((key) => key.id === "key_personal")?.revoked).toBe(true);
    expect(world.legacyKeys.get("project_sam")).toBe("retired");
    expect(world.virtualKeys.find((key) => key.organizationId === "org_sam")?.revoked).toBe(true);
    expect(world.triggers.find((trigger) => trigger.projectId === "project_sam")?.active).toBe(
      false,
    );
    expect(result).toMatchObject({
      accountReactivated: true,
      membershipsRestored: 1,
      membershipsNotRestored: [],
      runnersResumed: 1,
      failedSteps: [],
      staysOff: [
        "api_keys",
        "legacy_project_keys",
        "virtual_keys",
        "browser_sessions",
        "cli_logins",
        "triggers",
      ],
      suspension: { status: "lifted", liftedByUserId: OLIVIA, liftReason: "appeal accepted" },
    });
    expect(world.audit.at(-1)).toMatchObject({
      action: "accountSuspension.lifted",
      userId: OLIVIA,
      targetId: SAM,
      metadata: expect.objectContaining({ reason: "appeal accepted" }),
    });
  });

  /** @scenario "Unsuspend gives back sign-in and nothing else" */
  it("leaves a runner someone stopped before the suspension stopped", async () => {
    const world = samsWorld().addOrganization("org_sam_2", {
      members: [SAM],
      projects: ["project_paused"],
    });
    world.runners.set("project_paused", "stopped");
    const service = world.service();
    await suspendOne({ service });

    await service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });

    expect(world.runners.get("project_paused")).toBe("stopped");
    expect(world.runners.get("project_sam")).toBe("running");
  });

  /** @scenario "Unsuspend re-enables only the memberships the suspension disabled" */
  it("leaves a membership that was disabled before the suspension disabled", async () => {
    const world = samsWorld().addOrganization("org_old", { members: [SAM] });
    world.membershipOf("org_old", SAM).disabledAt = world.now();
    const service = world.service();
    await suspendOne({ service });

    await service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });

    expect(world.membershipOf("org_old", SAM).disabledAt).not.toBeNull();
    expect(world.membershipOf("org_sam", SAM).disabledAt).toBeNull();
  });

  /** @scenario "Unsuspend gives back sign-in and nothing else" */
  it("leaves an account that was retired before the suspension retired", async () => {
    const world = samsWorld();
    const sam = world.users.get(SAM);
    if (sam) sam.deactivatedAt = world.now();
    const service = world.service();
    await suspendOne({ service });

    const result = await service.unsuspend({
      userId: SAM,
      reason: "appeal",
      operatorUserId: OLIVIA,
    });

    expect(result.accountReactivated).toBe(false);
    expect(world.users.get(SAM)).toMatchObject({ held: false, deactivatedAt: expect.anything() });
  });

  /** @scenario "Unsuspend gives back sign-in and nothing else" */
  it("stays lifting when a restore step fails, and the next unsuspend finishes it", async () => {
    const world = samsWorld();
    const service = world.service();
    await suspendOne({ service });
    world.failing.add("audit");

    const partial = await service.unsuspend({
      userId: SAM,
      reason: "appeal",
      operatorUserId: OLIVIA,
    });
    expect(partial).toMatchObject({ failedSteps: ["audit"], suspension: { status: "lifting" } });

    world.failing.delete("audit");
    const finished = await service.unsuspend({
      userId: SAM,
      reason: "appeal",
      operatorUserId: OLIVIA,
    });

    expect(finished).toMatchObject({ failedSteps: [], suspension: { status: "lifted" } });
    expect(world.users.get(SAM)).toMatchObject({ held: false, deactivatedAt: null });
  });

  /** @scenario "Unsuspending a person with no open suspension is refused" */
  it("refuses a person who is not suspended, and refuses a second lift", async () => {
    const world = samsWorld();
    const service = world.service();

    await expect(
      service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA }),
    ).rejects.toMatchObject({ code: "account_not_suspended" });

    await suspendOne({ service });
    await service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });
    await expect(
      service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA }),
    ).rejects.toMatchObject({ code: "account_not_suspended" });
  });
});

describe("AccountSuspensionService.preview", () => {
  /** @scenario "A preview lists what a suspension would change and changes nothing" */
  it("lists Sam's own and shared organizations, refuses an operator, and changes nothing", async () => {
    const world = withSharedOrganization(samsWorld());

    const { accounts } = await world
      .service()
      .preview({ userIds: [SAM, OLIVIA], operatorUserId: "user_other_operator" });

    const [sam, olivia] = accounts;
    if (sam?.outcome !== "previewed") throw new Error("Sam was not previewed");
    expect(sam.preview.ownOrganizations).toEqual([
      { organizationId: "org_sam", organizationName: "org_sam name", projects: 1 },
    ]);
    expect(sam.preview.sharedOrganizations.map((org) => org.organizationId)).toEqual([
      "org_shared",
    ]);
    expect(sam.preview.openSuspension).toBeNull();
    expect(olivia).toMatchObject({
      outcome: "refused",
      code: "account_suspension_operator_refused",
    });
    expect(world.users.get(SAM)).toMatchObject({ held: false, deactivatedAt: null });
    expect(world.apiKeys.some((key) => key.revoked)).toBe(false);
    expect(world.audit).toEqual([]);
  });
});

describe("AccountSuspensionService.preview, of a person who holds a paid seat", () => {
  /** @scenario "A preview names the organizations where the person holds a paid seat" */
  it("names each organization where the seat is paid, and still previews", async () => {
    const world = withSharedOrganization(samsWorld());
    world.paidOrganizations.add("org_shared");

    const { accounts } = await world.service().preview({ userIds: [SAM], operatorUserId: OLIVIA });

    const [sam] = accounts;
    if (sam?.outcome !== "previewed") throw new Error("Sam was not previewed");
    expect(sam.preview.paidSeatOrganizations).toEqual([
      { organizationId: "org_shared", organizationName: "org_shared name" },
    ]);
  });

  /** @scenario "A preview names the organizations where the person holds a paid seat" */
  it("names none for a person with no paid seat", async () => {
    const world = samsWorld();

    const { accounts } = await world.service().preview({ userIds: [SAM], operatorUserId: OLIVIA });

    const [sam] = accounts;
    if (sam?.outcome !== "previewed") throw new Error("Sam was not previewed");
    expect(sam.preview.paidSeatOrganizations).toEqual([]);
  });

  /** @scenario "A preview names the organizations where the person holds a paid seat" */
  it("still previews, naming none and logging the person's id, when the paid seats cannot be read", async () => {
    const world = samsWorld();
    world.failing.add("paidSeats");

    const { accounts } = await world.service().preview({ userIds: [SAM], operatorUserId: OLIVIA });

    const [sam] = accounts;
    if (sam?.outcome !== "previewed") throw new Error("Sam was not previewed");
    expect(sam.preview.paidSeatOrganizations).toEqual([]);
    const logged = world.log.lines.filter((line) => line.msg === "paid seats could not be read");
    expect(logged).toEqual([expect.objectContaining({ level: 50, userId: SAM })]);
    expect(logged[0]).not.toHaveProperty("error");
  });
});

describe("AccountSuspensionService.suspend, against what changes under it", () => {
  describe("given the organizations Sam belongs to cannot be read", () => {
    /** @scenario "A suspension whose organizations cannot be read still switches the account off" */
    it("still holds and retires Sam, then a run that can read them finishes it", async () => {
      const world = samsWorld();
      const service = world.service();
      world.failing.add("standing");

      const first = await suspendOne({ service });

      const sam = world.users.get(SAM);
      expect(sam?.held).toBe(true);
      expect(sam?.deactivatedAt).not.toBeNull();
      expect(world.apiKeys.find((key) => key.id === "key_personal")?.revoked).toBe(true);
      expect(first.suspension.status).toBe("suspending");
      expect(first.suspension.failedSteps).toEqual([
        "api_keys",
        "legacy_keys",
        "virtual_keys",
        "attributed_virtual_keys",
        "runners",
        "triggers",
        "memberships",
      ]);

      world.failing.delete("standing");
      const second = await suspendOne({ service });
      expect(second.suspension.status).toBe("active");
      expect(world.apiKeys.find((key) => key.id === "key_org")?.revoked).toBe(true);
    });
  });

  describe("given disabling Sam's second shared membership fails", () => {
    /** @scenario "A step that fails part way keeps the count of what it changed" */
    it("counts the membership already disabled and names the step", async () => {
      const world = samsWorld()
        .addUser("user_ravi")
        .addOrganization("org_a", { members: [SAM, "user_ravi"] })
        .addOrganization("org_b", { members: [SAM, "user_ravi"] });
      world.before.set("memberships", async () => {
        world.failing.add("memberships");
      });

      const result = await suspendOne({ service: world.service() });

      expect(result.changed.memberships).toBe(1);
      expect(result.suspension.counts.memberships).toBe(1);
      expect(result.suspension.failedSteps).toEqual(["memberships"]);
    });
  });

  describe("given Olivia lifts the suspension just as the run sets Sam's hold", () => {
    /** @scenario "A lift claimed while a run is under way leaves the account lifted" */
    it("stops the run, and Sam ends up active with no hold", async () => {
      const world = samsWorld();
      const service = world.service();
      world.before.set("hold", async () => {
        await service.unsuspend({ userId: SAM, reason: "mistake", operatorUserId: OLIVIA });
      });

      await suspendOne({ service });

      const sam = world.users.get(SAM);
      expect(sam?.held).toBe(false);
      expect(sam?.deactivatedAt).toBeNull();
      expect(world.apiKeys.find((key) => key.id === "key_personal")?.revoked).toBe(false);
    });
  });

  describe("given Olivia lifts the suspension just as the run disables Sam's membership", () => {
    /** @scenario "A membership the run disables as a lift lands is enabled again" */
    it("enables the membership again", async () => {
      const world = withSharedOrganization(samsWorld());
      const service = world.service();
      world.before.set("memberships:org_shared", async () => {
        await service.unsuspend({ userId: SAM, reason: "mistake", operatorUserId: OLIVIA });
      });

      await suspendOne({ service });

      expect(world.membershipOf("org_shared", SAM).disabledAt).toBeNull();
      expect(world.users.get(SAM)?.held).toBe(false);
    });
  });

  describe("given enabling the membership again fails after a lift lands mid-run", () => {
    /** @scenario "A membership the run disables as a lift lands is enabled again" */
    it("keeps the lift open, and the next lift enables the membership", async () => {
      const world = withSharedOrganization(samsWorld());
      const service = world.service();
      world.before.set("memberships:org_shared", async () => {
        await service.unsuspend({ userId: SAM, reason: "mistake", operatorUserId: OLIVIA });
        world.failing.add("memberships");
      });

      await suspendOne({ service });

      expect(world.membershipOf("org_shared", SAM).disabledAt).not.toBeNull();
      expect((await world.repository.findNewest({ userId: SAM }))[0]?.status).toBe("lifting");
      world.failing.delete("memberships");
      const lifted = await service.unsuspend({
        userId: SAM,
        reason: "mistake",
        operatorUserId: OLIVIA,
      });
      expect(lifted.suspension.status).toBe("lifted");
      expect(world.membershipOf("org_shared", SAM).disabledAt).toBeNull();
    });
  });

  describe("given Sam was lifted and suspended again while an older run was still going", () => {
    /** @scenario "A lift claimed while a run is under way leaves the account lifted" */
    it("leaves the newer suspension's hold and retired account alone", async () => {
      const world = withSharedOrganization(samsWorld());
      const service = world.service();
      world.before.set("memberships:org_shared", async () => {
        await service.unsuspend({ userId: SAM, reason: "mistake", operatorUserId: OLIVIA });
        await suspendOne({ service, reason: "again" });
      });

      await suspendOne({ service });

      expect(world.users.get(SAM)?.held).toBe(true);
      expect(world.users.get(SAM)?.deactivatedAt).not.toBeNull();
      expect((await world.repository.findOpen({ userId: SAM }))[0]?.reason).toBe("again");
    });
  });

  describe("given Olivia lifts the suspension just as the run stops Sam's runner", () => {
    /** @scenario "A runner the run stops as a lift lands is started again" */
    it("starts the runner again", async () => {
      const world = samsWorld();
      const service = world.service();
      world.before.set("runners", async () => {
        await service.unsuspend({ userId: SAM, reason: "mistake", operatorUserId: OLIVIA });
      });

      await suspendOne({ service });

      expect(world.runners.get("project_sam")).toBe("running");
    });
  });

  describe("given Olivia's lift of Sam's suspension is overtaken by a newer attempt", () => {
    let world: SuspensionWorld;
    let service: AccountSuspensionService;

    beforeEach(async () => {
      world = samsWorld();
      service = world.service();
      await suspendOne({ service });
    });

    /** @scenario "A lift attempt overtaken by a newer one changes nothing more and never finishes the lift" */
    it("leaves a newer suspension's hold in place once the newer attempt finished", async () => {
      world.before.set("release", async () => {
        await service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });
        await suspendOne({ service, reason: "again" });
      });

      await service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });

      expect(world.users.get(SAM)?.held).toBe(true);
      expect(world.users.get(SAM)?.deactivatedAt).not.toBeNull();
      expect((await world.repository.findOpen({ userId: SAM }))[0]?.reason).toBe("again");
    });

    /** @scenario "A lift attempt overtaken by a newer one changes nothing more and never finishes the lift" */
    it("cannot mark the suspension lifted while the newer attempt left it part way", async () => {
      world.before.set("release", async () => {
        world.failing.add("audit");
        await service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });
        world.failing.delete("audit");
      });

      await service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });

      expect((await world.repository.findNewest({ userId: SAM }))[0]?.status).toBe("lifting");
    });
  });

  describe("given Sam was lifted and suspended again before an older run wrote its hold", () => {
    /** @scenario "A run that writes its hold after a newer suspension started hands the hold to it" */
    it("leaves the hold with the newer suspension, whose lift gives sign-in back", async () => {
      const world = samsWorld();
      const service = world.service();
      world.before.set("hold", async () => {
        await service.unsuspend({ userId: SAM, reason: "mistake", operatorUserId: OLIVIA });
        await suspendOne({ service, reason: "again" });
      });

      await suspendOne({ service });
      expect(world.users.get(SAM)?.held).toBe(true);
      await service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });

      expect(world.users.get(SAM)).toMatchObject({ held: false, deactivatedAt: null });
    });
  });

  describe("given the suspension an older run yields to is lifted while it yields", () => {
    /** @scenario "A run whose newer suspension was lifted while it yielded gives its hold back" */
    it("runs the older lift again, so no hold is left behind", async () => {
      const world = samsWorld();
      const service = world.service();
      const repository = world.repository;
      let second: string | undefined;
      let liftOfSecond: Promise<unknown> | undefined;
      let reachedFinish = (): void => undefined;
      let openFinish = (): void => undefined;
      const atFinish = new Promise<void>((resolve) => (reachedFinish = resolve));
      const finishGate = new Promise<void>((resolve) => (openFinish = resolve));
      const finishLift = repository.finishLift.bind(repository);
      repository.finishLift = async (input) => {
        if (input.id === second) {
          reachedFinish();
          await finishGate;
        }
        return finishLift(input);
      };
      const reopenLift = repository.reopenLift.bind(repository);
      repository.reopenLift = async (input) => {
        const reopened = await reopenLift(input);
        if (!reopened && liftOfSecond) {
          openFinish();
          await liftOfSecond;
        }
        return reopened;
      };
      world.before.set("hold", async () => {
        await service.unsuspend({ userId: SAM, reason: "mistake", operatorUserId: OLIVIA });
        second = (await suspendOne({ service, reason: "again" })).suspension.id;
        liftOfSecond = service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });
        await atFinish;
      });

      await suspendOne({ service });

      expect(world.users.get(SAM)).toMatchObject({ held: false, deactivatedAt: null });
    });
  });

  describe("given an older run deactivates Sam after a newer suspension's lift restored him", () => {
    /** @scenario "A run's late deactivation never outlasts a newer suspension's lift" */
    it("reactivates the account as it yields to that lift", async () => {
      const world = samsWorld();
      const service = world.service();
      const repository = world.repository;
      let second: string | undefined;
      let liftOfSecond: Promise<unknown> | undefined;
      let reachedFinish = (): void => undefined;
      let openFinish = (): void => undefined;
      const atFinish = new Promise<void>((resolve) => (reachedFinish = resolve));
      const finishGate = new Promise<void>((resolve) => (openFinish = resolve));
      const finishLift = repository.finishLift.bind(repository);
      repository.finishLift = async (input) => {
        if (input.id === second) {
          reachedFinish();
          await finishGate;
        }
        return finishLift(input);
      };
      world.before.set("deactivate", async () => {
        await service.unsuspend({ userId: SAM, reason: "mistake", operatorUserId: OLIVIA });
        second = (await suspendOne({ service, reason: "again" })).suspension.id;
        liftOfSecond = service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });
        await atFinish;
      });

      await suspendOne({ service });
      openFinish();
      await liftOfSecond;

      expect(world.users.get(SAM)).toMatchObject({ held: false, deactivatedAt: null });
    });
  });

  describe("given a newer suspension began after an older run's late deactivation", () => {
    const raced = ({ liftFirst }: { liftFirst: boolean }) => {
      const world = samsWorld();
      const service = world.service();
      const repository = world.repository;
      let liftOfSecond: Promise<unknown> | undefined;
      let second: string | undefined;
      let openFinish = (): void => undefined;
      const finishGate = new Promise<void>((resolve) => (openFinish = resolve));
      let reachedFinish = (): void => undefined;
      const atFinish = new Promise<void>((resolve) => (reachedFinish = resolve));
      const finishLift = repository.finishLift.bind(repository);
      repository.finishLift = async (input) => {
        if (liftFirst && input.id === second) {
          reachedFinish();
          await finishGate;
        }
        return finishLift(input);
      };
      const reopenLift = repository.reopenLift.bind(repository);
      repository.reopenLift = async (input) => {
        if (second === undefined) {
          second = (await suspendOne({ service, reason: "again" })).suspension.id;
          if (liftFirst) {
            liftOfSecond = service.unsuspend({
              userId: SAM,
              reason: "appeal",
              operatorUserId: OLIVIA,
            });
            await atFinish;
          }
        }
        return reopenLift(input);
      };
      world.before.set("deactivate", async () => {
        await service.unsuspend({ userId: SAM, reason: "mistake", operatorUserId: OLIVIA });
      });
      return { world, service, openFinish, lifted: () => liftOfSecond };
    };

    /** @scenario "A newer suspension never counts an older run's late deactivation as a retirement" */
    it("reactivates Sam when the newer suspension is lifted after the run yields", async () => {
      const { world, service } = raced({ liftFirst: false });

      await suspendOne({ service });
      await service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });

      expect(world.users.get(SAM)).toMatchObject({ held: false, deactivatedAt: null });
    });

    /** @scenario "A newer suspension never counts an older run's late deactivation as a retirement" */
    it("reactivates Sam when the newer suspension is being lifted as the run yields", async () => {
      const { world, service, openFinish, lifted } = raced({ liftFirst: true });

      await suspendOne({ service });
      openFinish();
      await lifted();

      expect(world.users.get(SAM)).toMatchObject({ held: false, deactivatedAt: null });
    });
  });

  describe("given an older run hands Sam's hold over after a third suspension took it", () => {
    /** @scenario "A late hand-over never takes the hold from a newer suspension" */
    it("leaves the hold with the third suspension, whose lift releases it", async () => {
      const world = samsWorld();
      const service = world.service();
      world.before.set("hold", async () => {
        await service.unsuspend({ userId: SAM, reason: "mistake", operatorUserId: OLIVIA });
        await suspendOne({ service, reason: "again" });
        world.before.set("hold", async () => {
          const [second] = await world.repository.findUnlifted({ userId: SAM });
          const lift = { liftedByUserId: OLIVIA, liftReason: "mistake", at: world.now() };
          await world.repository.claimLift({ ...lift, id: second?.id ?? "", attemptId: "lift_2" });
          await world.repository.finishLift({ id: second?.id ?? "", attemptId: "lift_2" });
          await suspendOne({ service, reason: "a third time" });
        });
      });

      await suspendOne({ service });
      expect(world.users.get(SAM)?.held).toBe(true);
      await service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });

      expect(world.users.get(SAM)?.held).toBe(false);
    });
  });

  describe("given an earlier lifted suspension sorts ahead of the one still lifting", () => {
    /** @scenario "A lift finds the unfinished lift whatever order its suspensions sort in" */
    it("finishes the lifting one", async () => {
      const world = samsWorld();
      const { repository } = world;
      const row = {
        userId: SAM,
        reason: "abuse report",
        actor: AS_OLIVIA,
        wasDeactivated: false,
        counts: ZERO_COUNTS,
        suspendedAt: world.now(),
      };
      const lift = { liftedByUserId: OLIVIA, liftReason: "appeal", at: world.now() };
      await repository.createOpen({ ...row, id: "suspension_z" });
      await repository.claimLift({ ...lift, id: "suspension_z", attemptId: "attempt_z" });
      await repository.finishLift({ id: "suspension_z", attemptId: "attempt_z" });
      await repository.createOpen({ ...row, id: "suspension_a" });
      await repository.claimLift({ ...lift, id: "suspension_a", attemptId: "attempt_a" });

      const result = await world
        .service()
        .unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });

      expect(result.suspension.id).toBe("suspension_a");
      expect(result.suspension.status).toBe("lifted");
    });
  });

  describe("given Olivia's lift of Sam's suspension finished part way", () => {
    /** @scenario "A new suspension waits until an earlier lift has finished" */
    it("refuses a preview and a new suspension until the lift finishes", async () => {
      const world = samsWorld();
      const service = world.service();
      await suspendOne({ service });
      world.failing.add("audit");
      await service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });
      world.failing.delete("audit");

      const { outcomes } = await service.suspend({
        userIds: [SAM],
        reason: "again",
        actor: AS_OLIVIA,
      });
      const { accounts } = await service.preview({ userIds: [SAM], operatorUserId: OLIVIA });

      const refused = { outcome: "refused", code: "account_suspension_lift_unfinished" };
      expect(outcomes).toEqual([expect.objectContaining(refused)]);
      expect(accounts).toEqual([expect.objectContaining(refused)]);
      expect(world.users.get(SAM)).toMatchObject({ held: false, deactivatedAt: null });

      await service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });
      expect((await suspendOne({ service, reason: "again" })).suspension.status).toBe("active");
    });
  });

  describe("given Sam's lift is reopened and finished around Olivia's new suspension", () => {
    /** @scenario "A suspension refused by a lift that finished meanwhile asks for a fresh look" */
    it("refuses it as a changed decision, not as an unfinished lift", async () => {
      const world = samsWorld();
      const service = world.service();
      const earlier = (await suspendOne({ service })).suspension.id;
      await service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });
      const repository = world.repository;
      const createOpen = repository.createOpen.bind(repository);
      repository.createOpen = async (row, guard) => {
        await repository.reopenLift({ id: earlier });
        const created = await createOpen(row, guard);
        await repository.beginLiftAttempt({ id: earlier, attemptId: "attempt_reopened" });
        await repository.finishLift({ id: earlier, attemptId: "attempt_reopened" });
        return created;
      };

      const { outcomes } = await service.suspend({
        userIds: [SAM],
        reason: "again",
        actor: AS_OLIVIA,
      });

      expect(outcomes).toEqual([
        expect.objectContaining({
          outcome: "refused",
          code: "account_suspension_decision_changed",
        }),
      ]);
    });
  });

  describe("given the open suspension is no longer the one Olivia signed the lift for", () => {
    /** @scenario "A lift signed for one suspension never lifts a newer one" */
    it("refuses the lift and leaves the newer suspension open", async () => {
      const world = samsWorld();
      const service = world.service();
      const signedFor = (await suspendOne({ service })).suspension.id;
      await service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });
      const newer = (await suspendOne({ service, reason: "again" })).suspension.id;

      await expect(
        service.unsuspend({
          userId: SAM,
          reason: "appeal",
          operatorUserId: OLIVIA,
          suspensionId: signedFor,
        }),
      ).rejects.toMatchObject({ code: "account_not_suspended" });

      expect((await world.repository.findOpen({ userId: SAM }))[0]?.id).toBe(newer);
      expect(world.users.get(SAM)?.held).toBe(true);
    });
  });
});

describe("AccountSuspensionService.unsuspend, when a membership is not given back", () => {
  let world: SuspensionWorld;
  let service: AccountSuspensionService;

  beforeEach(async () => {
    world = withSharedOrganization(samsWorld());
    service = world.service();
    await suspendOne({ service });
  });

  /** @scenario "A membership a lift could not give back keeps the lift open" */
  it("stays lifting naming the memberships step, and the next lift finishes it", async () => {
    world.failing.add("memberships");

    const first = await service.unsuspend({
      userId: SAM,
      reason: "appeal",
      operatorUserId: OLIVIA,
    });

    expect(first.failedSteps).toEqual(["memberships"]);
    expect(first.suspension.status).toBe("lifting");
    world.failing.delete("memberships");
    const second = await service.unsuspend({
      userId: SAM,
      reason: "appeal",
      operatorUserId: OLIVIA,
    });
    expect(second.suspension.status).toBe("lifted");
    expect(world.membershipOf("org_shared", SAM).disabledAt).toBeNull();
  });

  /** @scenario "A membership the organization is busy with keeps the lift open" */
  it("keeps the lift open when the organization is busy with a seat change", async () => {
    world.busy.add("org_shared");

    const result = await service.unsuspend({
      userId: SAM,
      reason: "appeal",
      operatorUserId: OLIVIA,
    });

    expect(result.failedSteps).toEqual(["memberships"]);
    expect(result.suspension.status).toBe("lifting");
  });

  /** @scenario "A membership the organization refuses to take back is named and the lift finishes" */
  it("names the organization with its refusal and finishes the lift", async () => {
    world.seatless.add("org_shared");

    const result = await service.unsuspend({
      userId: SAM,
      reason: "appeal",
      operatorUserId: OLIVIA,
    });

    expect(result.membershipsNotRestored).toEqual([
      { organizationId: "org_shared", code: "member_seat_limit_reached" },
    ]);
    expect(result.failedSteps).toEqual([]);
    expect(result.suspension.status).toBe("lifted");
    expect(world.users.get(SAM)?.deactivatedAt).toBeNull();
  });
});

describe("AccountSuspensionService.suspend, in a large organization", () => {
  describe("given Sam is listed after more members than one page holds", () => {
    /** @scenario "A large organization does not hide the person's own membership" */
    it("disables his membership and reports the organization as shared", async () => {
      const world = samsWorld().addOrganization("org_big", { members: [] });
      for (let index = 0; index < 500; index += 1) {
        world.memberships.push({
          organizationId: "org_big",
          userId: `user_${String(index).padStart(3, "0")}`,
          disabledAt: index === 0 ? null : world.now(),
        });
      }
      world.memberships.push({ organizationId: "org_big", userId: SAM, disabledAt: null });

      const result = await suspendOne({ service: world.service() });

      expect(world.membershipOf("org_big", SAM).disabledAt).not.toBeNull();
      expect(result.suspension.needsHuman.map((org) => org.organizationId)).toContain("org_big");
    });
  });
});
