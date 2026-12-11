import type { AuthApi } from "@langwatch/auth-contract";
import {
  type AdoptionKeep,
  type AdoptionRetirement,
  type IdentityApi,
  SsoSignInRefusedError,
  type SsoAssertionApi,
} from "@langwatch/identity-contract";
/**
 * The single sign-on door: `POST /api/auth/sign-in/sso` is mounted at all, and
 * what identity's assertion gate makes of a verified assertion on the way to a
 * session (ADR-117 §5).
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import { usersOverMemory } from "@langwatch/user-process/testing";
import { describe, expect, it, vi } from "vitest";

import { resolveSsoUser } from "../../channels/http/http.better-auth.channel.ts";
import { MemoryAuthDatabase } from "../../repositories/memory/memory.auth.database.ts";
import {
  betterAuthTransportFor,
  browserSessionsOver,
  seedLiveSession,
} from "./better-auth-transport.test-helpers.ts";

const signInThroughSso = async (body: Record<string, unknown>) => {
  const response = await betterAuthTransportFor().handler(
    new Request("https://app.langwatch.test/api/auth/sign-in/sso", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return { status: response.status, body: (await response.json()) as { message?: string } };
};

/** The shape the plugin hands a resolver, with only the fields read here. */
const assertionOf = (email: string) =>
  ({
    protocol: "oidc",
    providerId: "connection_1",
    accountKey: { issuer: "https://idp.acme.test", accountId: "subject-1" },
    providerUser: { email, emailVerified: true, name: "A Person" },
    providerReference: {
      providerId: "connection_1",
      source: { type: "configured" },
      authenticationConfigurationFingerprint: "fingerprint",
    },
    providerClaims: {},
    verifiedIdTokenClaims: {},
  }) as Parameters<typeof resolveSsoUser>[0]["input"];

/** Nobody to adopt and no session to end: a resolution that confirms nothing asks neither. */
const untouched = () => ({
  users: createApiFixture<Pick<UserApi, "adoptByFederatedSignIn" | "markEmailConfirmed">>(
    {},
    "UserApi",
  ),
  sessions: createApiFixture<Pick<AuthApi, "revokeAllBrowserSessions">>({}, "AuthApi"),
  identity: createApiFixture<
    Pick<IdentityApi, "retireWaysInAfterAdoption" | "verifyProvedAddressAfterAdoption">
  >({}, "IdentityApi"),
});

/**
 * A stranger's unconfirmed account on the owner's address, in the real user module, with a live
 * session in auth's store ended by auth's own revocation.
 */
async function preRegisteredAccount({
  email,
  retired = async () => ({ retired: 0, complete: true }),
}: {
  email: string;
  /** identity's retirement of the adopted ways in: its answer, or a throw. */
  retired?: () => Promise<AdoptionRetirement>;
}) {
  const userModule = usersOverMemory();
  const { id: userId } = await userModule.users.registerCredentialAccount({
    name: null,
    email,
    password: "set before the proof",
    addressConfirmed: false,
  });
  userModule.signInMethods.addPasskey({ userId });
  userModule.signInMethods.linkProvider({ userId, provider: "github" });
  const memory = MemoryAuthDatabase.create();
  seedLiveSession({ memory, userId });
  const sessions = browserSessionsOver({ memory });
  const standing = async () => ({
    confirmed: (await userModule.users.findById({ id: userId }))?.emailVerified,
    links: (await userModule.users.listLinkedAccounts({ userId })).map((link) => link.provider),
    passkeys: userModule.signInMethods.passkeyCount({ userId }),
    sessions: memory.db.Session.filter((session) => session.userId === userId).length,
  });
  const retirements: { keep: AdoptionKeep; standing: Awaited<ReturnType<typeof standing>> }[] = [];
  const verified: Awaited<ReturnType<typeof standing>>[] = [];
  const identity = createApiFixture<
    Pick<IdentityApi, "retireWaysInAfterAdoption" | "verifyProvedAddressAfterAdoption">
  >({
    retireWaysInAfterAdoption: async (input) => {
      retirements.push({ keep: input.keep, standing: await standing() });
      // A session a way identity still served opened after the first ending.
      seedLiveSession({ memory, userId: input.userId });
      return retired();
    },
    verifyProvedAddressAfterAdoption: async () => {
      verified.push(await standing());
    },
  });
  return {
    userId,
    users: userModule.users,
    signInMethods: userModule.signInMethods,
    sessions,
    identity,
    retirements,
    verified,
    standing,
  };
}

