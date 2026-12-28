/**
 * @vitest-environment node
 *
 * The sign-up policy on the paths better-auth creates a user through: the
 * social and generic OAuth callbacks and the single sign-on plugin.
 * @see specs/auth/sign-up-restriction.feature
 * @see specs/auth/sign-up-disposable-email.feature
 */
import type {
  OrganizationApi,
  SignUpProviderFacts,
  SignUpVerdict,
} from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import {
  createBeforeUserCreateHook,
  linkCreatedUserScreening,
  type SignUpPolicy,
  type SignUpScreeningPeer,
} from "../../channels/http/http.better-auth-hooks.channel.ts";
import { OAuthProfileEmailChannel } from "../../channels/http/http.oauth-profile-email.channel.ts";

const GITHUB_FACTS: SignUpProviderFacts = {
  githubAccountCreatedAt: Date.UTC(2023, 11, 4),
  githubPublicRepos: 10,
};

function screeningPolicy() {
  return {
    screenSignUp: vi.fn<OrganizationApi["screenSignUp"]>(async ({ door }) => ({
      outcome: "screened",
      screening: {
        screeningId: "screening_1",
        door,
        decision: "allow",
        decidedBy: "score",
        signalIds: [],
        underReview: false,
        allowed: true,
      },
    })),
    linkSignUpScreening: vi.fn<OrganizationApi["linkSignUpScreening"]>(async () => undefined),
    linkSignUpAccount: vi.fn<OrganizationApi["linkSignUpAccount"]>(async () => undefined),
  };
}

/** The peer the after hook receives, over the mocks a test asserts on. */
function screeningPeer(screening: ReturnType<typeof screeningPolicy>) {
  return createApiFixture<SignUpScreeningPeer>({ ...screening }, "SignUpScreeningPeer");
}

function userCreateBefore({
  verdict,
  governingConnections = [],
}: {
  verdict: SignUpVerdict;
  governingConnections?: readonly { connectionId: string; methodId: string }[];
}) {
  const checkSignUp = vi.fn(async () => verdict);
  const recordSignUpRefusal = vi.fn<OrganizationApi["recordSignUpRefusal"]>(async () => undefined);
  const findGoverningConnections = vi.fn(async () => governingConnections);
  const screening = screeningPolicy();
  const before = createBeforeUserCreateHook({
    // The before hook links nothing: an account-link call here throws by name.
    policy: createApiFixture<SignUpPolicy>(
      { checkSignUp, recordSignUpRefusal, screenSignUp: screening.screenSignUp },
      "SignUpPolicy",
    ),
    findGoverningConnections,
    request: {
      findProviderFacts: () => GITHUB_FACTS,
      noteScreening: () => undefined,
      findScreening: () => undefined,
    },
  });

  const create = (email: string, extra: Record<string, unknown> = {}) =>
    Reflect.apply(before, null, [{ email, name: "Sam", ...extra }, null]);
  /** The same write, from the Better Auth route that made it. */
  const createAt = (email: string, context: { path: string; params?: Record<string, string> }) =>
    Reflect.apply(before, null, [{ email, name: "Sam" }, context]);

  return {
    create,
    createAt,
    checkSignUp,
    recordSignUpRefusal,
    findGoverningConnections,
    screenSignUp: screening.screenSignUp,
  };
}

const REFUSED: SignUpVerdict = { allowed: false, reason: "invite_only" };
const ADMITTED: SignUpVerdict = { allowed: true, via: "invitation" };

