import type { SignUpScreeningRequest } from "@langwatch/organization-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { BetterAuthAnnouncements } from "../../channels/better-auth.channel.ts";
import {
  PASSKEY_SIGNUP_ALREADY_SIGNED_IN,
  PASSKEY_SIGNUP_EMAIL_INVALID,
  PASSKEY_SIGNUP_EMAIL_TAKEN,
  PASSKEY_SIGNUP_NOT_LOCAL,
  PASSKEY_SIGNUP_VERIFICATION_REQUIRED,
  passkeySignUpRegistration,
  type PasskeyCeremonyCaller,
  type PasskeySignUpDirectory,
  type PasskeySignUpEligibility,
  type PasskeySignUpPolicy,
  type SignUpVerification,
} from "../../channels/http/http.passkey-sign-up.channel.ts";

/** Every write and spend, in the order it happened. */
const journal: string[] = [];
const createPasskeyUser = vi.fn(async ({ email }: { email: string }) => {
  journal.push(`create:${email}`);
  return { id: "user_1" };
});
const findByEmail = vi.fn();
const users: PasskeySignUpDirectory = { createPasskeyUser, findByEmail };

/** Live single-use proofs, keyed by token and bound to one address, as the token
 *  store keeps them. */
class ProofLedger implements SignUpVerification {
  readonly live = new Map<string, string>();
  readonly checked: string[] = [];

  async validateAddressProof({ token, email }: { token: string; email: string }) {
    this.checked.push(token);
    return this.live.get(token) === email;
  }

  async claimAddressProof({ token, email }: { token: string; email: string }) {
    if (this.live.get(token) !== email) return false;
    this.live.delete(token);
    journal.push(`claim:${token}`);
    return true;
  }
}

const verification = new ProofLedger();

/** Addresses whose domain an identity provider now routes, so they no longer enrol here. */
class LocalRoutes implements PasskeySignUpEligibility {
  readonly routedAway = new Set<string>();

  async enrolsLocally({ email }: { email: string; method: "passkey" }) {
    return !this.routedAway.has(email);
  }
}

const routes = new LocalRoutes();

/** What the sign-up screen bakes into the challenge. */
const signUp = (email: string, addressProof = "proof_1") => JSON.stringify({ email, addressProof });

/** Records the announcements without letting one fail the ceremony. */
class SilentAnnouncements extends BetterAuthAnnouncements {
  readonly signedUp: string[] = [];

  signUpNurturing(input: { userId: string }): void {
    this.signedUp.push(input.userId);
  }

  reportError(): void {}
  ssoAutoAddNurturing(): void {}
  sessionNurturing(): void {}
  sessionRenewalNurturing(): void {}
}

const announcements = new SilentAnnouncements();

/** A plugin context with just the pieces the callbacks touch. */
const fakeContext = () => {
  const createSession = vi.fn().mockResolvedValue({ id: "session_1" });
  const findUserById = vi.fn().mockResolvedValue({ id: "user_1" });
  return {
    // `createSession` is here to be asserted UNCALLED: the plugin opens the
    // session, inside the transaction, and a callback that opened its own
    // would make two for one ceremony.
    ctx: {
      context: { internalAdapter: { createSession, findUserById } },
    } as never,
    createSession,
  };
};

/** The installation's sign-up policy; open unless a test says otherwise. */
const checkSignUp = vi.fn<PasskeySignUpPolicy["checkSignUp"]>();

/** Each screening asked, with the writes and spends that had happened by then. */
const screened: { request: SignUpScreeningRequest; journalAtScreen: string[] }[] = [];
const linked: { screeningId: string; userId: string }[] = [];
/** Each account linked to its address's sign-up card, screened or not. */
const linkedAccounts: { userId: string; email: string }[] = [];
/** Whether the screening refuses the sign-up, as enforce does; it allows unless a test says so. */
const screeningRefuses = { current: false };
/** Whether screening is switched off on the installation; on unless a test says so. */
const screeningOff = { current: false };
const screening: Pick<
  PasskeySignUpPolicy,
  "screenSignUp" | "linkSignUpScreening" | "linkSignUpAccount"
