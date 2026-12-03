import type { AuthApi } from "@langwatch/auth-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { fromDate, toDate, type Instant } from "@langwatch/time";
import {
  USER_AVATAR_MAX_BYTES,
  UserSuspendedError,
  type UserFullProfile,
  type UserProfile,
} from "@langwatch/user-contract";
import { describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

import type {
  UserDeactivationOutcome,
  UserRepository,
} from "../../repositories/user.repository.ts";
import type { UserAvatarStorage } from "../user-avatar-object.service.ts";
import { UserLifecycleNoticeService } from "../user-lifecycle-notice.service.ts";
import { UserService } from "../user.service.ts";

/** No platform operators, and user's facts sent nowhere. */
function lifecyclePeers() {
  const lifecycle = UserLifecycleNoticeService.create();
  lifecycle.connect({
    recordUserDeactivated: { send: async () => undefined, sendBatch: async () => undefined },
    recordUserReactivated: { send: async () => undefined, sendBatch: async () => undefined },
    recordUserRegistered: { send: async () => undefined },
    recordUserCreated: { send: async () => undefined, sendBatch: async () => undefined },
    recordUserErased: { send: async () => undefined },
  });

  return {
    platformOperators: createApiFixture<AuthzApi>({ listPlatformOperators: async () => [] }),
    lifecycle,
  };
}

const user: UserFullProfile = {
  id: "user-1",
  name: "Ada",
  email: "ada@example.com",
  emailVerified: true,
  image: null,
  pendingSsoSetup: false,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  lastLoginAt: null,
  deactivatedAt: null,
  lastHomePath: null,
  tracesExplorerTourDismissedAt: null,
};

/** The issuer this deployment stores every credential account row under. */
const ISSUER = "credential";
const NOW = fromDate(new Date(42));

class StubRepository implements UserRepository {
  countUsage = vi.fn(async () => ({ emailDomains: {} }));
  countUsageAmong = vi.fn(async () => ({ emailDomains: {} }));
  findSignedInSince = vi.fn(async () => []);
  hasAccountOnDomain = vi.fn(async () => false);
  findCreatedSince = vi.fn(async (): Promise<UserProfile[]> => []);
  findAccountsOnDomain = vi.fn(async () => []);
  hasAnyAccount = vi.fn(async () => true);
  findFirstCreatedId = vi.fn(async (): Promise<string | null> => user.id);
  findBackfillPage = vi.fn(async () => []);
  findMixedCaseAddressPage = vi.fn(async () => []);
  replaceAddress = vi.fn(async () => "replaced" as const);
  findProfiles = vi.fn(async () => [user]);
  findById = vi.fn(async (): Promise<UserFullProfile | null> => user);
  searchProfiles = vi.fn(async (): Promise<UserFullProfile[]> => []);
  findByEmail = vi.fn(async (): Promise<UserFullProfile[]> => [user]);
  findByEmailAnyCase = vi.fn(async (): Promise<UserFullProfile[]> => []);
  create = vi.fn(async () => user);
  appendCreatedFact = vi.fn(async () => undefined);
  updateProfile = vi.fn(async () => user);
  findAccountInfo = vi.fn(async () => ({ createdAt: user.createdAt }));
  createCredentialUser = vi.fn(async () => ({
    id: user.id,
    accountId: "acc_1",
    accountCreatedAtMs: 0,
  }));
  createPasskeyUser = vi.fn(async () => ({ id: user.id }));
  hasPassword = vi.fn(async () => true);
  findPasswordHolders = vi.fn(async () => []);
  markPasswordResetRequired = vi.fn(async () => 0);
  setFirstPassword = vi.fn(async () => "set" as const);
  adoptUnconfirmed = vi.fn(async () => "adopted" as const);
  findPasskeyNudgeStatus = vi.fn(async () => ({
    hasPasskey: false,
    twoStepEnabled: false,
    dismissedAt: null,
    accountCreatedAt: new Date(0),
  }));
  setPasskeyNudgeDismissedAt = vi.fn(async () => undefined);
  findJoinOfferDismissedDomains = vi.fn(async (): Promise<string[]> => ["acme.com"]);
  addJoinOfferDismissedDomain = vi.fn(async () => undefined);
  getLangyCodeAccessPreference = vi.fn(async () => ({ preference: null }));
  setLangyCodeAccessPreference = vi.fn(async () => undefined);
  findTraceExplorerTourPreference = vi.fn(async () => ({
    dismissed: false,
    dismissedAt: null,
  }));
  setTraceExplorerTourDismissedAt = vi.fn(
    async ({ dismissedAt }: { id: string; dismissedAt: Instant }) => ({
      dismissed: true,
      dismissedAt: toDate(dismissedAt),
    }),
  );
  findNotificationPreferences = vi.fn(async () => ({}));
  setNotificationPreference = vi.fn(async () => undefined);
  setLastLoginAt = vi.fn(async () => undefined);
  findLastHomePath = vi.fn(async () => null);
  setLastHomePath = vi.fn(async () => undefined);
  readClock = vi.fn(async () => NOW);
  setDeactivatedAt = vi.fn(async () => user);
  holdForSuspension = vi.fn(async () => undefined);
  releaseSuspensionHold = vi.fn(async () => undefined);
  isSuspensionHeld = vi.fn(async () => false);
  reactivateUnlessHeld = vi.fn(async (): Promise<UserProfile> => user);
  deactivateWhileOthersActive = vi.fn(async (): Promise<UserDeactivationOutcome> => ({
    outcome: "deactivated",
    user,
  }));
  setAvatar = vi.fn(
    async (_input: { id: string; image: string | null }): Promise<void> => undefined,
  );
}

class StubAvatarStorage implements UserAvatarStorage {
  store = vi.fn(async () => ({ id: "object-1" }));
}

const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function createService({
  auth = createApiFixture<AuthApi>({}),
  personalProjectId = "project-1",
}: { auth?: AuthApi; personalProjectId?: string | null } = {}) {
  const repository = new StubRepository();
  const avatarStorage = new StubAvatarStorage();
  const personalProjects = { findPersonalProjectId: async () => personalProjectId };
  return {
    service: UserService.create({
      repository,
      personalProjects,
      auth,
      avatarStorage,
      credentialIssuer: ISSUER,
      now: () => NOW,
      ...lifecyclePeers(),
    }),
    repository,
    avatarStorage,
  };
}

describe("UserService", () => {
  it("loads requested profiles through one batched repository read", async () => {
    const { service, repository } = createService();

    await expect(service.getProfiles({ userIds: ["user-1", "user-1", "user-2"] })).resolves.toEqual(
      [user],
    );
    expect(repository.findProfiles).toHaveBeenCalledWith(["user-1", "user-2"]);
  });

  it("creates a profile through its private repository", async () => {
    const { service, repository } = createService();

    await service.create({ name: "Grace", email: "grace@example.com" });

    expect(repository.create).toHaveBeenCalledWith({
      name: "Grace",
      email: "grace@example.com",
    });
  });

  it("creates passkey accounts under the deployment's issuer", async () => {
    const { service, repository } = createService();

    await service.createPasskeyUser({ email: "passkey@example.com" });

    expect(repository.createPasskeyUser).toHaveBeenCalledWith({
      email: "passkey@example.com",
      issuer: ISSUER,
      emailVerified: true,
    });
  });

  it("creates the account a spent mailbox proof earned already confirmed", async () => {
    const { service, repository } = createService();

    await service.registerCredentialUser({
      account: { name: "Grace", email: "grace@example.com", passwordHash: "hash" },
      addressConfirmed: true,
    });

    expect(repository.createCredentialUser).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "grace@example.com",
        emailVerified: true,
        selfRegistered: true,
      }),
    );
  });

  it("checks whether a credential password exists through its private repository", async () => {
    const { service, repository } = createService();

    await expect(service.hasPassword({ id: "user-1" })).resolves.toBe(true);
    expect(repository.hasPassword).toHaveBeenCalledWith("user-1");
  });

  it("sets a first password through its private repository", async () => {
    const { service, repository } = createService();

    await expect(
      service.setFirstPassword({ id: "user-1", passwordHash: "bcrypt-hash" }),
    ).resolves.toBe("set");
    expect(repository.setFirstPassword).toHaveBeenCalledWith({
      id: "user-1",
      passwordHash: "bcrypt-hash",
      issuer: ISSUER,
    });
  });

  it("owns passkey-nudge state through its private repository", async () => {
    const { service, repository } = createService();

    await expect(service.getPasskeyNudgeStatus({ id: "user-1" })).resolves.toEqual({
      hasPasskey: false,
      twoStepEnabled: false,
      dismissedAt: null,
      accountCreatedAt: new Date(0),
    });
    await service.dismissPasskeyNudge({ id: "user-1" });

    expect(repository.findPasskeyNudgeStatus).toHaveBeenCalledWith("user-1");
    expect(repository.setPasskeyNudgeDismissedAt).toHaveBeenCalledWith({
      id: "user-1",
      dismissedAt: NOW,
    });
  });

  it("remembers a join-offer dismissal once per domain", async () => {
    const { service, repository } = createService();

    await service.dismissJoinOffer({ id: "user-1", domain: "acme.com" });
    await service.dismissJoinOffer({ id: "user-1", domain: "globex.com" });

    expect(repository.addJoinOfferDismissedDomain).toHaveBeenCalledTimes(1);
    expect(repository.addJoinOfferDismissedDomain).toHaveBeenCalledWith({
      id: "user-1",
      domain: "globex.com",
    });
  });

  /** @scenario "user.deactivate sets deactivatedAt on the user" */
  it("marks a user deactivated; auth's door ends the sessions after", async () => {
    const { service, repository } = createService();
    await service.deactivate({ id: "user-1", actor: { type: "system", id: null } });
    expect(repository.setDeactivatedAt).toHaveBeenCalledWith({
      id: "user-1",
      deactivatedAt: NOW,
    });
  });

  /** @scenario "user.reactivate clears deactivatedAt on the user" */
  it("clears the deactivation stamp when a user is reactivated", async () => {
    const { service, repository } = createService();
    await service.reactivate({ id: "user-1", actor: { type: "system", id: null } });
    expect(repository.reactivateUnlessHeld).toHaveBeenCalledWith({ id: "user-1" });
  });

  /** @scenario "A hold set while a reactivation is under way still keeps the account deactivated" */
  it("refuses a reactivation whose write finds a hold, and records nothing", async () => {
    const { service, repository } = createService();
    repository.reactivateUnlessHeld.mockRejectedValueOnce(new UserSuspendedError("user-1"));

    await expect(
      service.reactivate({ id: "user-1", actor: { type: "system", id: null } }),
    ).rejects.toMatchObject({ code: "user_suspended" });
    expect(repository.setDeactivatedAt).not.toHaveBeenCalled();
  });

  /** @scenario "Changing an email stores the normalized address" */
  it("stores a trimmed, lower-cased address and refuses an unknown account", async () => {
    const { service, repository } = createService();

    await service.updateEmail({ id: "user-1", email: "NEW@Example.com " });
    expect(repository.updateProfile).toHaveBeenCalledWith({
      id: "user-1",
      email: "new@example.com",
      emailVerified: false,
    });

    repository.findById.mockResolvedValueOnce(null);
    await expect(
      service.updateEmail({ id: "user-9", email: "a@example.com" }),
    ).rejects.toMatchObject({ code: "user_not_found" });
  });

  describe("when the address is changed", () => {
    /** @scenario "Changing an email clears its verification" */
    it("stores the new address as not yet verified", async () => {
      const { service, repository } = createService();

      await service.updateEmail({ id: "user-1", email: "other@example.com" });

      expect(repository.updateProfile).toHaveBeenCalledWith({
        id: "user-1",
        email: "other@example.com",
        emailVerified: false,
      });
    });

    /** @scenario "Changing an email clears its verification" */
    it("keeps the verification when only the case differs", async () => {
      const { service, repository } = createService();
      repository.findById.mockResolvedValueOnce({ ...user, email: "Ada@Example.com" });

      await service.updateEmail({ id: "user-1", email: "ADA@example.com" });

      expect(repository.updateProfile).toHaveBeenCalledWith({
        id: "user-1",
        email: "ada@example.com",
      });
    });
  });

  it("updates a name without changing email", async () => {
    const { service, repository } = createService();

    await service.updateProfile({ id: "user-1", name: "Ada Lovelace" });

    expect(repository.updateProfile).toHaveBeenCalledWith({
      id: "user-1",
      name: "Ada Lovelace",
    });
  });

  it("rejects a blank normalized email before writing", async () => {
    const { service, repository } = createService();

    await expect(service.updateEmail({ id: "user-1", email: "   " })).rejects.toThrow(ZodError);

    expect(repository.updateProfile).not.toHaveBeenCalled();
  });

  /** @scenario "Uploading a photo stores it and sets it as the user's avatar" */
  /** @scenario "Uploading an avatar uses the personal workspace" */
  it("stores avatars through the injected storage capability", async () => {
    const { service, repository, avatarStorage } = createService();
    await expect(
      service.setAvatar({
        userId: "user-1",
        organizationId: "org-1",
        imageDataUrl: PNG,
      }),
    ).resolves.toEqual({ image: "/api/user-avatar/project-1/object-1" });
    expect(avatarStorage.store).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "project-1", userId: "user-1" }),
    );
    expect(repository.setAvatar).toHaveBeenCalledWith({
      id: "user-1",
      image: "/api/user-avatar/project-1/object-1",
    });
  });

  /** @scenario "Uploading an avatar while the personal project is still being created" */
  it("refuses an avatar as retryable while the personal project is pending, storing nothing", async () => {
    const { service, repository, avatarStorage } = createService({ personalProjectId: null });
    await expect(
      service.setAvatar({ userId: "user-1", organizationId: "org-1", imageDataUrl: PNG }),
    ).rejects.toMatchObject({
      code: "personal_workspace_pending",
      retryable: true,
    });
    expect(avatarStorage.store).not.toHaveBeenCalled();
    expect(repository.setAvatar).not.toHaveBeenCalled();
  });

  it("owns user-scoped display preferences", async () => {
    const { service, repository } = createService();
    await service.dismissTraceExplorerTour({ id: "user-1" });
    await service.updateLastLogin({ id: "user-1" });
    await service.setLastHomePath({ id: "user-1", path: "/me/usage" });
    expect(repository.setTraceExplorerTourDismissedAt).toHaveBeenCalledWith({
      id: "user-1",
      dismissedAt: NOW,
    });
    expect(repository.setLastLoginAt).toHaveBeenCalledWith({
      id: "user-1",
      lastLoginAt: NOW,
    });
    expect(repository.setLastHomePath).toHaveBeenCalledWith({
      id: "user-1",
      path: "/me/usage",
    });
  });
});

