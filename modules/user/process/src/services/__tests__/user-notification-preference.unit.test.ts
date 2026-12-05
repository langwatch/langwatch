import type { AuthApi } from "@langwatch/auth-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import { InMemoryProcessStore } from "@langwatch/eventing";
/**
 * The per-person notification choice, over the memory repository.
 * @see specs/langy/langy-notifications.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryUserRepositories } from "../../repositories/memory/memory.user.repositories.ts";
import type { UserAvatarStorage } from "../user-avatar-object.service.ts";
import { UserLifecycleNoticeService } from "../user-lifecycle-notice.service.ts";
import { UserService } from "../user.service.ts";

const avatarStorage: UserAvatarStorage = { store: async () => ({ id: "object-1" }) };

function lifecyclePeers() {
  const lifecycle = UserLifecycleNoticeService.create();
  lifecycle.connect({
    recordUserDeactivated: { send: async () => undefined, sendBatch: async () => undefined },
    recordUserReactivated: { send: async () => undefined, sendBatch: async () => undefined },
    recordUserRegistered: { send: async () => undefined },
    recordUserCreated: { send: async () => undefined, sendBatch: async () => undefined },
    recordUserEmailVerified: { send: async () => undefined },
    recordUserErased: { send: async () => undefined },
  });

  return {
    platformOperators: createApiFixture<AuthzApi>({ listPlatformOperators: async () => [] }),
    lifecycle,
  };
}

async function createPerson() {
  const { users } = MemoryUserRepositories.create({
    processStore: InMemoryProcessStore.createForTesting(),
  });
  const service = UserService.create({
    repository: users,
    personalProjects: { findPersonalProjectId: async () => null },
    auth: createApiFixture<AuthApi>({}),
    avatarStorage,
    credentialIssuer: "credential",
    ...lifecyclePeers(),
  });
  const created = await users.createPasskeyUser({
    email: "ada@acme.com",
    issuer: "credential",
    emailVerified: true,
  });

  return { service, id: created.id };
}

describe("UserService notification preference", () => {
  describe("given a person who never answered the notifications offer", () => {
    /** @scenario "A person who never chose reads no choice" */
    it("reads no choice for the langy topic", async () => {
      const { service, id } = await createPerson();

      await expect(service.getNotificationPreference({ id, topic: "langy" })).resolves.toEqual({
        topic: "langy",
        choice: null,
      });
    });
  });

  describe("given a person who enabled Langy notifications", () => {
    describe("when they turn them off", () => {
      /** @scenario "A stored choice is read back and can be changed" */
      it("reads the choice back as declined", async () => {
        const { service, id } = await createPerson();
        await expect(
          service.setNotificationPreference({ id, topic: "langy", choice: "enabled" }),
        ).resolves.toEqual({ topic: "langy", choice: "enabled", isAnyTopicEnabled: true });
        await expect(service.getNotificationPreference({ id, topic: "langy" })).resolves.toEqual({
          topic: "langy",
          choice: "enabled",
        });

        await service.setNotificationPreference({ id, topic: "langy", choice: "declined" });

        await expect(service.getNotificationPreference({ id, topic: "langy" })).resolves.toEqual({
          topic: "langy",
          choice: "declined",
        });
      });
    });
  });

  describe("given a person with two features' notifications on", () => {
    describe("when they turn them off one by one", () => {
      /** @scenario "Saving a choice says whether any notification is still on" */
      it("says one is still on, then none", async () => {
        const { service, id } = await createPerson();
        await service.setNotificationPreference({ id, topic: "langy", choice: "enabled" });
        await service.setNotificationPreference({ id, topic: "staff-access", choice: "enabled" });

        await expect(
          service.setNotificationPreference({ id, topic: "langy", choice: "declined" }),
        ).resolves.toMatchObject({ isAnyTopicEnabled: true });
        await expect(
          service.setNotificationPreference({ id, topic: "staff-access", choice: "declined" }),
        ).resolves.toMatchObject({ isAnyTopicEnabled: false });
        await expect(
          service.getNotificationPreference({ id, topic: "langy" }),
        ).resolves.toMatchObject({ choice: "declined" });
      });
    });
  });

  describe("when a topic this release does not know is asked for", () => {
    it("refuses it at the input", async () => {
      const { service, id } = await createPerson();

      await expect(
        service.getNotificationPreference({ id, topic: "email" as "langy" }),
      ).rejects.toThrow(/topic/);
    });
  });
});
