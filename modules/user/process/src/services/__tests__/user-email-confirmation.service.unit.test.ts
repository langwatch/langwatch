/**
 * @vitest-environment node
 * Restating the email verified fact for an address the row already holds confirmed, over the
 * memory twins: once per proof; best-effort only when it was confirmed before the proof.
 * @see modules/user/specs/user.feature
 */
import { describe, expect, it } from "vitest";

import { usersOverMemory } from "../../__tests__/support/users-over-memory.test-fakes.ts";

const EMAIL = "ada@example.com";
const VOUCHED_BY = { provider: "acme-sso", providerAccountId: "ada-at-acme" };

/** An account whose row identity's projection (or Better Auth) flipped, no fact recorded. */
async function confirmedFirstAccount() {
  const memory = usersOverMemory();
  const { id } = await memory.users.create({ name: "Ada", email: EMAIL });
  memory.signInMethods.confirmAddressAsIdentity({ userId: id });
  const facts = () => memory.signInMethods.emailVerifiedFactKeys({ userId: id });

  return { ...memory, id, facts };
}

describe("given an account whose address was confirmed before user was asked", () => {
  describe("when a proof confirms it again", () => {
    /** @scenario "Confirming an address by a proof records user's email verified fact" */
    it("answers already_confirmed and records exactly one email verified fact, however often", async () => {
      const { users, id, facts } = await confirmedFirstAccount();

      const outcomes = [
        await users.markEmailConfirmed({ userId: id, email: EMAIL }),
        await users.markEmailConfirmed({ userId: id, email: EMAIL }),
      ];

      expect({ outcomes, facts: await facts() }).toEqual({
        outcomes: ["already_confirmed", "already_confirmed"],
        facts: [`${id}:email_verified`],
      });
    });
  });

  describe("when a password reset or a single sign-on asks to adopt it", () => {
    /** @scenario "Confirming an address by a proof records user's email verified fact" */
    it("answers already_confirmed and records exactly one email verified fact", async () => {
      const { users, id, facts } = await confirmedFirstAccount();

      const reset = await users.adoptByPasswordReset({ userId: id, email: EMAIL });
      const federated = await users.adoptByFederatedSignIn({
        userId: id,
        email: EMAIL,
        vouchedBy: VOUCHED_BY,
        vouchingLinkWritten: false,
      });

      expect({ outcomes: [reset.outcome, federated.outcome], facts: await facts() }).toEqual({
        outcomes: ["already_confirmed", "already_confirmed"],
        facts: [`${id}:email_verified`],
      });
    });
  });

  describe("when the proof's restate cannot be appended", () => {
    /** @scenario "A restate whose email verified fact cannot be appended still answers already confirmed" */
    it("answers already_confirmed to every adoption, the address still confirmed and no fact recorded", async () => {
      const { users, id, facts, refuseFactAppends } = await confirmedFirstAccount();
      refuseFactAppends();

      const outcomes = [
        (await users.adoptByPasswordReset({ userId: id, email: EMAIL })).outcome,
        (
          await users.adoptByFederatedSignIn({
            userId: id,
            email: EMAIL,
            vouchedBy: VOUCHED_BY,
            vouchingLinkWritten: false,
          })
        ).outcome,
      ];

      expect({
        outcomes,
        confirmed: (await users.findById({ id }))?.emailVerified,
        facts: await facts(),
      }).toEqual({
        outcomes: ["already_confirmed", "already_confirmed"],
        confirmed: true,
        facts: [],
      });
    });
  });
});

describe("given an unconfirmed account a password reset adopted", () => {
  describe("when identity's projection confirms the row before user does and the fact cannot be appended", () => {
    /** @scenario "A new confirmation identity wrote first fails the proof when its email verified fact cannot be appended" */
    it("rejects, so the proof fails and its retry records the fact", async () => {
      const { users, signInMethods, refuseFactAppends } = usersOverMemory();
      const { id } = await users.create({ name: "Ada", email: EMAIL });
      const adoption = await users.adoptByPasswordReset({ userId: id, email: EMAIL });
      signInMethods.confirmAddressAsIdentity({ userId: id });
      refuseFactAppends();

      await expect(users.markEmailConfirmed({ userId: id, email: EMAIL })).rejects.toThrow(
        "the outbox refused the append",
      );
      expect({
        adopted: adoption.outcome,
        facts: await signInMethods.emailVerifiedFactKeys({ userId: id }),
      }).toEqual({ adopted: "adopted", facts: [] });
    });
  });
});