/**
 * The one column an avatar lives in, and the four things that decide what it holds.
 * Spec: specs/settings/user-avatar-upload.feature
 */
describe("given a company domain a self-hosted install reported", () => {
  it("asks for the domain however it was typed", async () => {
    const { service, repository } = createService();
    repository.hasAccountOnDomain.mockResolvedValue(true);

    await expect(service.hasAccountOnDomain({ domain: "  ACME.test " })).resolves.toBe(true);
    expect(repository.hasAccountOnDomain).toHaveBeenCalledWith("acme.test");
  });

  it("refuses a wildcard rather than matching every customer", async () => {
    const { service, repository } = createService();

    await expect(service.hasAccountOnDomain({ domain: "%" })).resolves.toBe(false);
    await expect(service.hasAccountOnDomain({ domain: "  " })).resolves.toBe(false);
    expect(repository.hasAccountOnDomain).not.toHaveBeenCalled();
  });
});

describe("given an operator reading recent and same-company accounts", () => {
  it("clamps the limit of a created-since read to 1..500", async () => {
    const { service, repository } = createService();
    const since = 5;

    await service.findCreatedSince({ since, limit: 0 });
    await service.findCreatedSince({ since, limit: 9000 });

    expect(repository.findCreatedSince).toHaveBeenNthCalledWith(1, { since, limit: 1 });
    expect(repository.findCreatedSince).toHaveBeenNthCalledWith(2, { since, limit: 500 });
  });

  it("asks for both forms of an international domain, lower-cased, once", async () => {
    const { service, repository } = createService();

    await service.findAccountsOnDomain({ domain: " Bücher.Example ", limit: 10 });
    await service.findAccountsOnDomain({ domain: "ACME.example", limit: 1000 });

    expect(repository.findAccountsOnDomain).toHaveBeenNthCalledWith(1, {
      domains: ["xn--bcher-kva.example", "bücher.example"],
      limit: 10,
    });
    expect(repository.findAccountsOnDomain).toHaveBeenNthCalledWith(2, {
      domains: ["acme.example"],
      limit: 500,
    });
  });

  it("matches nobody for a domain that is empty, has a wildcard or an address", async () => {
    const { service, repository } = createService();

    for (const domain of ["", "  ", "%", "a_b.example", "x@acme.example"]) {
      await expect(service.findAccountsOnDomain({ domain, limit: 5 })).resolves.toEqual([]);
    }
    expect(repository.findAccountsOnDomain).not.toHaveBeenCalled();
  });
});

