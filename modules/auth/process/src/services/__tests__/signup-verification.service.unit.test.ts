import type { RoutingDecision } from "@langwatch/identity-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { fromDate, Temporal, toDate, type Instant } from "@langwatch/time";
import type {
  AdoptUnconfirmedAccountOutcome,
  UserApi,
  UserProfile,
} from "@langwatch/user-contract";
import { beforeEach, describe, expect, it } from "vitest";

import {
  MemorySignUpChallengeChannel,
  TURNSTILE_TEST_SECRETS,
} from "../../channels/memory/memory.sign-up-challenge.channel.ts";
import { MemorySignUpVerificationMailChannel } from "../../channels/memory/memory.sign-up-verification-mail.channel.ts";
import type { SignUpChallengeChannel } from "../../channels/sign-up-challenge.channel.ts";
import { SignUpVerificationMailChannel } from "../../channels/sign-up-verification-mail.channel.ts";
import { MemoryAuthDatabase } from "../../repositories/memory/memory.auth.database.ts";
import { MemorySignUpVerificationTokenRepository } from "../../repositories/memory/memory.signup-verification-token.repository.ts";
import {
  CONFIRMED_ADDRESS_TTL_MS,
  SIGN_UP_VERIFICATION_TTL_MS,
  SPENT_LINK_GRACE_MS,
  SignUpVerificationService,
} from "../signup-verification.service.ts";

/** Sign-up's address confirmation (D13, ADR-117 §6), over the memory token rows and mail twin. */
const NOW = Temporal.Instant.from("2026-08-24T12:00:00.000Z");

const SIGN_UP_DECISION: RoutingDecision = {
  outcome: "route_to_signup",
  methodSet: [],
  reasonCode: "identifier_unknown",
};

const DOMAIN_DECISION: RoutingDecision = {
  outcome: "redirect_to_connection",
  connectionId: "conn_acme",
  methodSet: [{ id: "conn_acme", kind: "federated", connectionId: "conn_acme" }],
  reasonCode: "domain_routed",
};

const ACCOUNT_EXISTS_LINKS = {
  signInUrl: "https://app.test/auth/signin",
  resetPasswordUrl: "https://app.test/auth/forgot-password",
};

function account({ emailVerified }: { emailVerified: boolean }): UserProfile {
  return {
    id: "user_sam",
    name: "Sam",
    email: "sam@acme.com",
    emailVerified,
    image: null,
    pendingSsoSetup: false,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    lastLoginAt: null,
    deactivatedAt: null,
  };
}

function makeService({
  holder = null,
  decision = SIGN_UP_DECISION,
  budgetAllowed = true,
  emailUnconfigured = false,
  signUpRefused = false,
  adoption = "adopted",
  mailer,
  challenge = null,
}: {
  holder?: UserProfile | null;
  /** What user's adoption answers for the account the address holds. */
  adoption?: AdoptUnconfirmedAccountOutcome;
  decision?: RoutingDecision;
  budgetAllowed?: boolean;
  emailUnconfigured?: boolean;
  /** `true` refuses as invite-only; a reason refuses with that reason. */
  signUpRefused?: boolean | "disposable_email" | "inbox_taken";
  mailer?: SignUpVerificationMailChannel;
  /** The Turnstile check; null is a deployment with no keys set. */
  challenge?: SignUpChallengeChannel | null;
} = {}) {
  const memory = MemoryAuthDatabase.create();
  const mail = MemorySignUpVerificationMailChannel.create();
  const budgets: string[] = [];
  const lookups: string[] = [];
  const adoptions: string[] = [];
  const revoked: string[] = [];
  const policyAsked: string[] = [];
  let clock = NOW;
  let minted = 0;
  let current = holder;
  let unconfigured = emailUnconfigured;

  const service = SignUpVerificationService.create({
    tokens: MemorySignUpVerificationTokenRepository.create({ memory }),
    mailer: mailer ?? mail,
    users: createApiFixture<UserApi>({
      findByEmail: async ({ email }) => {
        lookups.push(email);
        return current;
      },
      adoptUnconfirmedAccount: async ({ email }) => {
        adoptions.push(email);
        return adoption;
      },
    }),
    route: async () => decision,
    revokeAllBrowserSessions: async ({ userId }) => {
      revoked.push(userId);
    },
    checkSignUp: async ({ email }) => {
      policyAsked.push(email);
      if (signUpRefused === "inbox_taken") {
        return {
          allowed: false,
          reason: signUpRefused,
          holderEmail: "sam@mailbox.example",
          holderUserId: "user_holder",
        };
      }
      if (signUpRefused === "disposable_email") {
        return { allowed: false, reason: signUpRefused };
      }
      return signUpRefused
        ? { allowed: false, reason: "invite_only" }
        : { allowed: true, via: "open" };
    },
    isWithinBudget: async ({ key }) => {
      budgets.push(key);
      return budgetAllowed ? { allowed: true } : { allowed: false, retryAfterSeconds: 60 };
    },
    buildVerificationUrl: ({ token, callbackUrl }) =>
      `https://app.test/auth/signup?verify=${token}${
        callbackUrl ? `&callbackUrl=${encodeURIComponent(callbackUrl)}` : ""
      }`,
    accountExistsLinks: () => ACCOUNT_EXISTS_LINKS,
    isEmailUnconfigured: async () => unconfigured,
    challenge,
    now: () => clock,
    mintToken: () => `token-${++minted}`,
  });

  return {
    service,
    memory,
    mail,
    budgets,
    lookups,
    adoptions,
    revoked,
    policyAsked,
    advance: (milliseconds: number) => {
      clock = clock.add({ milliseconds });
    },
    hold: (profile: UserProfile) => {
      current = profile;
    },
    configureEmail: () => {
      unconfigured = false;
    },
  };
}

