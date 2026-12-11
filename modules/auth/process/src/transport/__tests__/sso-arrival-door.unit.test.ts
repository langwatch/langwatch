import type {
  SsoArrivalApi,
  SsoAuthenticationActivityApi,
  SsoMigrationAccountLinkDecision,
  SsoMigrationCallbackApi,
} from "@langwatch/identity-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
/**
 * A federated sign-in is asked of the connection it arrived through, on the
 * account hooks — the only two places a sign-in touches this process.
 *
 * @see specs/identity/sso-activation.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { UserNotFoundError } from "@langwatch/user-contract";
import { describe, expect, it, vi } from "vitest";

import type {
  BetterAuthAnnouncements,
  BetterAuthFederation,
} from "../../channels/better-auth.channel.ts";
import type {
  BetterAuthHookCollaborators,
  SsoDomainOrganizations,
  LinkProposals,
} from "../../channels/http/http.better-auth-hooks.channel.ts";
import {
  afterAccountCreate,
  afterAccountUpdate,
} from "../../channels/http/http.better-auth-hooks.channel.ts";
import type {
  BetterAuthHooksRepository,
  BetterAuthHookUser,
} from "../../repositories/better-auth-hooks.repository.ts";

const WORKER: BetterAuthHookUser = {
  id: "user_1",
  email: "dana@acme.com",
  name: "Dana",
  deactivatedAt: null,
  pendingSsoSetup: false,
  signupConfirmationPending: false,
  passwordResetRequiredAt: null,
  lastLoginAt: null,
  emailVerified: true,
};

function repoFor(user: Partial<BetterAuthHookUser> | null = {}): BetterAuthHooksRepository {
  return createApiFixture<BetterAuthHooksRepository>({
    getUserForHooks: async ({ userId }) => {
      if (user === null) throw new UserNotFoundError(userId);
      return { ...WORKER, ...user };
    },
    findFederatedAccountsForUser: async () => [],
  });
}

/** Only the arrival door is answered: every other collaborator refuses, which
 *  is what says the door is the one thing these two hooks ask. */
function collaboratorsFor(
  admit: SsoArrivalApi["admit"],
  record: SsoAuthenticationActivityApi["record"] = async () => undefined,
): BetterAuthHookCollaborators {
  return {
    users: createApiFixture<BetterAuthHookCollaborators["users"]>(),
    organizations: createApiFixture<SsoDomainOrganizations>({ findBySsoDomain: async () => null }),
    federation: createApiFixture<BetterAuthFederation>(),
    invites: createApiFixture<Pick<OrganizationApi, "applyPendingInvite">>(),
    announcements: createApiFixture<BetterAuthAnnouncements>(),
    arrivals: createApiFixture<SsoArrivalApi>({ admit }),
    ssoActivity: createApiFixture<SsoAuthenticationActivityApi>({ record }),
    linkProposals: createApiFixture<LinkProposals>(),
    ssoMigration: createApiFixture<SsoMigrationCallbackApi>({
      decideAccountLink: async () => ({ kind: "not_migrating" }),
    }),
  };
}

const OKTA_ACCOUNT = { userId: "user_1", providerId: "conn_okta", accountId: "okta|dana" };

describe("a sign-in that creates an account through an identity provider", () => {
  it("asks the connection that provider names whether the person is admitted", async () => {
    const admit = vi.fn().mockResolvedValue(undefined);

    await afterAccountCreate({
      repo: repoFor(),
      account: OKTA_ACCOUNT,
      assertedEmail: "Dana@acme.com",
      collaborators: collaboratorsFor(admit),
    });

    expect(admit).toHaveBeenCalledWith({
      user: { id: "user_1", email: "dana@acme.com", name: "Dana" },
      connectionId: "conn_okta",
      domain: "acme.com",
      account: { providerId: "conn_okta", accountId: "okta|dana" },
      assertedEmail: "Dana@acme.com",
    });
  });

  it("records the sign-in against the connection that provider names", async () => {
    const record = vi.fn().mockResolvedValue(undefined);

    await afterAccountCreate({
      repo: repoFor(),
      account: OKTA_ACCOUNT,
      assertedEmail: null,
      collaborators: collaboratorsFor(async () => undefined, record),
    });

    expect(record).toHaveBeenCalledWith({
      connectionId: "conn_okta",
      userId: "user_1",
      providerAccountId: "okta|dana",
    });
  });

  it("names a person who has no name at all as the empty string", async () => {
    const admit = vi.fn().mockResolvedValue(undefined);

    await afterAccountCreate({
      repo: repoFor({ name: null }),
      account: OKTA_ACCOUNT,
      assertedEmail: null,
      collaborators: collaboratorsFor(admit),
    });

    expect(admit).toHaveBeenCalledWith(
      expect.objectContaining({ user: expect.objectContaining({ name: "" }) }),
    );
  });

  it("asks nobody for a password account, which no connection ever admits", async () => {
    const admit = vi.fn().mockResolvedValue(undefined);

    await afterAccountCreate({
      repo: repoFor(),
      account: { ...OKTA_ACCOUNT, providerId: "credential" },
      assertedEmail: null,
      collaborators: collaboratorsFor(admit),
    });

    expect(admit).not.toHaveBeenCalled();
  });

  it("asks nobody when the address carries no domain to decide on", async () => {
    const admit = vi.fn().mockResolvedValue(undefined);

    await afterAccountCreate({
      repo: repoFor({ email: "dana" }),
      account: OKTA_ACCOUNT,
      assertedEmail: null,
      collaborators: collaboratorsFor(admit),
    });

    expect(admit).not.toHaveBeenCalled();
  });

  it("keeps the sign-in when the arrival door itself fails", async () => {
    const repo = repoFor();
    const admit = vi.fn().mockRejectedValue(new Error("identity is down"));

    await expect(
      afterAccountCreate({
        repo,
        account: OKTA_ACCOUNT,
        assertedEmail: null,
        collaborators: collaboratorsFor(admit),
      }),
    ).resolves.toBeUndefined();
  });
});