describe("given the install's first-created account", () => {
  /** @scenario "The install's first-created account is answered by id" */
  it("answers yes for that account only, and no when there is none", async () => {
    const { service, repository } = createService();

    await expect(service.isFirstCreatedAccount({ userId: user.id })).resolves.toBe(true);
    await expect(service.isFirstCreatedAccount({ userId: "user-later" })).resolves.toBe(false);
    repository.findFirstCreatedId.mockResolvedValue(null);
    await expect(service.isFirstCreatedAccount({ userId: user.id })).resolves.toBe(false);
  });
});

describe("given a user whose photo came from their identity provider", () => {
  const SSO_PHOTO = "https://cdn.identity.test/photos/ada.png";

  function createStatefulService() {
    class StatefulRepository extends StubRepository {
      image: string | null = SSO_PHOTO;
      override setAvatar = vi.fn<(input: { id: string; image: string | null }) => Promise<void>>(
        async ({ image }) => {
          this.image = image;
        },
      );
      override findById = vi.fn<() => Promise<UserFullProfile>>(async () => ({
        ...user,
        image: this.image,
      }));
    }
    const repository = new StatefulRepository();
    const personalProjects = { findPersonalProjectId: async () => "project-1" };
    return {
      service: UserService.create({
        repository,
        personalProjects,
        auth: createApiFixture<AuthApi>({}),
        avatarStorage: new StubAvatarStorage(),
        credentialIssuer: ISSUER,
        now: () => NOW,
        ...lifecyclePeers(),
      }),
      repository,
    };
  }

  describe("when they upload their own photo", () => {
    /** @scenario "An uploaded photo wins over the SSO provider photo" */
    it("resolves their avatar to the uploaded photo rather than the provider's", async () => {
      const { service } = createStatefulService();

      await service.setAvatar({
        userId: "user-1",
        organizationId: "org-1",
        imageDataUrl: PNG,
      });

      await expect(service.findById({ id: "user-1" })).resolves.toMatchObject({
        image: "/api/user-avatar/project-1/object-1",
      });
    });
  });

  describe("when they sign in again through that provider", () => {
    /** @scenario "Signing in again through SSO does not overwrite an uploaded photo" */
    it("records the sign-in without touching the photo they uploaded", async () => {
      const { service, repository } = createStatefulService();
      await service.setAvatar({
        userId: "user-1",
        organizationId: "org-1",
        imageDataUrl: PNG,
      });
      repository.setAvatar.mockClear();

      // What a fresh sign-in writes through this service, and all it writes.
      await service.updateLastLogin({ id: "user-1" });

      expect(repository.setLastLoginAt).toHaveBeenCalledWith({
        id: "user-1",
        lastLoginAt: NOW,
      });
      expect(repository.setAvatar).not.toHaveBeenCalled();
      await expect(service.findById({ id: "user-1" })).resolves.toMatchObject({
        image: "/api/user-avatar/project-1/object-1",
      });
    });
  });

  describe("when they remove the photo they uploaded", () => {
    /** @scenario "Removing the photo reverts to the fallback avatar" */
    it("clears the column so the initials fallback applies again", async () => {
      const { service, repository } = createStatefulService();
      await service.setAvatar({
        userId: "user-1",
        organizationId: "org-1",
        imageDataUrl: PNG,
      });

      await service.removeAvatar({ userId: "user-1" });

      expect(repository.setAvatar).toHaveBeenLastCalledWith({ id: "user-1", image: null });
      // Null, not the provider's photo: removal returns the person to the
      // fallback chain rather than resurrecting an SSO picture they replaced.
      await expect(service.findById({ id: "user-1" })).resolves.toMatchObject({ image: null });
    });
  });
});