> = {
  screenSignUp: async (request) => {
    screened.push({ request, journalAtScreen: [...journal] });
    if (screeningOff.current) return { outcome: "off" };
    return {
      outcome: "screened",
      screening: {
        screeningId: "screening_1",
        door: request.door,
        decision: screeningRefuses.current ? "refuse" : "allow",
        decidedBy: "score",
        signalIds: [],
        underReview: false,
        allowed: !screeningRefuses.current,
      },
    };
  },
  linkSignUpScreening: async (link) => {
    linked.push(link);
  },
  linkSignUpAccount: async (link) => {
    linkedAccounts.push(link);
  },
};

/** Who the ceremony's request is signed in as; nobody unless a test says otherwise. */
const signedInAs: { current: PasskeyCeremonyCaller } = { current: { signedIn: false } };

const registration = passkeySignUpRegistration({
  announcements,
  handleSecret: "test-secret",
  users,
  verification,
  policy: { checkSignUp, ...screening },
  eligibility: routes,
  sessionOf: async () => signedInAs.current,
});
const resolveUser = registration.resolveUser;
const afterVerification = registration.afterVerification;

describe("given passkey sign-up, which creates an account with no session", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    journal.length = 0;
    announcements.signedUp.length = 0;
    verification.live.clear();
    verification.checked.length = 0;
    routes.routedAway.clear();
    verification.live.set("proof_1", "someone@example.com");
    verification.live.set("proof_victim", "victim@corp.com");
    findByEmail.mockResolvedValue(null);
    checkSignUp.mockResolvedValue({ allowed: true, via: "open" });
    signedInAs.current = { signedIn: false };
    screened.length = 0;
    linked.length = 0;
    linkedAccounts.length = 0;
    screeningRefuses.current = false;
    screeningOff.current = false;
  });

  describe("when the address became routed to single sign-on after its proof", () => {
    beforeEach(() => routes.routedAway.add("someone@example.com"));

    /** @scenario "An address that gained a single sign-on route after its proof is refused without spending anything" */
    it("refuses both ends of the ceremony without checking or spending the proof", async () => {
      const context = signUp("someone@example.com");

      await expect(resolveUser({ ctx: fakeContext().ctx, context })).rejects.toMatchObject({
        body: { code: PASSKEY_SIGNUP_NOT_LOCAL },
      });
      await expect(afterVerification({ ctx: fakeContext().ctx, context })).rejects.toMatchObject({
        body: { code: PASSKEY_SIGNUP_NOT_LOCAL },
      });
      expect(verification.checked).toEqual([]);
      expect(verification.live.get("proof_1")).toBe("someone@example.com");
      expect(journal).toEqual([]);
      expect(createPasskeyUser).not.toHaveBeenCalled();
    });
  });

  describe("when the installation's sign-up policy refuses the address", () => {
    beforeEach(() => {
      checkSignUp.mockResolvedValue({ allowed: false, reason: "invite_only" });
    });

    /** @scenario "A refused passkey sign-up creates no account" */
    it("refuses to start the ceremony with the restricted code", async () => {
      await expect(
        resolveUser({ ctx: fakeContext().ctx, context: signUp("someone@example.com") }),
      ).rejects.toMatchObject({ body: { code: "auth_sign_up_restricted" } });
      expect(checkSignUp).toHaveBeenCalledWith({ email: "someone@example.com", door: "passkey" });
    });

    /** @scenario "A refused passkey sign-up creates no account" */
    it("refuses after the ceremony too, spending no proof and writing no account", async () => {
      await expect(
        afterVerification({ ctx: fakeContext().ctx, context: signUp("someone@example.com") }),
      ).rejects.toMatchObject({ body: { code: "auth_sign_up_restricted" } });
      expect(journal).toEqual([]);
      expect(createPasskeyUser).not.toHaveBeenCalled();
    });

    describe("when the refusal is for a taken inbox", () => {
      beforeEach(() => {
        checkSignUp.mockResolvedValue({
          allowed: false,
          reason: "inbox_taken",
          holderEmail: "sam@mailbox.example",
          holderUserId: "user_holder",
        });
        verification.live.set("proof_plus", "sam+trial@mailbox.example");
      });

      /** @scenario "A passkey sign-up refuses a taken inbox" */
      it("refuses the ceremony with the taken-inbox code", async () => {
        await expect(
          resolveUser({
            ctx: fakeContext().ctx,
            context: signUp("sam+trial@mailbox.example", "proof_plus"),
          }),
        ).rejects.toMatchObject({ body: { code: "auth_sign_up_inbox_taken" } });
        expect(createPasskeyUser).not.toHaveBeenCalled();
      });
    });

    describe("when the refusal is for a disposable email domain", () => {
      beforeEach(() => {
        checkSignUp.mockResolvedValue({ allowed: false, reason: "disposable_email" });
      });

      it("refuses the ceremony with the disposable code", async () => {
        await expect(
          resolveUser({ ctx: fakeContext().ctx, context: signUp("someone@example.com") }),
        ).rejects.toMatchObject({ body: { code: "auth_sign_up_disposable_email" } });
      });
    });

    it("does not answer a caller holding no valid address proof", async () => {
      await expect(
        resolveUser({
          ctx: fakeContext().ctx,
          context: signUp("someone@example.com", "proof_stale"),
        }),
      ).rejects.toMatchObject({ body: { code: PASSKEY_SIGNUP_VERIFICATION_REQUIRED } });
      expect(checkSignUp).not.toHaveBeenCalled();
    });
  });

  describe("when the address already has an account", () => {
    /**
     * The one that matters. Without it, dropping the session requirement from
     * the registration endpoints would let anybody attach their own passkey to
     * anybody else's account by naming the address — a total takeover with no
     * credential involved.
     */
    /** @scenario A passkey is never registered against an address that already has an account */
    /** @scenario "An address whose account can be signed into is still refused" */
    it("refuses to start a ceremony for somebody else's address", async () => {
      findByEmail.mockResolvedValue({ id: "someone_else" });

      await expect(
        resolveUser({ ctx: fakeContext().ctx, context: signUp("victim@corp.com", "proof_victim") }),
      ).rejects.toMatchObject({
        body: { code: PASSKEY_SIGNUP_EMAIL_TAKEN },
      });
    });

    it("refuses again after the ceremony, in case it was taken in between", async () => {
      const { ctx } = fakeContext();
      findByEmail.mockResolvedValue({ id: "someone_else" });

      await expect(
        afterVerification({ ctx, context: signUp("victim@corp.com", "proof_victim") }),
      ).rejects.toMatchObject({
        body: { code: PASSKEY_SIGNUP_EMAIL_TAKEN },
      });
      expect(createPasskeyUser).not.toHaveBeenCalled();
    });

    it("matches the address whatever case it was stored in", async () => {
      findByEmail.mockResolvedValue({ id: "someone_else" });

      await resolveUser({
        ctx: fakeContext().ctx,
        context: signUp("victim@corp.com", "proof_victim"),
      }).catch(() => void 0);

      expect(findByEmail).toHaveBeenCalledWith({ email: "victim@corp.com" });
    });
  });

  describe("when no address was carried at all", () => {
    it("refuses rather than minting a handle for nobody", async () => {
      await expect(resolveUser({ ctx: fakeContext().ctx, context: null })).rejects.toMatchObject({
        body: { code: PASSKEY_SIGNUP_EMAIL_INVALID },
      });
    });

    it("refuses something that is not an address", async () => {
      await expect(
        resolveUser({ ctx: fakeContext().ctx, context: "not-an-address" }),
      ).rejects.toMatchObject({
        body: { code: PASSKEY_SIGNUP_EMAIL_INVALID },
      });
    });
  });

  describe("when the address is free", () => {
    it("shows the address in the prompt, which is what a person recognises", async () => {
      const resolved = await resolveUser({
        ctx: fakeContext().ctx,
        context: signUp("Someone@Example.com"),
      });

      expect(resolved.name).toBe("someone@example.com");
      expect(resolved.displayName).toBe("someone@example.com");
    });

    it("hands the authenticator a handle that is not the address", async () => {
      const resolved = await resolveUser({
        ctx: fakeContext().ctx,
        context: signUp("someone@example.com"),
      });

      expect(resolved.id).not.toContain("someone");
      expect(resolved.id).not.toContain("@");
    });

    /** @scenario A sign-up that died mid-ceremony leaves the address usable */
    it("hands back the same handle every time, so a retry replaces the credential", async () => {
      const first = await resolveUser({
        ctx: fakeContext().ctx,
        context: signUp("someone@example.com"),
      });
      const second = await resolveUser({
        ctx: fakeContext().ctx,
        context: signUp("someone@example.com"),
      });

      expect(first.id).toBe(second.id);
    });

    /** @scenario A sign-up that died mid-ceremony leaves the address usable */
    it("creates nothing merely for being asked", async () => {
      await resolveUser({
        ctx: fakeContext().ctx,
        context: signUp("someone@example.com"),
      });

      expect(createPasskeyUser).not.toHaveBeenCalled();
    });
  });

  describe("when the ceremony has succeeded", () => {
    it("creates the account for the address the ceremony was started with", async () => {
      const { ctx } = fakeContext();

      await afterVerification({ ctx, context: signUp("Someone@Example.com") });

      expect(createPasskeyUser).toHaveBeenCalledWith(
        expect.objectContaining({ email: "someone@example.com" }),
      );
    });

    /** @scenario A sign-up that died mid-ceremony leaves the address usable */
    it("records one sign-up for nurturing, under the new account's id", async () => {
      await afterVerification({ ctx: fakeContext().ctx, context: signUp("someone@example.com") });

      expect(announcements.signedUp).toEqual(["user_1"]);
    });

    it("attaches the passkey to the account rather than to the handle", async () => {
      const { ctx } = fakeContext();

      const result = await afterVerification({
        ctx,
        context: signUp("someone@example.com"),
      });

      expect(result.userId).toBe("user_1");
    });

    /**
     * The plugin mints the session, inside the transaction this callback runs
     * in — so the callback must NOT open one of its own. Two sessions for one
     * ceremony is the bug this pins: the hand-rolled mint that predated
     * better-auth 1.7 would now run beside the plugin's.
     */
    /** @scenario Signing up with a passkey creates the account and the session together */
    it("leaves the session to the transaction that writes the credential", async () => {
      const { ctx, createSession } = fakeContext();

      const result = await afterVerification({
        ctx,
        context: signUp("someone@example.com"),
      });

      expect(createSession).not.toHaveBeenCalled();
      // The account it hands back is what the plugin mints the session for.
      expect(result.userId).toBe("user_1");
    });

    /** @scenario "The passkey door screens once, after the ceremony is verified" */
    it("screens the address once on the passkey door after the claim, then links the account", async () => {
      const context = signUp("Someone@Example.com");
      await resolveUser({ ctx: fakeContext().ctx, context });

      await afterVerification({ ctx: fakeContext().ctx, context });

      expect(screened).toEqual([
        {
          request: { email: "someone@example.com", door: "passkey" },
          journalAtScreen: ["claim:proof_1"],
        },
      ]);
      expect(linked).toEqual([{ screeningId: "screening_1", userId: "user_1" }]);
      expect(linkedAccounts).toEqual([{ userId: "user_1", email: "someone@example.com" }]);
    });

    it("links the account to its address's card when screening is off", async () => {
      screeningOff.current = true;

      await afterVerification({ ctx: fakeContext().ctx, context: signUp("someone@example.com") });

      expect(linked).toEqual([]);
      expect(linkedAccounts).toEqual([{ userId: "user_1", email: "someone@example.com" }]);
    });

    /** @scenario Signing up with a passkey consumes the verified address proof */
    it("spends the address proof before it writes the account", async () => {
      const { ctx } = fakeContext();

      await afterVerification({ ctx, context: signUp("someone@example.com") });

      expect(journal).toEqual(["claim:proof_1", "create:someone@example.com"]);
      expect(verification.live.has("proof_1")).toBe(false);
    });
  });

  describe("when the screening refuses the sign-up", () => {
    beforeEach(() => {
      screeningRefuses.current = true;
    });

    /** @scenario "The passkey door writes no account for a refused sign-up" */
    it("refuses the finished ceremony with the closed code, writing and announcing nothing", async () => {
      const context = signUp("someone@example.com");
      await resolveUser({ ctx: fakeContext().ctx, context });

      await expect(afterVerification({ ctx: fakeContext().ctx, context })).rejects.toMatchObject({
        body: { code: "auth_sign_up_closed" },
      });
      expect(createPasskeyUser).not.toHaveBeenCalled();
      expect(linked).toEqual([]);
      expect(linkedAccounts).toEqual([]);
      expect(announcements.signedUp).toEqual([]);
    });
  });

  describe("when the proof it carries is not live", () => {
    it("refuses to start a ceremony for a proof that belongs to another address", async () => {
      await expect(
        resolveUser({
          ctx: fakeContext().ctx,
          context: signUp("someone@example.com", "proof_victim"),
        }),
      ).rejects.toMatchObject({ body: { code: PASSKEY_SIGNUP_VERIFICATION_REQUIRED } });
      expect(verification.live.has("proof_victim")).toBe(true);
    });

    /** @scenario A spent mailbox proof cannot start a second enrollment */
    it("refuses a second enrollment with a proof already spent, creating nothing", async () => {
      const { ctx } = fakeContext();
      await afterVerification({ ctx, context: signUp("someone@example.com") });
      createPasskeyUser.mockClear();

      await expect(
        afterVerification({ ctx, context: signUp("someone@example.com") }),
      ).rejects.toMatchObject({ body: { code: PASSKEY_SIGNUP_VERIFICATION_REQUIRED } });
      expect(createPasskeyUser).not.toHaveBeenCalled();
    });

    /** @scenario "The passkey door screens once, after the ceremony is verified" */
    it("screens nothing when the proof was already spent, so no attempt is left behind", async () => {
      const { ctx } = fakeContext();
      await afterVerification({ ctx, context: signUp("someone@example.com") });
      screened.length = 0;

      await expect(
        afterVerification({ ctx, context: signUp("someone@example.com") }),
      ).rejects.toMatchObject({ body: { code: PASSKEY_SIGNUP_VERIFICATION_REQUIRED } });
      expect(screened).toEqual([]);
    });

    it("refuses a ceremony that carries no proof at all", async () => {
      await expect(
        resolveUser({
          ctx: fakeContext().ctx,
          context: JSON.stringify({ email: "someone@example.com" }),
        }),
      ).rejects.toMatchObject({ body: { code: PASSKEY_SIGNUP_EMAIL_INVALID } });
    });
  });

  describe("when the ceremony runs for somebody already signed in", () => {
    beforeEach(() => {
      signedInAs.current = { signedIn: true, user: { id: "user_sam", email: "sam@acme.com" } };
    });

    /** @scenario Adding a passkey while signed in attaches it to that account */
    it("attaches the passkey to that account and creates nothing", async () => {
      const result = await afterVerification({ ctx: fakeContext().ctx, context: null });

      expect(result).toEqual({ userId: "user_sam", name: "sam@acme.com" });
      expect(createPasskeyUser).not.toHaveBeenCalled();
      expect(announcements.signedUp).toEqual([]);
      expect(journal).toEqual([]);
    });

    /** @scenario A signed-in browser cannot sign up a different address's passkey */
    it("refuses a sign-up ceremony for another address, creating nothing", async () => {
      await expect(
        afterVerification({ ctx: fakeContext().ctx, context: signUp("someone@example.com") }),
      ).rejects.toMatchObject({ body: { code: PASSKEY_SIGNUP_ALREADY_SIGNED_IN } });
      expect(createPasskeyUser).not.toHaveBeenCalled();
      expect(journal).toEqual([]);
    });
  });
});