/** A token row's stored expiry, read back as the Instant the service wrote. */
function storedExpiry({
  memory,
  token,
}: {
  memory: MemoryAuthDatabase;
  token: string;
}): Instant | undefined {
  const row = memory.db.VerificationToken.find((candidate) => candidate.token === token);
  return row && fromDate(row.expires);
}

describe("given a sign-up address to confirm", () => {
  describe("when the address is submitted", () => {
    it("emails a normalized link that expires in an hour", async () => {
      const harness = makeService();

      await harness.service.requestVerification({ email: " Sam@Acme.com " });

      expect(harness.mail.sent).toEqual([
        { email: "sam@acme.com", verificationUrl: "https://app.test/auth/signup?verify=token-1" },
      ]);
      expect(storedExpiry({ memory: harness.memory, token: "token-1" })).toEqual(
        NOW.add({ milliseconds: SIGN_UP_VERIFICATION_TTL_MS }),
      );
    });
  });

  describe("when the screening would refuse the address", () => {
    /** @scenario "The email door's address step sends the link to an address the screening would refuse" */
    it("sends the link like any other, as the address step never asks the screening", async () => {
      const harness = makeService();

      await harness.service.requestVerification({ email: "xkqzvbtw@gmail.com" });

      expect(harness.mail.sent).toEqual([
        {
          email: "xkqzvbtw@gmail.com",
          verificationUrl: "https://app.test/auth/signup?verify=token-1",
        },
      ]);
    });
  });

  describe("when the screen was started with a continuation", () => {
    /** @scenario The emailed confirmation link brings the terminal's continuation along */
    it("carries it on the link, so a fresh tab lands where the first one was going", async () => {
      const harness = makeService();

      await harness.service.requestVerification({
        email: "sam@acme.com",
        callbackUrl: "/cli/auth?user_code=ABCD-EFGH",
      });

      expect(harness.mail.sent[0]?.verificationUrl).toContain(
        `callbackUrl=${encodeURIComponent("/cli/auth?user_code=ABCD-EFGH")}`,
      );
    });
  });

  describe("when a confirmation link is requested", () => {
    /** @scenario Asking for verification creates no account */
    it("creates no account and no credential, even when the mailer is down", async () => {
      class DownMailer extends SignUpVerificationMailChannel {
        async sendVerificationLink(): Promise<void> {
          throw new Error("mailer down");
        }

        async sendAccountExistsNotice(): Promise<void> {
          throw new Error("mailer down");
        }
      }
      const sent = makeService();
      const down = makeService({ mailer: new DownMailer() });

      await sent.service.requestVerification({ email: "sam@acme.com" });
      await expect(down.service.requestVerification({ email: "sam@acme.com" })).rejects.toThrow(
        "mailer down",
      );

      expect(sent.memory.db.Session.length).toBe(0);
      expect(down.memory.db.Session.length).toBe(0);
    });
  });

  describe("when the emailed link comes back for an address with no account", () => {
    it("answers the address with a proof that lives for the credential step", async () => {
      const harness = makeService();
      await harness.service.requestVerification({ email: "sam@acme.com" });

      await expect(harness.service.completeVerification({ token: "token-1" })).resolves.toEqual({
        email: "sam@acme.com",
        accountCreated: false,
        accountExists: false,
        addressProof: "token-2",
        freshClaim: true,
      });
      expect(storedExpiry({ memory: harness.memory, token: "token-2" })).toEqual(
        NOW.add({ milliseconds: CONFIRMED_ADDRESS_TTL_MS }),
      );
    });
  });

  describe("when the same link is opened a second time", () => {
    let harness: ReturnType<typeof makeService>;

    beforeEach(async () => {
      harness = makeService();
      await harness.service.requestVerification({ email: "sam@acme.com" });
      await harness.service.completeVerification({ token: "token-1" });
    });

    /** @scenario "Opening a confirmation link a second time confirms, rather than refusing" */
    it("answers as the first opening did, without a fresh proof", async () => {
      await expect(harness.service.completeVerification({ token: "token-1" })).resolves.toEqual({
        email: "sam@acme.com",
        accountCreated: false,
        accountExists: false,
        addressProof: null,
        freshClaim: false,
      });
    });

    /** @scenario "A spent link stops working once its grace window closes" */
    it("refuses once the spent link's grace has run out", async () => {
      harness.advance(SPENT_LINK_GRACE_MS + 1);

      await expect(
        harness.service.completeVerification({ token: "token-1" }),
      ).rejects.toMatchObject({ code: "identity_verification_expired" });
    });
  });

  describe("when two requests open the same unspent link at the same time", () => {
    /** @scenario Simultaneous confirmation-link consumers yield one proof */
    it("hands exactly one of them the proof and the other status only", async () => {
      const harness = makeService();
      await harness.service.requestVerification({ email: "sam@acme.com" });

      const answers = await Promise.all([
        harness.service.completeVerification({ token: "token-1" }),
        harness.service.completeVerification({ token: "token-1" }),
      ]);

      expect(answers.filter((answer) => answer.freshClaim)).toHaveLength(1);
      expect(answers.filter((answer) => answer.addressProof !== null)).toHaveLength(1);
      expect(answers.every((answer) => !answer.accountCreated)).toBe(true);
      expect(harness.memory.db.Session.length).toBe(0);
    });
  });

  describe("when the address holds an unfinished account", () => {
    /** @scenario "A confirmation link adopts an unfinished account on its address" */
    it("adopts it and answers an existing account for the door to sign in, with no proof", async () => {
      const harness = makeService();
      await harness.service.requestVerification({ email: "sam@acme.com" });
      harness.hold(account({ emailVerified: false }));

      await expect(harness.service.completeVerification({ token: "token-1" })).resolves.toEqual({
        email: "sam@acme.com",
        accountCreated: false,
        accountExists: true,
        addressProof: null,
        freshClaim: true,
      });
      expect(harness.adoptions).toEqual(["sam@acme.com"]);
    });

    /** @scenario "Adopting an account ends every session it held before the proof" */
    it("ends every browser session the adopted account held before the proof", async () => {
      const harness = makeService();
      await harness.service.requestVerification({ email: "sam@acme.com" });
      const unfinished = account({ emailVerified: false });
      harness.hold(unfinished);

      await harness.service.completeVerification({ token: "token-1" });

      expect(harness.revoked).toEqual([unfinished.id]);
    });
  });

  describe.each(["already_confirmed", "signed_in", "no_account"] as const)(
    "when user refuses to adopt the account as %s",
    (adoption) => {
      /** @scenario "A confirmation link never opens an account it cannot adopt" */
      it("refuses the way a dead link is, and hands out no proof", async () => {
        const harness = makeService({ adoption });
        await harness.service.requestVerification({ email: "sam@acme.com" });
        harness.hold(account({ emailVerified: adoption === "already_confirmed" }));

        await expect(
          harness.service.completeVerification({ token: "token-1" }),
        ).rejects.toMatchObject({ code: "identity_verification_expired" });
        expect(harness.memory.db.VerificationToken.some((row) => row.token === "token-2")).toBe(
          false,
        );
      });

      /** @scenario "Adopting an account ends every session it held before the proof" */
      it("ends no session when the adoption is refused", async () => {
        const harness = makeService({ adoption });
        await harness.service.requestVerification({ email: "sam@acme.com" });
        harness.hold(account({ emailVerified: adoption === "already_confirmed" }));

        await harness.service.completeVerification({ token: "token-1" }).catch(() => undefined);

        expect(harness.revoked).toEqual([]);
      });
    },
  );

  describe("when the unfinished account's address now routes to its organization", () => {
    /** @scenario "A confirmation link never adopts an account its organization's sign-in owns" */
    it("refuses the way a dead link is and never asks user to adopt", async () => {
      const harness = makeService({ decision: DOMAIN_DECISION });
      await harness.service.requestVerification({ email: "sam@acme.com" });
      harness.hold(account({ emailVerified: false }));

      await expect(
        harness.service.completeVerification({ token: "token-1" }),
      ).rejects.toMatchObject({ code: "identity_verification_expired" });
      expect(harness.adoptions).toEqual([]);
    });
  });

  describe("when the link never existed or belongs to another feature", () => {
    /** @scenario "A link nobody ever issued is refused the way an expired one is" */
    it("refuses both the same way", async () => {
      const harness = makeService();
      harness.memory.db.VerificationToken.push({
        id: "borrowed",
        identifier: "password-reset:sam@acme.com",
        token: "borrowed",
        expires: toDate(NOW.add({ hours: 1 })),
      });

      await expect(
        harness.service.completeVerification({ token: "never-issued" }),
      ).rejects.toMatchObject({ code: "identity_verification_expired" });
      await expect(
        harness.service.completeVerification({ token: "borrowed" }),
      ).rejects.toMatchObject({ code: "identity_verification_expired" });
    });
  });

  describe("when a link minted before the doors converged carries a credential", () => {
    it("treats the credential as untrusted and hands back the proof instead", async () => {
      const harness = makeService();
      harness.memory.db.VerificationToken.push({
        id: "in-flight",
        identifier: `identity-signup-verification:${JSON.stringify({
          email: "sam@acme.com",
          passwordHash: "$2b$10$notthepassword",
        })}`,
        token: "in-flight",
        expires: toDate(NOW.add({ milliseconds: SIGN_UP_VERIFICATION_TTL_MS })),
      });

      await expect(harness.service.completeVerification({ token: "in-flight" })).resolves.toEqual({
        email: "sam@acme.com",
        accountCreated: false,
        accountExists: false,
        addressProof: "token-1",
        freshClaim: true,
      });
    });
  });
});