/**
 * A refused upload has to leave the account exactly as it was.
 * Spec: specs/settings/user-avatar-upload.feature
 */
describe("given a signed-in user on their profile settings", () => {
  const OVERSIZED = `data:image/png;base64,${Buffer.alloc(USER_AVATAR_MAX_BYTES + 1).toString("base64")}`;
  const NOT_AN_IMAGE = "data:application/pdf;base64,JVBERi0xLjQK";

  describe("when they upload an image over the maximum size", () => {
    /** @scenario "An oversized image is rejected" */
    /** @scenario "A refused upload never reaches storage or the account record" */
    it("refuses by code and leaves the stored avatar untouched", async () => {
      const { service, repository, avatarStorage } = createService();

      await expect(
        service.setAvatar({ userId: "user-1", organizationId: "org-1", imageDataUrl: OVERSIZED }),
      ).rejects.toMatchObject({ code: "avatar_image_too_large" });

      expect(avatarStorage.store).not.toHaveBeenCalled();
      expect(repository.setAvatar).not.toHaveBeenCalled();
    });
  });

  describe("when they upload a file that is not an allowed image type", () => {
    /** @scenario "A non-image file is rejected" */
    /** @scenario "A refused upload never reaches storage or the account record" */
    it("refuses by code and leaves the stored avatar untouched", async () => {
      const { service, repository, avatarStorage } = createService();

      await expect(
        service.setAvatar({
          userId: "user-1",
          organizationId: "org-1",
          imageDataUrl: NOT_AN_IMAGE,
        }),
      ).rejects.toMatchObject({ code: "avatar_image_type_unsupported" });

      expect(avatarStorage.store).not.toHaveBeenCalled();
      expect(repository.setAvatar).not.toHaveBeenCalled();
    });
  });
});