describe("user.create.before", () => {
  describe("when the sign-up policy refuses the address", () => {
    /** @scenario "An identity provider sign-in for an uninvited address creates no account" */
    it("refuses with the restricted code the sign-in error page renders", async () => {
      const { create, checkSignUp } = userCreateBefore({ verdict: REFUSED });

      await expect(create("stranger@example.com")).rejects.toMatchObject({
        body: { code: "auth_sign_up_restricted" },
      });
      expect(checkSignUp).toHaveBeenCalledWith({ email: "stranger@example.com" });
    });

    /** @scenario "A refusal that stands is one Refused line, recorded after the door's final decision" */
    it("records the refusal once, with the door it came through", async () => {
      const { createAt, recordSignUpRefusal } = userCreateBefore({ verdict: REFUSED });

      await expect(
        createAt("stranger@example.com", { path: "/callback/:id", params: { id: "google" } }),
      ).rejects.toMatchObject({ body: { code: "auth_sign_up_restricted" } });

      expect(recordSignUpRefusal).toHaveBeenCalledTimes(1);
      expect(recordSignUpRefusal).toHaveBeenCalledWith({
        email: "stranger@example.com",
        door: "google",
        verdict: REFUSED,
      });
    });

    /** @scenario "The social and SSO doors do not screen an address the sign-up policy refused" */
    it("asks no screening", async () => {
      const { create, screenSignUp } = userCreateBefore({ verdict: REFUSED });

      await expect(create("stranger@example.com")).rejects.toMatchObject({
        body: { code: "auth_sign_up_restricted" },
      });
      expect(screenSignUp).not.toHaveBeenCalled();
    });
  });

  describe("when the sign-up policy refuses the address as a disposable one", () => {
    /** @scenario "A first sign-in through an identity provider from a disposable address creates no account" */
    it("refuses with the disposable code the sign-in error page renders", async () => {
      const { create } = userCreateBefore({
        verdict: { allowed: false, reason: "disposable_email" },
      });

      await expect(create("sam@mailinator.com")).rejects.toMatchObject({
        body: { code: "auth_sign_up_disposable_email" },
      });
    });

    it("refuses a banned domain with the same disposable code, so the words give nothing away", async () => {
      const { create } = userCreateBefore({
        verdict: { allowed: false, reason: "banned_domain" },
      });

      await expect(create("sam@banned.example")).rejects.toMatchObject({
        body: { code: "auth_sign_up_disposable_email" },
      });
    });
  });

  describe("when the request names the door it came through", () => {
    it.each([
      ["Google's callback", { path: "/callback/:id", params: { id: "google" } }, "google"],
      ["GitHub's callback", { path: "/callback/:id", params: { id: "github" } }, "github"],
      [
        "a connection's callback",
        { path: "/sso/callback/:providerId", params: { providerId: "ssoc_acme" } },
        "sso",
      ],
      [
        "another provider's callback",
        { path: "/oauth2/callback/:providerId", params: { providerId: "okta" } },
        "social",
      ],
    ] as const)(
      "asks the policy with %s's door and names it to the screening",
      async (_, context, door) => {
        const { createAt, checkSignUp, screenSignUp } = userCreateBefore({ verdict: ADMITTED });

        await expect(createAt("sam@acme.io", context)).resolves.toBeUndefined();

        expect(checkSignUp).toHaveBeenCalledWith({ email: "sam@acme.io" });
        const provider = door === "social" ? undefined : door;
        expect(screenSignUp.mock.calls[0]?.[0]?.provider).toBe(provider);
      },
    );
  });

  describe("when an organization's own connection governs the address", () => {
    /** @scenario "An address an organization's own SSO connection governs is not restricted" */
    it("creates the account even though the policy refuses the address", async () => {
      const { create, checkSignUp } = userCreateBefore({
        verdict: REFUSED,
        governingConnections: [{ connectionId: "ssoc_acme", methodId: "ssoc_acme" }],
      });

      await expect(create("sam@acme.com")).resolves.toBeUndefined();
      expect(checkSignUp).toHaveBeenCalled();
    });

    /** @scenario "A refusal an organisation's own SSO connection overrides leaves no Refused line" */
    it("records no refusal, since the sign-up goes through", async () => {
      const { create, checkSignUp, recordSignUpRefusal } = userCreateBefore({
        verdict: REFUSED,
        governingConnections: [{ connectionId: "ssoc_acme", methodId: "ssoc_acme" }],
      });

      await expect(create("sam@acme.example")).resolves.toBeUndefined();
      // Asked without a door, the policy records nothing itself.
      expect(checkSignUp).toHaveBeenCalledWith({ email: "sam@acme.example" });
      expect(recordSignUpRefusal).not.toHaveBeenCalled();
    });
  });

  describe("when the policy admits the address", () => {
    /** @scenario "The social and SSO doors screen in the user-create hook with the name and provider facts" */
    it("screens the address once on the social door with the name and the provider's facts", async () => {
      const { create, screenSignUp } = userCreateBefore({ verdict: ADMITTED });

      await expect(create("sam@acme.io", { name: "Sam Jones" })).resolves.toBeUndefined();

      expect(screenSignUp).toHaveBeenCalledTimes(1);
      expect(screenSignUp).toHaveBeenCalledWith({
        email: "sam@acme.io",
        door: "social",
        name: "Sam Jones",
        providerFacts: GITHUB_FACTS,
      });
    });

    it("creates the account without asking which connection governs it", async () => {
      const { create, findGoverningConnections } = userCreateBefore({ verdict: ADMITTED });

      await expect(create("sam@acme.com")).resolves.toBeUndefined();
      expect(findGoverningConnections).not.toHaveBeenCalled();
    });
  });

  describe("when the screening refuses the address", () => {
    const refusing = (screenSignUp: ReturnType<typeof screeningPolicy>["screenSignUp"]) =>
      screenSignUp.mockResolvedValueOnce({
        outcome: "screened",
        screening: {
          screeningId: "screening_1",
          door: "social",
          decision: "refuse",
          decidedBy: "model",
          signalIds: [],
          underReview: false,
          allowed: false,
        },
      });

    /** @scenario "Google, GitHub and SSO sign-ups the screening refuses create no account" */
    it("refuses with the closed code the sign-in error page renders", async () => {
      const { create, screenSignUp } = userCreateBefore({ verdict: ADMITTED });
      refusing(screenSignUp);

      await expect(create("xkqzvbtw@gmail.com")).rejects.toMatchObject({
        body: { code: "auth_sign_up_closed", message: "auth_sign_up_closed" },
      });
    });

    /** @scenario "A sign-up an organization's own connection vouches for is let in, not refused" */
    it("lets an address its organization's own connection governs in", async () => {
      const { create, screenSignUp, findGoverningConnections } = userCreateBefore({
        verdict: ADMITTED,
        governingConnections: [{ connectionId: "ssoc_acme", methodId: "ssoc_acme" }],
      });
      refusing(screenSignUp);

      await expect(create("kim@acme.example")).resolves.toBeUndefined();
      expect(findGoverningConnections).toHaveBeenCalledWith({ email: "kim@acme.example" });
    });
  });

  describe("when the account being created is deactivated", () => {
    it("blocks it before the policy is asked", async () => {
      const { create, checkSignUp } = userCreateBefore({ verdict: ADMITTED });

      await expect(create("sam@acme.com", { deactivatedAt: new Date(0) })).resolves.toBe(false);
      expect(checkSignUp).not.toHaveBeenCalled();
    });
  });
});

