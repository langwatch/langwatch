/**
 * The Ops door: a passkey over exactly the decision, the person's newest suspension and a
 * server-issued moment (ADR-209, decision 6).
 */
import type { AccountSuspensionDecision } from "@langwatch/account-suspension-contract";
import {
  type AuthApi,
  PasskeyAssertionRefusedError,
  type PasskeyAssertionResponse,
} from "@langwatch/auth-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { AccountSuspensionDecisionService } from "../account-suspension-decision.service.ts";
import { SuspensionWorld } from "./support/suspension-world.ts";

const OLIVIA = "user_olivia";
const SAM = "user_sam";
const SUSPEND: AccountSuspensionDecision = {
  action: "suspend",
  userIds: [SAM],
  reason: "abuse report",
};

/** A passkey that "signs" by echoing the challenge it was shown; verify compares the two. */
function signed(challenge: string): PasskeyAssertionResponse {
  return {
    id: "credential",
    rawId: "credential",
    type: "public-key",
    response: { clientDataJSON: "e30", authenticatorData: "AA", signature: challenge },
    clientExtensionResults: {},
  };
}

function decisionsOf(
  world: SuspensionWorld,
  { whileVerifying }: { whileVerifying?: () => Promise<void> } = {},
) {
  return AccountSuspensionDecisionService.create({
    suspensions: world.repository,
    operation: world.service(),
    auth: createApiFixture<AuthApi>({
      hasPasskey: async () => true,
      passkeyAssertionOptions: async ({ challenge }) => ({
        challenge,
        rpId: "localhost",
        timeout: 60_000,
        userVerification: "required",
        allowCredentials: [],
      }),
      verifyPasskeyAssertion: async ({ challenge, response }) => {
        if (response.response.signature !== challenge) {
          throw new PasskeyAssertionRefusedError({ reason: "bad_signature" });
        }
        await whileVerifying?.();
        return { credentialId: response.id };
      },
    }),
    users: createApiFixture<UserApi>({}),
    now: () => world.now(),
  });
}

function samsWorld(): SuspensionWorld {
  return new SuspensionWorld()
    .addUser(OLIVIA, { operator: true })
    .addUser(SAM)
    .addOrganization("org_sam", { members: [SAM] });
}