describe("getSsoStatus()", () => {
  const askedOf = () => {
    const asked: { userId: string; email: string }[] = [];
    const auth = createApiFixture<AuthApi>({
      getSsoSetupStatus: async (input) => {
        asked.push(input);
        return { pendingSsoSetup: false };
      },
    });
    return { auth, asked };
  };

  describe("given the flag is not set", () => {
    it("reports not pending without asking auth", async () => {
      const { auth, asked } = askedOf();
      const { service } = createService({ auth });

      await expect(service.getSsoStatus({ id: "user-1" })).resolves.toEqual({
        pendingSsoSetup: false,
      });
      expect(asked).toEqual([]);
    });
  });

  describe("given the flag is set", () => {
    it("answers with auth's live reading of the accounts held now", async () => {
      const { auth, asked } = askedOf();
      const { service, repository } = createService({ auth });
      repository.findById.mockResolvedValue({ ...user, pendingSsoSetup: true });

      await expect(service.getSsoStatus({ id: "user-1" })).resolves.toEqual({
        pendingSsoSetup: false,
      });
      expect(asked).toEqual([{ userId: "user-1", email: "ada@example.com" }]);
    });
  });

  describe("given the flag is set on a user with no address", () => {
    it("stays pending, since no organization can be found to satisfy", async () => {
      const { auth, asked } = askedOf();
      const { service, repository } = createService({ auth });
      repository.findById.mockResolvedValue({ ...user, email: null, pendingSsoSetup: true });

      await expect(service.getSsoStatus({ id: "user-1" })).resolves.toEqual({
        pendingSsoSetup: true,
      });
      expect(asked).toEqual([]);
    });
  });
});