describe("given what an address already is", () => {
  it("answers unknown, awaiting confirmation and confirmed", async () => {
    await expect(makeService().service.addressState({ email: "sam@acme.com" })).resolves.toBe(
      "unknown",
    );
    await expect(
      makeService({ holder: account({ emailVerified: false }) }).service.addressState({
        email: "sam@acme.com",
      }),
    ).resolves.toBe("awaiting_confirmation");
    await expect(
      makeService({ holder: account({ emailVerified: true }) }).service.addressState({
        email: "sam@acme.com",
      }),
    ).resolves.toBe("confirmed");
  });
});

describe("given the proof a spent link handed to the credential step", () => {
  async function proven() {
    const harness = makeService();
    await harness.service.requestVerification({ email: "sam@acme.com" });
    await harness.service.completeVerification({ token: "token-1" });
    return harness;
  }

  it("is spent exactly once, and only for the address it proved", async () => {
    const harness = await proven();

    await expect(
      harness.service.claimAddressProof({ token: "token-2", email: "eve@acme.com" }),
    ).resolves.toBe(false);
    await expect(
      harness.service.claimAddressProof({ token: "token-2", email: " Sam@Acme.com " }),
    ).resolves.toBe(true);
    await expect(
      harness.service.claimAddressProof({ token: "token-2", email: "sam@acme.com" }),
    ).resolves.toBe(false);
  });

  it("is checked by a ceremony without being spent", async () => {
    const harness = await proven();

    await expect(
      harness.service.validateAddressProof({ token: "token-2", email: "sam@acme.com" }),
    ).resolves.toBe(true);
    await expect(
      harness.service.claimAddressProof({ token: "token-2", email: "sam@acme.com" }),
    ).resolves.toBe(true);
  });
});