describe("AccountSuspensionDecisionService", () => {
  /** @scenario "The Ops suspension needs a passkey over exactly what it does" */
  it("refuses a signature over another person or reason and changes nothing", async () => {
    const world = samsWorld();
    const decisions = decisionsOf(world);
    const ceremony = await decisions.options({ operatorUserId: OLIVIA, decision: SUSPEND });

    for (const decision of [
      { ...SUSPEND, userIds: ["user_ravi"] },
      { ...SUSPEND, userIds: [SAM, "user_ravi"] },
      { ...SUSPEND, reason: "something else" },
    ]) {
      await expect(
        decisions.decide({
          operatorUserId: OLIVIA,
          decision,
          issuedAtMs: ceremony.issuedAtMs,
          assertion: signed(ceremony.options.challenge),
        }),
      ).rejects.toMatchObject({ code: "passkey_assertion_refused" });
    }
    expect(world.users.get(SAM)).toMatchObject({ held: false, deactivatedAt: null });
  });

  /** @scenario "An agent approval reads each person's suspension as a passkey signs it" */
  it("reads none, open, a lift under way, then lifted", async () => {
    const world = samsWorld();
    const decisions = decisionsOf(world);
    const basisOfSam = async () => (await decisions.findSuspensionBases({ userIds: [SAM] }))[0];

    expect(await basisOfSam()).toEqual({ userId: SAM, basis: "none", liftUnfinished: false });
    await world.service().suspend({
      userIds: [SAM],
      reason: "abuse report",
      actor: { kind: "operator", operatorUserId: OLIVIA },
    });
    const [open] = await world.repository.findNewest({ userId: SAM });
    const id = open?.id ?? "";
    expect(await basisOfSam()).toEqual({ userId: SAM, basis: `${id}:open`, liftUnfinished: false });
    await world.repository.claimLift({
      id,
      liftedByUserId: OLIVIA,
      liftReason: "appeal",
      at: world.now(),
      attemptId: "lift_1",
    });
    expect(await basisOfSam()).toEqual({
      userId: SAM,
      basis: `${id}:lifted`,
      liftUnfinished: true,
    });
    const reads = world.repository.findUnlifted.bind(world.repository);
    world.repository.findUnlifted = async () => [];
    expect(await basisOfSam()).toEqual({
      userId: SAM,
      basis: `${id}:lifted`,
      liftUnfinished: true,
    });
    world.repository.findUnlifted = reads;
    await world.repository.finishLift({ id, attemptId: "lift_1" });
    expect(await basisOfSam()).toEqual({
      userId: SAM,
      basis: `${id}:lifted`,
      liftUnfinished: false,
    });
  });

  /** @scenario "The Ops passkey signature applies once" */
  it("runs a signed suspension once; the same signature after a lift is refused", async () => {
    const world = samsWorld();
    const decisions = decisionsOf(world);
    const ceremony = await decisions.options({ operatorUserId: OLIVIA, decision: SUSPEND });
    const signedDecision = {
      operatorUserId: OLIVIA,
      decision: SUSPEND,
      issuedAtMs: ceremony.issuedAtMs,
      assertion: signed(ceremony.options.challenge),
    };

    const decided = await decisions.decide(signedDecision);
    expect(decided).toMatchObject({
      action: "suspend",
      outcomes: [
        { userId: SAM, outcome: "suspended", result: { suspension: { status: "active" } } },
      ],
    });

    await world.service().unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });
    await expect(decisions.decide(signedDecision)).rejects.toMatchObject({
      code: "passkey_assertion_refused",
    });
    expect(world.users.get(SAM)).toMatchObject({ held: false, deactivatedAt: null });
  });

  /** @scenario "The Ops passkey signature applies once" */
  it("refuses a signature over a rerun once the suspension it reran was lifted", async () => {
    const world = samsWorld();
    const decisions = decisionsOf(world);
    await world.service().suspend({
      userIds: [SAM],
      reason: "abuse report",
      actor: { kind: "operator", operatorUserId: OLIVIA },
    });
    const ceremony = await decisions.options({ operatorUserId: OLIVIA, decision: SUSPEND });
    const rerun = {
      operatorUserId: OLIVIA,
      decision: SUSPEND,
      issuedAtMs: ceremony.issuedAtMs,
      assertion: signed(ceremony.options.challenge),
    };
    await decisions.decide(rerun);

    await world.service().unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });

    await expect(decisions.decide(rerun)).rejects.toMatchObject({
      code: "passkey_assertion_refused",
    });
    expect(await world.repository.findOpen({ userId: SAM })).toEqual([]);
  });

  /** @scenario "An Ops signature over an unfinished lift never suspends anew" */
  it("refuses a suspension signed while a lift was under way, once the lift finishes", async () => {
    const world = samsWorld();
    const decisions = decisionsOf(world);
    await world.service().suspend({
      userIds: [SAM],
      reason: "abuse report",
      actor: { kind: "operator", operatorUserId: OLIVIA },
    });
    const [open] = await world.repository.findNewest({ userId: SAM });
    const id = open?.id ?? "";
    await world.repository.claimLift({
      id,
      liftedByUserId: OLIVIA,
      liftReason: "appeal",
      at: world.now(),
      attemptId: "lift_1",
    });
    const ceremony = await decisions.options({ operatorUserId: OLIVIA, decision: SUSPEND });
    await world.repository.finishLift({ id, attemptId: "lift_1" });

    await expect(
      decisions.decide({
        operatorUserId: OLIVIA,
        decision: SUSPEND,
        issuedAtMs: ceremony.issuedAtMs,
        assertion: signed(ceremony.options.challenge),
      }),
    ).rejects.toMatchObject({ code: "passkey_assertion_refused" });
    expect(await world.repository.findOpen({ userId: SAM })).toEqual([]);
  });

  /** @scenario "An Ops signature over an unfinished lift never suspends anew" */
  it("refuses that person when the lift finishes while the signature is checked", async () => {
    const world = samsWorld();
    await world.service().suspend({
      userIds: [SAM],
      reason: "abuse report",
      actor: { kind: "operator", operatorUserId: OLIVIA },
    });
    const [open] = await world.repository.findNewest({ userId: SAM });
    const id = open?.id ?? "";
    await world.repository.claimLift({
      id,
      liftedByUserId: OLIVIA,
      liftReason: "appeal",
      at: world.now(),
      attemptId: "lift_1",
    });
    const decisions = decisionsOf(world, {
      whileVerifying: () => world.repository.finishLift({ id, attemptId: "lift_1" }),
    });
    const ceremony = await decisions.options({ operatorUserId: OLIVIA, decision: SUSPEND });

    const decided = await decisions.decide({
      operatorUserId: OLIVIA,
      decision: SUSPEND,
      issuedAtMs: ceremony.issuedAtMs,
      assertion: signed(ceremony.options.challenge),
    });

    expect(decided).toMatchObject({
      outcomes: [{ userId: SAM, outcome: "refused", code: "account_suspension_lift_unfinished" }],
    });
    expect(await world.repository.findOpen({ userId: SAM })).toEqual([]);
  });

  /** @scenario "One decision suspends several people, each on their own row" */
  it("runs one signed decision over several people, one outcome each", async () => {
    const world = samsWorld().addUser("user_tom").addUser("user_priya", { operator: true });
    const decisions = decisionsOf(world);
    const decision: AccountSuspensionDecision = {
      action: "suspend",
      userIds: [SAM, "user_tom", "user_priya"],
      reason: "abuse report",
    };
    const ceremony = await decisions.options({ operatorUserId: OLIVIA, decision });

    const decided = await decisions.decide({
      operatorUserId: OLIVIA,
      decision,
      issuedAtMs: ceremony.issuedAtMs,
      assertion: signed(ceremony.options.challenge),
    });

    expect(decided.action).toBe("suspend");
    expect(
      decided.outcomes.map((outcome) => [
        outcome.userId,
        outcome.outcome === "refused" ? outcome.code : outcome.outcome,
      ]),
    ).toEqual([
      [SAM, "suspended"],
      ["user_tom", "suspended"],
      ["user_priya", "account_suspension_operator_refused"],
    ]);
  });

  /** @scenario "The Ops passkey signature applies once" */
  it("refuses a signature older than five minutes", async () => {
    const world = samsWorld();
    const decisions = decisionsOf(world);
    const ceremony = await decisions.options({ operatorUserId: OLIVIA, decision: SUSPEND });
    world.tick(5 * 60 * 1000 + 1);

    await expect(
      decisions.decide({
        operatorUserId: OLIVIA,
        decision: SUSPEND,
        issuedAtMs: ceremony.issuedAtMs,
        assertion: signed(ceremony.options.challenge),
      }),
    ).rejects.toMatchObject({ code: "account_suspension_decision_expired" });
  });

  /** @scenario "The Ops passkey signature applies once" */
  it("binds the signed-in operator: another operator's signature over the same decision fails", async () => {
    const world = samsWorld().addUser("user_priya", { operator: true });
    const decisions = decisionsOf(world);
    const ceremony = await decisions.options({ operatorUserId: OLIVIA, decision: SUSPEND });

    await expect(
      decisions.decide({
        operatorUserId: "user_priya",
        decision: SUSPEND,
        issuedAtMs: ceremony.issuedAtMs,
        assertion: signed(ceremony.options.challenge),
      }),
    ).rejects.toMatchObject({ code: "passkey_assertion_refused" });
  });

  /** @scenario "A lift signed for one suspension never lifts a newer one" */
  it("refuses a signed lift when its suspension was lifted and another opened meanwhile", async () => {
    const world = samsWorld();
    const service = world.service();
    const actor = { kind: "operator", operatorUserId: OLIVIA } as const;
    await service.suspend({ userIds: [SAM], reason: "abuse report", actor });
    const lift: AccountSuspensionDecision = {
      action: "unsuspend",
      userIds: [SAM],
      reason: "appeal",
    };
    const decisions = decisionsOf(world, {
      whileVerifying: async () => {
        await service.unsuspend({ userId: SAM, reason: "other", operatorUserId: OLIVIA });
        await service.suspend({ userIds: [SAM], reason: "again", actor });
      },
    });
    const ceremony = await decisions.options({ operatorUserId: OLIVIA, decision: lift });

    const decided = await decisions.decide({
      operatorUserId: OLIVIA,
      decision: lift,
      issuedAtMs: ceremony.issuedAtMs,
      assertion: signed(ceremony.options.challenge),
    });

    expect(decided).toMatchObject({
      action: "unsuspend",
      outcomes: [{ userId: SAM, outcome: "refused", code: "account_not_suspended" }],
    });
    expect((await world.repository.findOpen({ userId: SAM }))[0]?.reason).toBe("again");
    expect(world.users.get(SAM)?.held).toBe(true);
  });

  /** @scenario "A signed suspension runs only over the suspension it was signed for" */
  it("refuses a signed rerun when its suspension was lifted before the decision ran", async () => {
    const world = samsWorld();
    const service = world.service();
    const actor = { kind: "operator", operatorUserId: OLIVIA } as const;
    await service.suspend({ userIds: [SAM], reason: "abuse report", actor });
    const decisions = decisionsOf(world, {
      whileVerifying: async () => {
        await service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });
      },
    });
    const ceremony = await decisions.options({ operatorUserId: OLIVIA, decision: SUSPEND });

    const decided = await decisions.decide({
      operatorUserId: OLIVIA,
      decision: SUSPEND,
      issuedAtMs: ceremony.issuedAtMs,
      assertion: signed(ceremony.options.challenge),
    });

    expect(decided).toMatchObject({
      action: "suspend",
      outcomes: [{ userId: SAM, outcome: "refused", code: "account_suspension_decision_changed" }],
    });
    expect(await world.repository.findOpen({ userId: SAM })).toEqual([]);
    expect(world.users.get(SAM)?.held).toBe(false);
  });

  /** @scenario "A signed first suspension is refused when another came and went meanwhile" */
  it("refuses a signed first suspension when another was written and lifted meanwhile", async () => {
    const world = samsWorld();
    const service = world.service();
    const actor = { kind: "operator", operatorUserId: OLIVIA } as const;
    const decisions = decisionsOf(world, {
      whileVerifying: async () => {
        await service.suspend({ userIds: [SAM], reason: "other", actor });
        await service.unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });
      },
    });
    const ceremony = await decisions.options({ operatorUserId: OLIVIA, decision: SUSPEND });

    const decided = await decisions.decide({
      operatorUserId: OLIVIA,
      decision: SUSPEND,
      issuedAtMs: ceremony.issuedAtMs,
      assertion: signed(ceremony.options.challenge),
    });

    expect(decided).toMatchObject({
      action: "suspend",
      outcomes: [{ userId: SAM, outcome: "refused", code: "account_suspension_decision_changed" }],
    });
    expect(await world.repository.findOpen({ userId: SAM })).toEqual([]);
  });
});
