import type { AuthApi } from "@langwatch/auth-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
/**
 * @vitest-environment node
 * Adoption by an address proof over the memory twins: what goes and what stays. Auth ends the
 * adopted account's sessions (modules/auth/specs/sign-up.feature).
 * @see modules/user/specs/user.feature
 */
import { InMemoryProcessStore } from "@langwatch/eventing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { fromDate } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { userFactsIn } from "../../app/__tests__/user.fixture.ts";
import { MemoryUserCredentialRepository } from "../../repositories/memory/memory.user-signin-credential.repository.ts";
import { MemoryUserDatabase } from "../../repositories/memory/memory.user.database.ts";
import { MemoryUserRepository } from "../../repositories/memory/memory.user.repository.ts";
import type { UserAvatarStorage } from "../user-avatar-object.service.ts";
import { UserLifecycleNoticeService } from "../user-lifecycle-notice.service.ts";
import { UserService } from "../user.service.ts";

const EMAIL = "sam@acme.com";

async function unfinishedAccount({ signedIn = false }: { signedIn?: boolean } = {}) {
  const processStore = InMemoryProcessStore.createForTesting();
  const database = MemoryUserDatabase.create({ processStore });
  const users = MemoryUserRepository.create({ database });
  const credentials = MemoryUserCredentialRepository.create({ database });
  const service = UserService.create({
    repository: users,
    personalProjects: { findPersonalProjectId: async () => null },
    auth: createApiFixture<AuthApi>({}),
    avatarStorage: createApiFixture<UserAvatarStorage>({}),
    credentialIssuer: "credential",
    platformOperators: createApiFixture<AuthzApi>({}),
    lifecycle: UserLifecycleNoticeService.create(),
  });
  const { id } = await users.createCredentialUser({
    name: "Sam",
    email: EMAIL,
    passwordHash: "chosen-before-the-proof",
    issuer: "credential",
    emailVerified: false,
  });
  database.writePasskey({ id: "passkey-1", userId: id });
  if (signedIn) await users.setLastLoginAt({ id, lastLoginAt: fromDate(new Date(1)) });

  return { id, users, credentials, service, processStore };
}

/** The email verified intents user's fact outbox holds for this account. */
async function emailVerifiedFactsOf({
  processStore,
  id,
}: {
  processStore: InMemoryProcessStore;
  id: string;
}) {
  return (await userFactsIn({ processStore, userIds: [id] })).filter(
    ({ type }) => type === "recordEmailVerified",
  );
}

describe("given an account awaiting confirmation", () => {
  describe("when an address proof adopts it", () => {
    it("confirms it and drops its password and passkey", async () => {
      const { id, users, credentials, service } = await unfinishedAccount();

      await expect(service.adoptUnconfirmedAccount({ email: EMAIL })).resolves.toBe("adopted");

      expect((await users.findById(id))?.emailVerified).toBe(true);
      await expect(credentials.findLinkedAccounts({ userId: id })).resolves.toEqual([]);
      await expect(users.findPasskeyNudgeStatus(id)).resolves.toMatchObject({ hasPasskey: false });
    });

    /** @scenario "Confirming an unfinished account's address records user's email verified fact" */
    it("commits one email verified fact to user's fact outbox with the confirmation", async () => {
      const { id, service, processStore } = await unfinishedAccount();

      await service.adoptUnconfirmedAccount({ email: EMAIL });

      expect(await emailVerifiedFactsOf({ processStore, id })).toEqual([
        {
          type: "recordEmailVerified",
          data: { tenantId: id, userId: id, occurredAt: expect.any(Number) },
        },
      ]);
    });
  });

  describe("when it has been signed into", () => {
    it("refuses as signed_in and keeps every method", async () => {
      const { id, users, credentials, service } = await unfinishedAccount({
        signedIn: true,
      });

      await expect(service.adoptUnconfirmedAccount({ email: EMAIL })).resolves.toBe("signed_in");

      expect((await users.findById(id))?.emailVerified).toBe(false);
      await expect(credentials.findLinkedAccounts({ userId: id })).resolves.toHaveLength(1);
      await expect(users.findPasskeyNudgeStatus(id)).resolves.toMatchObject({ hasPasskey: true });
    });

    /** @scenario "A refused sign-up-link adoption records no email verified fact" */
    it("records no email verified fact", async () => {
      const { id, service, processStore } = await unfinishedAccount({ signedIn: true });

      await service.adoptUnconfirmedAccount({ email: EMAIL });

      expect(await emailVerifiedFactsOf({ processStore, id })).toEqual([]);
    });
  });

  describe("when it was adopted once already", () => {
    it("refuses the second adoption as already_confirmed", async () => {
      const { service } = await unfinishedAccount();
      await service.adoptUnconfirmedAccount({ email: EMAIL });

      await expect(service.adoptUnconfirmedAccount({ email: EMAIL })).resolves.toBe(
        "already_confirmed",
      );
    });

    /** @scenario "A refused sign-up-link adoption records no email verified fact" */
    it("records the email verified fact only for the first adoption", async () => {
      const { id, service, processStore } = await unfinishedAccount();
      await service.adoptUnconfirmedAccount({ email: EMAIL });

      await service.adoptUnconfirmedAccount({ email: EMAIL });

      expect(await emailVerifiedFactsOf({ processStore, id })).toHaveLength(1);
    });
  });
});

describe("given an address nobody holds", () => {
  it("answers no_account and touches nothing", async () => {
    const { service } = await unfinishedAccount();

    await expect(service.adoptUnconfirmedAccount({ email: "eve@acme.com" })).resolves.toBe(
      "no_account",
    );
  });
});