describe("given a signed-out sign-up asking for a new account's link", () => {
  describe("when the address's organization signs in through its own connection", () => {
    /** @scenario Sign-up never reveals account existence on an SSO domain */
    it.each([
      ["a confirmed account", account({ emailVerified: true })],
      ["an unconfirmed account", account({ emailVerified: false })],
      ["no account", null],
    ])("refuses %s alike and mails nothing", async (_label, holder) => {
      const harness = makeService({ decision: DOMAIN_DECISION, holder });

      await expect(
        harness.service.requestNewAccountVerification({ email: "sam@acme.com" }),
      ).rejects.toMatchObject({ code: "auth_direct_registration_unavailable" });
      expect(harness.mail.sent).toEqual([]);
    });

    /** @scenario Sign-up never reveals account existence when managed SSO cannot route */
    it.each([
      ["a connection the deployment is not licensed to serve", "method_not_licensed"],
      ["a connection whose provider is not configured", "method_not_configured"],
    ] as const)("refuses alike when the domain is managed by %s", async (_label, reasonCode) => {
      const unroutable: RoutingDecision = {
        outcome: "method_picker",
        methodSet: [{ id: "password", kind: "password", connectionId: null }],
        reasonCode,
        domainManaged: true,
      };

      for (const holder of [
        account({ emailVerified: true }),
        account({ emailVerified: false }),
        null,
      ]) {
        const harness = makeService({ decision: unroutable, holder });

        await expect(
          harness.service.requestNewAccountVerification({ email: "sam@acme.com" }),
        ).rejects.toMatchObject({ code: "auth_direct_registration_unavailable" });
        expect(harness.lookups).toEqual([]);
        expect(harness.mail.sent).toEqual([]);
      }
    });

    it("refuses by name and mails nothing", async () => {
      const harness = makeService({ decision: DOMAIN_DECISION });

      await expect(
        harness.service.requestNewAccountVerification({ email: "sam@acme.com" }),
      ).rejects.toMatchObject({ code: "auth_direct_registration_unavailable" });
      expect(harness.mail.sent).toEqual([]);
    });
  });

  describe("when the address already holds a confirmed account", () => {
    /** @scenario "Sign-up answers a confirmed account the way it answers a new address" */
    it("answers as a new address is answered, and mails a sign-in notice instead of a link", async () => {
      const known = makeService({ holder: account({ emailVerified: true }) });
      const unknown = makeService();

      const knownAnswer = await known.service.requestNewAccountVerification({
        email: " Sam@Acme.com ",
      });
      const unknownAnswer = await unknown.service.requestNewAccountVerification({
        email: " Sam@Acme.com ",
      });

      expect(knownAnswer).toEqual(unknownAnswer);
      expect(knownAnswer).toEqual({ sent: true });
      expect(known.mail.sent).toEqual([]);
      expect(known.mail.accountExistsNotices).toEqual([
        { email: "sam@acme.com", ...ACCOUNT_EXISTS_LINKS },
      ]);
      expect(unknown.mail.accountExistsNotices).toEqual([]);
      expect(unknown.mail.sent).toHaveLength(1);
    });

    /** @scenario "Sign-up answers a confirmed account the way it answers a new address" */
    it("leaves no sign-up token behind for the account", async () => {
      const harness = makeService({ holder: account({ emailVerified: true }) });

      await harness.service.requestNewAccountVerification({ email: "sam@acme.com" });

      expect(harness.memory.db.VerificationToken).toEqual([]);
    });

    /** @scenario "Sign-up asks the sign-up policy of a confirmed account as of a new address" */
    it("refuses with the policy's own refusal, as a new address on that domain gets", async () => {
      const known = makeService({
        holder: account({ emailVerified: true }),
        signUpRefused: "disposable_email",
      });
      const unknown = makeService({ signUpRefused: "disposable_email" });

      for (const harness of [known, unknown]) {
        await expect(
          harness.service.requestNewAccountVerification({ email: "sam@mailinator.com" }),
        ).rejects.toMatchObject({ code: "auth_sign_up_disposable_email" });
        expect(harness.mail.sent).toEqual([]);
        expect(harness.mail.accountExistsNotices).toEqual([]);
      }
    });

    /** @scenario "A confirmed account's notice spends the same hourly budget as a link" */
    it("refuses past the address's budget with the wait, and mails nothing", async () => {
      const harness = makeService({
        holder: account({ emailVerified: true }),
        budgetAllowed: false,
      });

      await expect(
        harness.service.requestNewAccountVerification({ email: "Sam@Acme.com" }),
      ).rejects.toMatchObject({ code: "auth_rate_limited", meta: { retryAfterSeconds: 60 } });
      expect(harness.budgets).toEqual(["auth.requestSignUpVerification:address:sam@acme.com"]);
      expect(harness.mail.accountExistsNotices).toEqual([]);
    });
  });

  describe("when the address is a spelling of an inbox an account holds", () => {
    /** @scenario "Asking for a sign-up link on a taken inbox says nothing new" */
    it("answers as a new address is answered, writes no token, and mails the account's own address", async () => {
      const held = makeService({ signUpRefused: "inbox_taken" });
      const fresh = makeService();

      const heldAnswer = await held.service.requestNewAccountVerification({
        email: "sam+trial@mailbox.example",
      });
      const freshAnswer = await fresh.service.requestNewAccountVerification({
        email: "sam+trial@mailbox.example",
      });

      expect(heldAnswer).toEqual(freshAnswer);
      expect(heldAnswer).toEqual({ sent: true });
      expect(held.memory.db.VerificationToken).toEqual([]);
      expect(held.mail.sent).toEqual([]);
      expect(held.mail.accountExistsNotices).toEqual([
        { email: "sam@mailbox.example", ...ACCOUNT_EXISTS_LINKS },
      ]);
    });

    it("spends the holding inbox's hourly budget, as that account's own notice does", async () => {
      const harness = makeService({ signUpRefused: "inbox_taken", budgetAllowed: false });

      await expect(
        harness.service.requestNewAccountVerification({ email: "Sam+Trial@mailbox.example" }),
      ).rejects.toMatchObject({ code: "auth_rate_limited", meta: { retryAfterSeconds: 60 } });
      expect(harness.budgets).toEqual([
        "auth.requestSignUpVerification:address:sam@mailbox.example",
      ]);
      expect(harness.mail.accountExistsNotices).toEqual([]);
    });

    /** @scenario "Every spelling of one inbox spends the same hourly sign-up link budget" */
    it("spends one budget for every spelling of an inbox, held or free", async () => {
      for (const harness of [makeService({ signUpRefused: "inbox_taken" }), makeService()]) {
        await harness.service.requestNewAccountVerification({ email: "j.ohn@gmail.com" });
        await harness.service.requestNewAccountVerification({ email: "john+x@googlemail.com" });

        expect(harness.budgets.filter((key) => key.includes(":address:"))).toEqual([
          "auth.requestSignUpVerification:address:john@gmail.com",
          "auth.requestSignUpVerification:address:john@gmail.com",
        ]);
      }
    });

    describe("when the installation cannot send email", () => {
      it("answers that the address is registered, as for an existing account, naming none", async () => {
        const harness = makeService({ signUpRefused: "inbox_taken", emailUnconfigured: true });

        const failure = await harness.service
          .requestNewAccountVerification({ email: "sam+trial@mailbox.example" })
          .then(
            () => null,
            (error: unknown) => error,
          );

        expect(failure).toMatchObject({ code: "email_already_registered" });
        expect(failure).not.toHaveProperty(
          "message",
          expect.stringContaining("sam@mailbox.example"),
        );
        expect(harness.memory.db.VerificationToken).toEqual([]);
      });
    });
  });

  describe("when the address holds an account still awaiting confirmation", () => {
    it("mails the link again", async () => {
      const harness = makeService({ holder: account({ emailVerified: false }) });

      await harness.service.requestNewAccountVerification({ email: "sam@acme.com" });

      expect(harness.mail.sent).toHaveLength(1);
    });
  });

  describe("when the installation's sign-up policy refuses the address", () => {
    /** @scenario "A refused sign-up is told before a confirmation link is sent" */
    it("refuses a new address by code and mails nothing", async () => {
      const harness = makeService({ signUpRefused: true });

      await expect(
        harness.service.requestNewAccountVerification({ email: "stranger@example.com" }),
      ).rejects.toMatchObject({ code: "auth_sign_up_restricted" });
      expect(harness.mail.sent).toEqual([]);
      expect(harness.budgets).toEqual([]);
    });

    it("still mails the link again to an account awaiting confirmation", async () => {
      const harness = makeService({
        signUpRefused: true,
        holder: account({ emailVerified: false }),
      });

      await harness.service.requestNewAccountVerification({ email: "sam@acme.com" });

      expect(harness.mail.sent).toHaveLength(1);
    });
  });

  describe("when the sign-up policy refuses the address as a disposable one", () => {
    /** @scenario "A disposable address is refused before a confirmation link is sent" */
    it("refuses by the disposable code and mails nothing", async () => {
      const harness = makeService({ signUpRefused: "disposable_email" });

      await expect(
        harness.service.requestNewAccountVerification({ email: "sam@mailinator.com" }),
      ).rejects.toMatchObject({ code: "auth_sign_up_disposable_email" });
      expect(harness.mail.sent).toEqual([]);
      expect(harness.budgets).toEqual([]);
    });
  });

  describe("when the address has spent its hourly budget", () => {
    /** @scenario "A stranger's address cannot be mail-bombed through sign-up" */
    it("refuses with the wait, keyed on the address", async () => {
      const harness = makeService({ budgetAllowed: false });

      await expect(
        harness.service.requestNewAccountVerification({ email: "Sam@Acme.com" }),
      ).rejects.toMatchObject({ code: "auth_rate_limited", meta: { retryAfterSeconds: 60 } });
      expect(harness.budgets).toEqual(["auth.requestSignUpVerification:address:sam@acme.com"]);
      expect(harness.mail.sent).toEqual([]);
    });
  });
});