describe("findByEmail()", () => {
  describe("given an address typed with capitals and spaces", () => {
    /** @scenario "A mixed-case sign-in still finds the account" */
    it("asks the repository for the trimmed, lower-cased address only", async () => {
      const { service, repository } = createService();

      await expect(service.findByEmail({ email: " Ada@Example.COM " })).resolves.toMatchObject({
        id: user.id,
      });
      await expect(service.emailIsTaken({ email: "ADA@example.com" })).resolves.toBe(true);
      expect(repository.findByEmail.mock.calls).toEqual([["ada@example.com"], ["ada@example.com"]]);
    });
  });

  describe("given an account stored with capitals the address step has not reached", () => {
    /** @scenario "An address stored with capitals still signs in" */
    it("answers it case aside, and counts the address taken", async () => {
      const { service, repository } = createService();
      repository.findByEmail.mockResolvedValue([]);
      repository.findByEmailAnyCase.mockResolvedValue([{ ...user, email: "Ada@Example.com" }]);

      await expect(service.findByEmail({ email: "ada@example.com" })).resolves.toMatchObject({
        id: user.id,
      });
      await expect(service.emailIsTaken({ email: "ada@example.com" })).resolves.toBe(true);
    });
  });

  describe("given nobody holds the address", () => {
    it("answers null", async () => {
      const { service, repository } = createService();
      repository.findByEmail.mockResolvedValue([]);

      await expect(service.findByEmail({ email: "nobody@example.com" })).resolves.toBeNull();
    });
  });
});