describe("user.create.after", () => {
  /** @scenario "The social and SSO doors screen in the user-create hook with the name and provider facts" */
  it("links the account to the screening the before hook made in the same request, screening once", async () => {
    const screening = screeningPolicy();
    const slot = OAuthProfileEmailChannel.create();
    const provider = slot.capturing({ mapProfileToUser: async () => ({}) });
    const before = createBeforeUserCreateHook({
      policy: createApiFixture<SignUpPolicy>(
        {
          checkSignUp: async () => ADMITTED,
          recordSignUpRefusal: async () => undefined,
          screenSignUp: screening.screenSignUp,
        },
        "SignUpPolicy",
      ),
      findGoverningConnections: async () => [],
      request: slot,
    });

    await slot.runWithScope(async () => {
      await provider.mapProfileToUser({
        email: "sam@acme.io",
        created_at: "2023-12-04T00:00:00Z",
        public_repos: 10,
      });
      await Reflect.apply(before, null, [{ email: "sam@acme.io", name: "Sam Jones" }, null]);
      await linkCreatedUserScreening({
        policy: screeningPeer(screening),
        user: { id: "user_sam", email: "sam@acme.io", name: "Sam Jones" },
        request: slot,
      });
    });

    expect(screening.screenSignUp).toHaveBeenCalledTimes(1);
    expect(screening.screenSignUp).toHaveBeenCalledWith({
      email: "sam@acme.io",
      door: "social",
      name: "Sam Jones",
      providerFacts: GITHUB_FACTS,
    });
    expect(screening.linkSignUpScreening).toHaveBeenCalledWith({
      screeningId: "screening_1",
      userId: "user_sam",
    });
    expect(screening.linkSignUpAccount).toHaveBeenCalledTimes(1);
    expect(screening.linkSignUpAccount).toHaveBeenCalledWith({
      userId: "user_sam",
      email: "sam@acme.io",
    });
  });

  it("links the account but no screening, and screens no second time, when the before hook's screening failed", async () => {
    const screening = screeningPolicy();
    const slot = OAuthProfileEmailChannel.create();

    await slot.runWithScope(async () => {
      slot.noteScreening({ outcome: "failed" });
      await linkCreatedUserScreening({
        policy: screeningPeer(screening),
        user: { id: "user_sam", email: "sam@acme.io" },
        request: slot,
      });
    });

    expect(screening.screenSignUp).not.toHaveBeenCalled();
    expect(screening.linkSignUpScreening).not.toHaveBeenCalled();
    expect(screening.linkSignUpAccount).toHaveBeenCalledTimes(1);
    expect(screening.linkSignUpAccount).toHaveBeenCalledWith({
      userId: "user_sam",
      email: "sam@acme.io",
    });
  });

  it("links the account to its address's card when screening is off", async () => {
    const screening = screeningPolicy();
    screening.screenSignUp.mockResolvedValue({ outcome: "off" });

    await linkCreatedUserScreening({
      policy: screeningPeer(screening),
      user: { id: "user_sam", email: "sam@acme.io" },
      request: OAuthProfileEmailChannel.create(),
    });

    expect(screening.linkSignUpScreening).not.toHaveBeenCalled();
    expect(screening.linkSignUpAccount).toHaveBeenCalledTimes(1);
    expect(screening.linkSignUpAccount).toHaveBeenCalledWith({
      userId: "user_sam",
      email: "sam@acme.io",
    });
  });

  it("outside a request, finds the screening again by its address and links it", async () => {
    const screening = screeningPolicy();

    await linkCreatedUserScreening({
      policy: screeningPeer(screening),
      user: { id: "user_sam", email: "sam@acme.io", name: "Sam Jones" },
      request: OAuthProfileEmailChannel.create(),
    });

    expect(screening.screenSignUp).toHaveBeenCalledWith({
      email: "sam@acme.io",
      door: "social",
      name: "Sam Jones",
    });
    expect(screening.linkSignUpScreening).toHaveBeenCalledWith({
      screeningId: "screening_1",
      userId: "user_sam",
    });
  });
});