const linkConfirming = (userId: string) =>
  createApiFixture<SsoAssertionApi>({
    decide: async () => ({ action: "continue" }),
    resolveUser: async () => ({
      action: "link",
      userId,
      profile: "preserve",
      confirmAddress: true,
    }),
  });

describe("given the single sign-on plugin this deployment mounts", () => {
  it("answers the sign-in door rather than 404, and names what it still needs", async () => {
    const { status, body } = await signInThroughSso({ callbackURL: "/" });

    expect(status).toBe(400);
    expect(body.message).toBe("email, organizationSlug, domain or providerId is required");
  });

  it("finds no connection for a domain nobody registered", async () => {
    const { status, body } = await signInThroughSso({
      email: "person@nobody.test",
      callbackURL: "/",
    });

    expect(status).toBe(404);
    expect(body.message).toBe("No provider found for the issuer");
  });
});

describe("given identity decides whether an assertion may become a session", () => {
  it("lets an admitted assertion through to the user identity resolves", async () => {
    const assertions = createApiFixture<SsoAssertionApi>({
      decide: async () => ({ action: "continue" }),
      resolveUser: async () => ({ action: "link", userId: "user_1", profile: "preserve" }),
    });

    await expect(
      resolveSsoUser({
        assertions,
        input: assertionOf("person@acme.test"),
        ...untouched(),
      }),
    ).resolves.toEqual({ action: "link", userId: "user_1", profile: "preserve" });
  });

  /** @scenario "A verified domain's identity provider links an unconfirmed password account" */
  /** @scenario "An SSO link that confirms an unconfirmed account removes every other way in before the link is written" */
  it("ends the account's sessions and adopts it before the library writes the link", async () => {
    const account = await preRegisteredAccount({ email: "person@acme.test" });

    await expect(
      resolveSsoUser({
        assertions: linkConfirming(account.userId),
        input: assertionOf("person@acme.test"),
        users: account.users,
        sessions: account.sessions,
        identity: account.identity,
      }),
    ).resolves.toEqual({ action: "link", userId: account.userId, profile: "preserve" });

    // The link and its session are the library's next writes, so nothing is left at all yet.
    expect(await account.standing()).toEqual({
      confirmed: true,
      links: [],
      passkeys: 0,
      sessions: 0,
    });
  });

  /** @scenario "An SSO link to an account already confirmed records the email verified fact" */
  it("links an account confirmed before the adoption and records exactly one email verified fact", async () => {
    const account = await preRegisteredAccount({ email: "person@acme.test" });
    account.signInMethods.confirmAddressAsIdentity({ userId: account.userId });
    const markEmailConfirmed = vi.spyOn(account.users, "markEmailConfirmed");

    await expect(
      resolveSsoUser({
        assertions: linkConfirming(account.userId),
        input: assertionOf("person@acme.test"),
        users: account.users,
        sessions: account.sessions,
        identity: account.identity,
      }),
    ).resolves.toEqual({ action: "link", userId: account.userId, profile: "preserve" });

    expect({
      asked: markEmailConfirmed.mock.calls,
      facts: await account.signInMethods.emailVerifiedFactKeys({ userId: account.userId }),
    }).toEqual({
      asked: [[{ userId: account.userId, email: "person@acme.test" }]],
      facts: [`${account.userId}:email_verified`],
    });
  });

  it("refuses the sign-in and confirms nothing when ending the sessions fails", async () => {
    const account = await preRegisteredAccount({ email: "person@acme.test" });
    const sessions = createApiFixture<Pick<AuthApi, "revokeAllBrowserSessions">>({
      revokeAllBrowserSessions: async () => {
        throw new Error("the session store is unavailable");
      },
    });

    await expect(
      resolveSsoUser({
        assertions: linkConfirming(account.userId),
        input: assertionOf("person@acme.test"),
        users: account.users,
        sessions,
        identity: account.identity,
      }),
    ).rejects.toThrow("the session store is unavailable");

    expect(await account.standing()).toEqual({
      confirmed: false,
      links: ["credential", "github"],
      passkeys: 1,
      sessions: 1,
    });
  });

  /** @scenario "An SSO link that adopts an account identity has taken on confirms the address only once identity retired what the adoption removed" */
  it("asks identity after the adoption, before the link is written, ends the sessions again and only then confirms", async () => {
    const account = await preRegisteredAccount({
      email: "person@acme.test",
      retired: async () => ({ retired: 1, complete: true }),
    });

    await resolveSsoUser({
      assertions: linkConfirming(account.userId),
      input: assertionOf("person@acme.test"),
      users: account.users,
      sessions: account.sessions,
      identity: account.identity,
    });

    expect({
      retirements: account.retirements,
      verified: account.verified,
      after: await account.standing(),
    }).toEqual({
      retirements: [
        {
          keep: { kind: "link", providerId: "connection_1", providerAccountId: "subject-1" },
          standing: { confirmed: false, links: [], passkeys: 0, sessions: 0 },
        },
      ],
      // identity verifies last: after the second ending, before user confirms.
      verified: [{ confirmed: false, links: [], passkeys: 0, sessions: 0 }],
      after: { confirmed: true, links: [], passkeys: 0, sessions: 0 },
    });
  });

  /** @scenario "A proof whose second session ending fails ends the sessions on its retry" */
  it("ends the sessions again on the retry when the first run's second ending failed", async () => {
    const account = await preRegisteredAccount({ email: "person@acme.test" });
    let endings = 0;
    const sessions = createApiFixture<Pick<AuthApi, "revokeAllBrowserSessions">>({
      revokeAllBrowserSessions: async (input) => {
        endings += 1;
        if (endings === 2) throw new Error("the session store blinked");
        return account.sessions.revokeAllBrowserSessions(input);
      },
    });
    const signIn = () =>
      resolveSsoUser({
        assertions: linkConfirming(account.userId),
        input: assertionOf("person@acme.test"),
        users: account.users,
        sessions,
        identity: account.identity,
      });

    await expect(signIn()).rejects.toThrow("the session store blinked");
    await signIn();

    expect(await account.standing()).toEqual({
      confirmed: true,
      links: [],
      passkeys: 0,
      sessions: 0,
    });
  });

  /** @scenario "A proof whose ways in identity cannot retire leaves the account unconfirmed, and its retry finishes them" */
  it("refuses the sign-in and leaves the address unconfirmed when identity fails, and the retry finishes it", async () => {
    let calls = 0;
    const account = await preRegisteredAccount({
      email: "person@acme.test",
      retired: async () => {
        calls += 1;
        if (calls === 1) throw new Error("identity's store is unavailable");
        return { retired: 1, complete: true };
      },
    });
    const signIn = () =>
      resolveSsoUser({
        assertions: linkConfirming(account.userId),
        input: assertionOf("person@acme.test"),
        users: account.users,
        sessions: account.sessions,
        identity: account.identity,
      });

    await expect(signIn()).rejects.toThrow("identity's store is unavailable");
    const meanwhile = await account.standing();

    await expect(signIn()).resolves.toEqual({
      action: "link",
      userId: account.userId,
      profile: "preserve",
    });
    expect({
      confirmedMeanwhile: meanwhile.confirmed,
      asked: account.retirements.length,
      after: await account.standing(),
    }).toEqual({
      confirmedMeanwhile: false,
      asked: 2,
      after: { confirmed: true, links: [], passkeys: 0, sessions: 0 },
    });
  });

  /** @scenario "A proof whose ways in identity cannot retire leaves the account unconfirmed, and its retry finishes them" */
  it("lets the link be written but confirms nothing while identity leaves a way in only that link could replace", async () => {
    const account = await preRegisteredAccount({
      email: "person@acme.test",
      retired: async () => ({ retired: 0, complete: false }),
    });

    await expect(
      resolveSsoUser({
        assertions: linkConfirming(account.userId),
        input: assertionOf("person@acme.test"),
        users: account.users,
        sessions: account.sessions,
        identity: account.identity,
      }),
    ).resolves.toEqual({ action: "link", userId: account.userId, profile: "preserve" });

    expect({ confirmed: (await account.standing()).confirmed, verified: account.verified }).toEqual(
      {
        confirmed: false,
        verified: [],
      },
    );
  });

  it("asks with the subject the provider asserted, not the address alone", async () => {
    const decide = vi.fn(async () => ({ action: "continue" }) as const);
    const resolveUser = vi.fn(async () => ({ action: "continue" }) as const);

    await resolveSsoUser({
      assertions: createApiFixture<SsoAssertionApi>({ decide, resolveUser }),
      input: assertionOf("person@acme.test"),
      ...untouched(),
    });

    expect(decide).toHaveBeenCalledWith({
      providerId: "connection_1",
      accountId: "subject-1",
      email: "person@acme.test",
    });
    expect(resolveUser).toHaveBeenCalledWith({
      protocol: "oidc",
      providerId: "connection_1",
      accountKey: { issuer: "https://idp.acme.test", accountId: "subject-1" },
      email: "person@acme.test",
      emailVerified: true,
      emailVerification: "unasserted",
    });
  });

  /** @scenario "Microsoft Entra ID's xms_edov true links an unconfirmed password account" */
  it.each([
    [{ xms_edov: true }, "verified"],
    [{ xms_edov: false }, "unverified"],
    [{}, "unasserted"],
  ] as const)("reads Entra ID's %o as %s", async (claims, emailVerification) => {
    const resolveUser = vi.fn(async () => ({ action: "continue" }) as const);
    const entraIssuer = "https://login.microsoftonline.com/tenant-1/v2.0";

    await resolveSsoUser({
      assertions: createApiFixture<SsoAssertionApi>({
        decide: async () => ({ action: "continue" }),
        resolveUser,
      }),
      input: {
        ...assertionOf("person@acme.test"),
        accountKey: { issuer: entraIssuer, accountId: "subject-1" },
        providerUser: { email: "person@acme.test", emailVerified: false, name: "A Person" },
        verifiedIdTokenClaims: { iss: entraIssuer, ...claims },
      } as Parameters<typeof resolveSsoUser>[0]["input"],
      ...untouched(),
    });

    expect(resolveUser).toHaveBeenCalledWith(
      expect.objectContaining({ emailVerified: false, emailVerification }),
    );
  });

  it("returns a refusal as the plugin's own rejection, never throwing it", async () => {
    const error = new SsoSignInRefusedError("the connection is not accepting sign-in");
    const assertions = createApiFixture<SsoAssertionApi>({
      decide: async () => ({
        action: "reject",
        reason: "connection-not-accepting-sign-in",
        error,
      }),
    });

    await expect(
      resolveSsoUser({
        assertions,
        input: assertionOf("person@acme.test"),
        ...untouched(),
      }),
    ).resolves.toEqual({ action: "reject", code: error.code });
  });

  it("never asks which user a refused assertion belongs to", async () => {
    const resolveUser = vi.fn(async () => ({ action: "continue" }) as const);
    const assertions = createApiFixture<SsoAssertionApi>({
      decide: async () => ({
        action: "reject",
        reason: "domain-not-verified",
        error: new SsoSignInRefusedError("the connection has never proved the asserted domain"),
      }),
      resolveUser,
    });

    await resolveSsoUser({
      assertions,
      input: assertionOf("person@acme.test"),
      ...untouched(),
    });

    expect(resolveUser).not.toHaveBeenCalled();
  });
});
