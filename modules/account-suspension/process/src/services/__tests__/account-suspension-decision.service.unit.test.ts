/**
 * The Ops door: a passkey over exactly the decision, the person's newest suspension and a
 * server-issued moment (ADR-209, decision 6).
 */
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
const SUSPEND = { action: "suspend", userId: SAM, reason: "abuse report" } as const;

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

function decisionsOf(world: SuspensionWorld) {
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
      { ...SUSPEND, userId: "user_ravi" },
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
      result: { suspension: { status: "active" } },
    });

    await world.service().unsuspend({ userId: SAM, reason: "appeal", operatorUserId: OLIVIA });
    await expect(decisions.decide(signedDecision)).rejects.toMatchObject({
      code: "passkey_assertion_refused",
    });
    expect(world.users.get(SAM)).toMatchObject({ held: false, deactivatedAt: null });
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
});