describe("a returning sign-in, which creates no account row", () => {
  it("asks the connection again although nothing about the person is pending", async () => {
    const admit = vi.fn().mockResolvedValue(undefined);

    await afterAccountUpdate({
      findGoverningConnections: async () => [],
      repo: repoFor({ pendingSsoSetup: false }),
      account: OKTA_ACCOUNT,
      assertedEmail: "dana@acme.com",
      collaborators: collaboratorsFor(admit),
    });

    expect(admit).toHaveBeenCalledWith({
      user: { id: "user_1", email: "dana@acme.com", name: "Dana" },
      connectionId: "conn_okta",
      domain: "acme.com",
      account: { providerId: "conn_okta", accountId: "okta|dana" },
      assertedEmail: "dana@acme.com",
    });
  });

  /** @scenario "An SSO sign-in confirms only the address its provider asserted in that sign-in" */
  it("hands the arrival the address the provider asserted, beside the one the account holds now", async () => {
    const admit = vi.fn().mockResolvedValue(undefined);

    await afterAccountUpdate({
      findGoverningConnections: async () => [],
      repo: repoFor({ email: "bea@acme.com", emailVerified: false }),
      account: OKTA_ACCOUNT,
      assertedEmail: "dana@acme.com",
      collaborators: collaboratorsFor(admit),
    });

    expect(admit).toHaveBeenCalledWith(
      expect.objectContaining({
        user: expect.objectContaining({ email: "bea@acme.com" }),
        assertedEmail: "dana@acme.com",
      }),
    );
  });

  it("asks nobody when the sign-in names no person this process holds", async () => {
    const admit = vi.fn().mockResolvedValue(undefined);

    await afterAccountUpdate({
      findGoverningConnections: async () => [],
      repo: repoFor(null),
      account: OKTA_ACCOUNT,
      assertedEmail: null,
      collaborators: collaboratorsFor(admit),
    });

    expect(admit).not.toHaveBeenCalled();
  });
});

/** The pair's two sides are two providers for one person, so the connection
 *  the arrival names is the cutover's answer rather than the provider's id. */
function collaboratorsDeciding({
  admit,
  decision,
}: {
  admit: SsoArrivalApi["admit"];
  decision: SsoMigrationAccountLinkDecision;
}): BetterAuthHookCollaborators {
  return {
    ...collaboratorsFor(admit),
    ssoMigration: createApiFixture<SsoMigrationCallbackApi>({
      decideAccountLink: async () => decision,
    }),
  };
}

describe("a sign-in that arrives while its organization is cutting over", () => {
  it("admits into the connection the cutover names, not the provider that arrived", async () => {
    const admit = vi.fn().mockResolvedValue(undefined);

    await afterAccountUpdate({
      findGoverningConnections: async () => [],
      repo: repoFor(),
      account: OKTA_ACCOUNT,
      assertedEmail: null,
      collaborators: collaboratorsDeciding({
        admit,
        decision: { kind: "allow_replacement_pair", arrivalConnectionId: "conn_direct" },
      }),
    });

    expect(admit).toHaveBeenCalledWith(expect.objectContaining({ connectionId: "conn_direct" }));
  });

  it("admits nobody through a legacy callback the cutover has retired", async () => {
    const admit = vi.fn().mockResolvedValue(undefined);

    await afterAccountCreate({
      repo: repoFor(),
      account: OKTA_ACCOUNT,
      assertedEmail: null,
      collaborators: collaboratorsDeciding({
        admit,
        decision: { kind: "reject", code: "SSO_LEGACY_AUTH_RETIRED" },
      }),
    });

    expect(admit).not.toHaveBeenCalled();
  });
});