describe("setLangyCodeAccessPreference()", () => {
  describe("given a person who ticks the remember box on the code access card", () => {
    /** @scenario "The person's record stores and clears the remembered choice" */
    it("stores GitHub, then clears it, with the choice each call carried", async () => {
      const { service, repository } = createService();

      await service.setLangyCodeAccessPreference({ id: user.id, preference: "github" });
      await service.setLangyCodeAccessPreference({ id: user.id, preference: null });

      expect(repository.setLangyCodeAccessPreference.mock.calls).toEqual([
        [user.id, "github"],
        [user.id, null],
      ]);
    });
  });
});

describe("the lifecycle facts' clock", () => {
  /** @scenario "A user's lifecycle fact carries the time the database recorded" */
  it("stamps the row and the fact from the database clock, not this server's", async () => {
    const DATABASE_NOW = fromDate(new Date(9_000));
    const repository = new StubRepository();
    repository.readClock.mockResolvedValue(DATABASE_NOW);
    const sent: { type: string; occurredAt: number }[] = [];
    const lifecycle = UserLifecycleNoticeService.create();
    lifecycle.connect({
      recordUserDeactivated: {
        send: async ({ occurredAt }) => {
          sent.push({ type: "deactivated", occurredAt });
        },
        sendBatch: async () => undefined,
      },
      recordUserReactivated: {
        send: async ({ occurredAt }) => {
          sent.push({ type: "reactivated", occurredAt });
        },
        sendBatch: async () => undefined,
      },
      recordUserRegistered: { send: async () => undefined },
      recordUserCreated: { send: async () => undefined, sendBatch: async () => undefined },
      recordUserErased: { send: async () => undefined },
    });
    const service = UserService.create({
      repository,
      personalProjects: { findPersonalProjectId: async () => null },
      auth: createApiFixture<AuthApi>({}),
      avatarStorage: new StubAvatarStorage(),
      credentialIssuer: ISSUER,
      now: () => NOW,
      ...lifecyclePeers(),
      lifecycle,
    });

    await service.deactivate({ id: "user-1", actor: { type: "system", id: null } });
    repository.findById.mockResolvedValueOnce({ ...user, deactivatedAt: toDate(DATABASE_NOW) });
    await service.recordDeactivated({ id: "user-1", actor: { type: "system", id: null } });
    await service.reactivate({ id: "user-1", actor: { type: "system", id: null } });

    expect(repository.setDeactivatedAt).toHaveBeenCalledWith({
      id: "user-1",
      deactivatedAt: DATABASE_NOW,
    });
    expect(sent).toEqual([
      { type: "deactivated", occurredAt: 9_000 },
      { type: "reactivated", occurredAt: 9_000 },
    ]);
  });
});