describe("given an installation that cannot send email", () => {
  describe("when a signed-out sign-up asks for a new account's link", () => {
    /** @scenario "An installation that cannot send email signs up with a password and leaves the address unconfirmed" */
    it("mails nothing and answers an unconfirmed proof for the normalized address", async () => {
      const harness = makeService({ emailUnconfigured: true });

      const answer = await harness.service.requestNewAccountVerification({
        email: " Sam@Acme.com ",
      });

      expect(answer).toEqual({ sent: false, addressProof: "token-1" });
      expect(harness.mail.sent).toEqual([]);
      expect(storedExpiry({ memory: harness.memory, token: "token-1" })).toEqual(
        NOW.add({ milliseconds: CONFIRMED_ADDRESS_TTL_MS }),
      );
      await expect(
        harness.service.claimUnconfirmedAddressProof({ token: "token-1", email: "sam@acme.com" }),
      ).resolves.toBe(true);
    });

    it("refuses an address that already holds an unconfirmed account, since nothing can confirm it", async () => {
      const harness = makeService({
        emailUnconfigured: true,
        holder: account({ emailVerified: false }),
      });

      await expect(
        harness.service.requestNewAccountVerification({ email: "sam@acme.com" }),
      ).rejects.toMatchObject({ code: "email_already_registered" });
    });

    /** @scenario "Sign-up on an installation that cannot send email still names a registered address" */
    it("refuses a confirmed account by name, with no notice to send", async () => {
      const harness = makeService({
        emailUnconfigured: true,
        holder: account({ emailVerified: true }),
      });

      await expect(
        harness.service.requestNewAccountVerification({ email: "sam@acme.com" }),
      ).rejects.toMatchObject({ code: "email_already_registered" });
      expect(harness.mail.sent).toEqual([]);
      expect(harness.mail.accountExistsNotices).toEqual([]);
    });
  });

  describe("when an unconfirmed proof is issued", () => {
    it("is single-use and bound to the address", async () => {
      const harness = makeService({ emailUnconfigured: true });
      const proof = await harness.service.issueUnconfirmedAddressProof({ email: "sam@acme.com" });

      await expect(
        harness.service.validateUnconfirmedAddressProof({ token: proof, email: "sam@acme.com" }),
      ).resolves.toBe(true);
      await expect(
        harness.service.claimUnconfirmedAddressProof({ token: proof, email: "other@acme.com" }),
      ).resolves.toBe(false);
      await expect(
        harness.service.claimUnconfirmedAddressProof({ token: proof, email: "sam@acme.com" }),
      ).resolves.toBe(true);
      await expect(
        harness.service.claimUnconfirmedAddressProof({ token: proof, email: "sam@acme.com" }),
      ).resolves.toBe(false);
    });

    it("stops working once its lifetime has passed", async () => {
      const harness = makeService({ emailUnconfigured: true });
      const proof = await harness.service.issueUnconfirmedAddressProof({ email: "sam@acme.com" });

      harness.advance(CONFIRMED_ADDRESS_TTL_MS + 1);

      await expect(
        harness.service.claimUnconfirmedAddressProof({ token: proof, email: "sam@acme.com" }),
      ).resolves.toBe(false);
    });
  });

  describe("when an unconfirmed proof is offered as a confirmed one", () => {
    /** @scenario "A confirmed address proof and an unconfirmed one never stand in for each other" */
    it("is refused by both confirmed-proof checks and stays unspent", async () => {
      const harness = makeService({ emailUnconfigured: true });
      const proof = await harness.service.issueUnconfirmedAddressProof({ email: "sam@acme.com" });

      await expect(
        harness.service.validateAddressProof({ token: proof, email: "sam@acme.com" }),
      ).resolves.toBe(false);
      await expect(
        harness.service.claimAddressProof({ token: proof, email: "sam@acme.com" }),
      ).resolves.toBe(false);
      await expect(
        harness.service.validateUnconfirmedAddressProof({ token: proof, email: "sam@acme.com" }),
      ).resolves.toBe(true);
    });
  });

  describe("when a confirmed proof is offered as an unconfirmed one", () => {
    /** @scenario "A confirmed address proof and an unconfirmed one never stand in for each other" */
    it("is refused by both unconfirmed-proof checks", async () => {
      const harness = makeService({ emailUnconfigured: true });
      await harness.service.requestVerification({ email: "sam@acme.com" });
      const { addressProof } = await harness.service.completeVerification({ token: "token-1" });
      if (!addressProof) throw new Error("the link minted no proof");

      await expect(
        harness.service.validateUnconfirmedAddressProof({
          token: addressProof,
          email: "sam@acme.com",
        }),
      ).resolves.toBe(false);
      await expect(
        harness.service.claimUnconfirmedAddressProof({
          token: addressProof,
          email: "sam@acme.com",
        }),
      ).resolves.toBe(false);
    });
  });

  describe("when the installation can send email again", () => {
    /** @scenario "An unconfirmed address proof is refused once the installation can send email" */
    it("refuses an unconfirmed proof without spending it", async () => {
      const harness = makeService({ emailUnconfigured: true });
      const proof = await harness.service.issueUnconfirmedAddressProof({ email: "sam@acme.com" });

      harness.configureEmail();

      await expect(
        harness.service.validateUnconfirmedAddressProof({ token: proof, email: "sam@acme.com" }),
      ).resolves.toBe(false);
      await expect(
        harness.service.claimUnconfirmedAddressProof({ token: proof, email: "sam@acme.com" }),
      ).resolves.toBe(false);
      expect(harness.memory.db.VerificationToken.some((row) => row.token === proof)).toBe(true);
    });
  });
});

