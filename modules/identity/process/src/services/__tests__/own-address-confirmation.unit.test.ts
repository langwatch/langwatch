/**
 * @vitest-environment node
 * Confirm in place (ADR-220 decision 7) over the real identifier service, PKCE ceremony, guards
 * and fold; heads, ceremony records and mail are in memory. `User.emailVerified` follows a
 * VERIFIED own address through the projection (prisma.identity-projection.repository.ts).
 */
import { IDENTIFIER_VERIFIED_EVENT_TYPE } from "@langwatch/identity-contract";
import { describe, expect, it } from "vitest";

import { fact, USER } from "../../__tests__/support/in-memory-heads.ts";
import {
  google,
  harness,
  MINUTE_MS,
  OTHER_USER,
  ownAddress,
  passkey,
  password,
} from "./own-address-confirmation.fixture.ts";

describe("confirming one's own address in place", () => {
  describe("given a person signed in to an account whose address is unconfirmed", () => {
    describe("when they ask for a confirmation link", () => {
      /** @scenario "A signed-in unconfirmed person can ask for a confirmation link" */
      it("mails a link that lasts fifteen minutes to their own address", async () => {
        const { ask, mail, records, now } = harness({ held: [ownAddress, password] });

        await ask();

        const record = await records.getByIdentifierId({ identifierId: "idf_own" });
        expect({
          sent: mail.sent.map(({ email, identifierId }) => ({ email, identifierId })),
          lifetimeMinutes: (record.expiresAtMs - now()) / MINUTE_MS,
        }).toEqual({
          sent: [{ email: "sam@acme.com", identifierId: "idf_own" }],
          lifetimeMinutes: 15,
        });
      });
    });
  });

  describe("given a signed-in unconfirmed account with a password, a social sign-in and a passkey", () => {
    describe("when they open the link mailed while they were signed in", () => {
      /** @scenario "Opening the link confirms the address in place and keeps every sign-in method" */
      it("confirms the address, keeps every way in and appends nothing but the verification", async () => {
        const { ask, open, mail, ledger, identifiersOf } = harness({
          held: [ownAddress, password, google, passkey],
        });
        await ask();
        const before = identifiersOf();

        await open({ link: mail.sent[0]! });

        const after = identifiersOf();
        expect({
          own: after?.idf_own?.state,
          ways: [after?.idf_password, after?.idf_google, after?.idf_passkey],
          appended: ledger.appended,
        }).toEqual({
          own: "VERIFIED",
          ways: [before?.idf_password, before?.idf_google, before?.idf_passkey],
          appended: [IDENTIFIER_VERIFIED_EVENT_TYPE],
        });
      });
    });

    describe("when they open the same link twice", () => {
      /** @scenario "Opening the same confirmation link twice leaves the same confirmed account" */
      it("leaves the account exactly as the first opening did", async () => {
        const { ask, open, mail, ledger, identifiersOf } = harness({
          held: [ownAddress, password, passkey],
        });
        await ask();
        await open({ link: mail.sent[0]! });
        const afterFirst = identifiersOf();

        const second = await open({ link: mail.sent[0]! }).then(
          () => "accepted",
          (error: { code?: string }) => error.code,
        );

        expect({ second, identifiers: identifiersOf(), appended: ledger.appended }).toEqual({
          second: "identity_verification_invalid",
          identifiers: afterFirst,
          appended: [IDENTIFIER_VERIFIED_EVENT_TYPE],
        });
      });
    });
  });

  describe("given a confirmation link mailed more than fifteen minutes ago", () => {
    describe("when the person opens it", () => {
      /** @scenario "An expired confirmation link is refused and confirms nothing" */
      it("refuses it as expired and leaves the address unconfirmed", async () => {
        const { ask, open, mail, identifiersOf, advance } = harness({ held: [ownAddress] });
        await ask();
        advance(15 * MINUTE_MS + 1);

        await expect(open({ link: mail.sent[0]! })).rejects.toMatchObject({
          code: "identity_verification_expired",
        });
        expect(identifiersOf()?.idf_own?.state).toBe("ATTACHED");
      });

      it("still confirms it a minute before the fifteen are up", async () => {
        const { ask, open, mail, identifiersOf, advance } = harness({ held: [ownAddress] });
        await ask();
        advance(14 * MINUTE_MS);

        await open({ link: mail.sent[0]! });

        expect(identifiersOf()?.idf_own?.state).toBe("VERIFIED");
      });
    });
  });

  describe("given a live confirmation link mailed to a different person's address", () => {
    describe("when the signed-in person opens that link", () => {
      /** @scenario "A confirmation link minted for another person's address is refused and confirms nothing" */
      it("refuses it, even with that person's verifier, and changes neither account", async () => {
        const { ask, open, mail, identifiersOf } = harness({
          held: [ownAddress],
          others: [
            fact({
              identifierId: "idf_bea",
              userId: OTHER_USER,
              value: "bea@acme.com",
              state: "ATTACHED",
              verifiedAtMs: null,
              identifierHash: "hmac:bea",
            }),
          ],
        });
        await ask({ userId: OTHER_USER, email: "bea@acme.com" });

        await expect(open({ link: mail.sent[0]!, by: USER })).rejects.toMatchObject({
          code: "identity_verification_invalid",
        });
        expect([
          identifiersOf()?.idf_own?.state,
          identifiersOf(OTHER_USER)?.idf_bea?.state,
        ]).toEqual(["ATTACHED", "ATTACHED"]);
      });
    });
  });
});
