/**
 * @vitest-environment node
 * Confirm in place (ADR-220 decision 7) for a person whose address carries no confirmation record
 * or whose history identity has not taken on yet: the request takes them on first, unless held.
 */
import { describe, expect, it } from "vitest";

import { google, harness, passwordAccount } from "./own-address-confirmation.fixture.ts";

describe("confirming one's own address in place", () => {
  describe("given a signed-in unconfirmed person whose address carries no confirmation record", () => {
    describe("when they ask for a link and open it", () => {
      /** @scenario "A signed-in unconfirmed person whose address carries no confirmation record is mailed a link all the same" */
      it("attaches the address unverified, mails it, and the link confirms it keeping the social sign-in", async () => {
        const { ask, open, mail, identifiersOf } = harness({ held: [google] });

        const { identifierId } = await ask();
        await open({ link: mail.sent[0]! });

        const after = identifiersOf();
        expect({
          mailedTo: mail.sent.map(({ email }) => email),
          own: { provider: after?.[identifierId]?.provider, state: after?.[identifierId]?.state },
          google: after?.idf_google,
        }).toEqual({
          mailedTo: ["sam@acme.com"],
          own: { provider: "email", state: "VERIFIED" },
          google,
        });
      });
    });

    describe("when the account's address is already confirmed on the account row", () => {
      it("attaches nothing and says it is not awaiting confirmation", async () => {
        const { ask, mail, ledger } = harness({
          held: [google],
          accountAddress: { email: "sam@acme.com", confirmed: true },
        });

        await expect(ask()).rejects.toMatchObject({ code: "identity_identifier_not_verifiable" });
        expect({ mailed: mail.sent.length, appended: ledger.appended }).toEqual({
          mailed: 0,
          appended: [],
        });
      });
    });

    describe("when the address asked for is not the account's own", () => {
      it("attaches nothing and says the address was not found", async () => {
        const { ask, mail, ledger } = harness({ held: [google] });

        await expect(ask({ email: "someone@else.test" })).rejects.toMatchObject({
          code: "identity_identifier_not_found",
        });
        expect({ mailed: mail.sent.length, appended: ledger.appended }).toEqual({
          mailed: 0,
          appended: [],
        });
      });
    });
  });

  describe("given a person signed in with a password whose history identity has not taken on", () => {
    describe("when they ask for a link and open it", () => {
      /** @scenario "A signed-in unconfirmed person whose history identity has not taken on yet is mailed a link that works" */
      it("takes them on first, mails their own address, and the link confirms it keeping the password", async () => {
        const { ask, open, mail, identifiersOf, takenOn } = harness({ held: [], latched: false });

        const { identifierId } = await ask();
        await open({ link: mail.sent[0]! });

        const after = Object.values(identifiersOf() ?? {});
        const own = after.find((head) => head.identifierId === identifierId);
        expect({
          takenOn: await takenOn(),
          mailedTo: mail.sent.map(({ email }) => email),
          own: { provider: own?.provider, state: own?.state },
          password: after.find((head) => head.accountId === passwordAccount.id)?.detachedAtMs,
        }).toEqual({
          takenOn: true,
          mailedTo: ["sam@acme.com"],
          own: { provider: "email", state: "VERIFIED" },
          password: null,
        });
      });
    });

    describe("when another api process read them as not taken on a moment before they open the link there", () => {
      /** @scenario "The link works on another api process that read the person as not taken on a moment before" */
      it("confirms the address on that process too", async () => {
        const { ask, openElsewhere, readElsewhere, mail, identifiersOf } = harness({
          held: [],
          latched: false,
        });

        const readBefore = await readElsewhere();
        const { identifierId } = await ask();
        await openElsewhere({ link: mail.sent[0]! });

        expect({ readBefore, own: identifiersOf()?.[identifierId]?.state }).toEqual({
          readBefore: false,
          own: "VERIFIED",
        });
      });
    });

    describe("when an operator has held them back from identity's sign-in", () => {
      /** @scenario "Asking for a link does not take on a person an operator has held back from identity" */
      it("mails nothing, leaves them off identity and says the address was not found", async () => {
        const { ask, mail, takenOn } = harness({ held: [], latched: false, pinned: true });

        await expect(ask()).rejects.toMatchObject({ code: "identity_identifier_not_found" });
        expect({ mailed: mail.sent.length, takenOn: await takenOn() }).toEqual({
          mailed: 0,
          takenOn: false,
        });
      });
    });

    describe("when the account was never signed into", () => {
      it("keeps the backfill's hold: writes nothing, mails nothing and says not found", async () => {
        const { ask, mail, ledger, takenOn } = harness({
          held: [],
          latched: false,
          lastLoginAtMs: null,
        });

        await expect(ask()).rejects.toMatchObject({ code: "identity_identifier_not_found" });
        expect({
          mailed: mail.sent.length,
          appended: ledger.appended,
          takenOn: await takenOn(),
        }).toEqual({ mailed: 0, appended: [], takenOn: false });
      });
    });
  });
});