describe("given a deployment with both Turnstile keys set", () => {
  const DUMMY_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";
  const passingChallenge = () =>
    MemorySignUpChallengeChannel.create({ secretKey: TURNSTILE_TEST_SECRETS.alwaysPasses });
  const failingChallenge = () =>
    MemorySignUpChallengeChannel.create({ secretKey: TURNSTILE_TEST_SECRETS.alwaysFails });

  describe("when a new address asks for its link with a token that passes", () => {
    /** @scenario "A new address with a passed challenge is sent its confirmation link" */
    it("checks the token, then mails the link", async () => {
      const challenge = passingChallenge();
      const harness = makeService({ challenge });

      await expect(
        harness.service.requestNewAccountVerification({
          email: "new@acme.com",
          captchaToken: DUMMY_TOKEN,
        }),
      ).resolves.toEqual({ sent: true });

      expect(challenge.asked).toEqual([DUMMY_TOKEN]);
      expect(harness.mail.sent).toHaveLength(1);
    });
  });

  describe("when a new address asks without a token", () => {
    /** @scenario "A new address without a challenge token is refused before anything is sent" */
    it("refuses by code before the policy, the budget or the mailer is asked", async () => {
      const challenge = passingChallenge();
      const harness = makeService({ challenge });

      await expect(
        harness.service.requestNewAccountVerification({ email: "new@acme.com" }),
      ).rejects.toMatchObject({ code: "auth_sign_up_challenge_failed", httpStatus: 403 });

      expect(challenge.asked).toEqual([undefined]);
      expect(harness.lookups).toEqual([]);
      expect(harness.policyAsked).toEqual([]);
      expect(harness.budgets).toEqual([]);
      expect(harness.mail.sent).toEqual([]);
    });
  });

  describe("when a new address's token is rejected by the challenge", () => {
    /** @scenario "A new address whose challenge token fails is refused before anything is sent" */
    it("refuses by code and mails nothing", async () => {
      const harness = makeService({ challenge: failingChallenge() });

      await expect(
        harness.service.requestNewAccountVerification({
          email: "new@acme.com",
          captchaToken: DUMMY_TOKEN,
        }),
      ).rejects.toMatchObject({ code: "auth_sign_up_challenge_failed" });

      expect(harness.policyAsked).toEqual([]);
      expect(harness.mail.sent).toEqual([]);
    });
  });

  describe("when Cloudflare cannot check a new address's token", () => {
    /** @scenario "A challenge Cloudflare cannot answer fails the sign-up closed" */
    it("refuses as briefly unavailable, by its own code, and mails nothing", async () => {
      const challenge = MemorySignUpChallengeChannel.create({
        secretKey: TURNSTILE_TEST_SECRETS.alwaysPasses,
        siteVerify: "down",
      });
      const harness = makeService({ challenge });

      await expect(
        harness.service.requestNewAccountVerification({
          email: "new@acme.com",
          captchaToken: DUMMY_TOKEN,
        }),
      ).rejects.toMatchObject({
        code: "auth_sign_up_challenge_unavailable",
        httpStatus: 503,
        fault: "provider",
      });

      expect(harness.policyAsked).toEqual([]);
      expect(harness.mail.sent).toEqual([]);
    });
  });

  describe("when an address asks without a passed challenge", () => {
    const holders = [
      ["a confirmed account", account({ emailVerified: true })],
      ["an account awaiting confirmation", account({ emailVerified: false })],
      ["no account", null],
    ] as const;
    const tokens = [
      ["no token", passingChallenge, undefined],
      ["a token the challenge rejects", failingChallenge, DUMMY_TOKEN],
    ] as const;

    /** @scenario "An address that already has an account and no passed challenge is refused as a new address is" */
    it.each(
      holders.flatMap(([holderLabel, holder]) =>
        tokens.map(
          ([tokenLabel, makeChallenge, token]) =>
            [holderLabel, tokenLabel, holder, makeChallenge, token] as const,
        ),
      ),
    )(
      "refuses %s with %s by the challenge code, before the address is looked up",
      async (_holderLabel, _tokenLabel, holder, makeChallenge, captchaToken) => {
        const harness = makeService({ challenge: makeChallenge(), holder });

        await expect(
          harness.service.requestNewAccountVerification({
            email: "sam@acme.com",
            ...(captchaToken === undefined ? {} : { captchaToken }),
          }),
        ).rejects.toMatchObject({ code: "auth_sign_up_challenge_failed", httpStatus: 403 });

        expect(harness.lookups).toEqual([]);
        expect(harness.mail.sent).toEqual([]);
      },
    );
  });

  describe("when an address that already has an account passes the challenge", () => {
    /** @scenario "An address that already has an account and passes the challenge gets a new address's answer" */
    it("answers a confirmed account as sent and mails it a sign-in notice, after the challenge passed", async () => {
      const challenge = passingChallenge();
      const harness = makeService({ challenge, holder: account({ emailVerified: true }) });

      await expect(
        harness.service.requestNewAccountVerification({
          email: "sam@acme.com",
          captchaToken: DUMMY_TOKEN,
        }),
      ).resolves.toEqual({ sent: true });

      expect(challenge.asked).toEqual([DUMMY_TOKEN]);
      expect(harness.policyAsked).toEqual(["sam@acme.com"]);
      expect(harness.mail.sent).toEqual([]);
      expect(harness.mail.accountExistsNotices).toHaveLength(1);
    });

    /** @scenario "An address that already has an account and passes the challenge gets a new address's answer" */
    it("mails an account awaiting confirmation its link again, after the challenge passed", async () => {
      const challenge = passingChallenge();
      const harness = makeService({ challenge, holder: account({ emailVerified: false }) });

      await expect(
        harness.service.requestNewAccountVerification({
          email: "sam@acme.com",
          captchaToken: DUMMY_TOKEN,
        }),
      ).resolves.toEqual({ sent: true });

      expect(challenge.asked).toEqual([DUMMY_TOKEN]);
      expect(harness.policyAsked).toEqual([]);
      expect(harness.mail.sent).toHaveLength(1);
    });
  });
});
