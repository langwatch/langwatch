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
import { describe, expect, it, vi } from "vitest";

import {
  createBeforeUserCreateHook,
  linkCreatedUserScreening,
} from "../../channels/http/http.better-auth-hooks.channel.ts";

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
  };
}

function userCreateBefore({
  verdict,
  governingConnections = [],
}: {
  verdict: SignUpVerdict;
  governingConnections?: readonly { connectionId: string; methodId: string }[];
}) {
  const checkSignUp = vi.fn(async () => verdict);
  const findGoverningConnections = vi.fn(async () => governingConnections);
  const screening = screeningPolicy();
  const before = createBeforeUserCreateHook({
    policy: { checkSignUp, ...screening },
    findGoverningConnections,
    providerFacts: () => GITHUB_FACTS,
  });

  const create = (email: string, extra: Record<string, unknown> = {}) =>
    Reflect.apply(before, null, [{ email, name: "Sam", ...extra }, null]);

  return { create, checkSignUp, findGoverningConnections, screenSignUp: screening.screenSignUp };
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

  describe("when the account being created is deactivated", () => {
    it("blocks it before the policy is asked", async () => {
      const { create, checkSignUp } = userCreateBefore({ verdict: ADMITTED });

      await expect(create("sam@acme.com", { deactivatedAt: new Date(0) })).resolves.toBe(false);
      expect(checkSignUp).not.toHaveBeenCalled();
    });
  });
});

describe("user.create.after", () => {
  it("links the account it wrote to the screening the before hook made", async () => {
    const screening = screeningPolicy();

    await linkCreatedUserScreening({
      policy: screening,
      user: { id: "user_sam", email: "sam@acme.io", name: "Sam Jones" },
      providerFacts: () => GITHUB_FACTS,
    });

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
  });
});
