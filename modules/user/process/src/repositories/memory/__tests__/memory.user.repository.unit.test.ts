/**
 * @vitest-environment node
 * @see modules/user/specs/user.feature
 */
import { InMemoryProcessStore } from "@langwatch/eventing";
import { EmailAlreadyRegisteredError } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { usersOverMemory } from "../../../__tests__/support/users-over-memory.test-fakes.ts";
import { userFactsIn } from "../../../app/__tests__/user.fixture.ts";
import { MemoryUserDatabase } from "../memory.user.database.ts";
import { MemoryUserRepository } from "../memory.user.repository.ts";

async function emailVerifiedFacts({
  processStore,
  id,
}: {
  processStore: InMemoryProcessStore;
  id: string;
}) {
  const facts = await userFactsIn({ processStore, userIds: [id] });
  return facts.filter(({ type }) => type === "recordEmailVerified");
}

describe("MemoryUserRepository", () => {
  describe("when a mint loses the race for its address", () => {
    /** @scenario "A mint that loses a race for its address answers that the address is taken" */
    it("refuses the second mint of one address as taken", async () => {
      const database = MemoryUserDatabase.create({
        processStore: InMemoryProcessStore.createForTesting(),
      });
      const repository = MemoryUserRepository.create({ database });
      await repository.create({ name: "Ada", email: "ada@example.com" });

      await expect(
        repository.create({ name: "Ada", email: "ada@example.com" }),
      ).rejects.toBeInstanceOf(EmailAlreadyRegisteredError);
    });
  });

  describe("when an address proof confirms a sign-up still waiting for its mailed link", () => {
    /** @scenario "Confirming an address by any proof ends the sign-up's wait for its mailed link" */
    it("confirms the address and ends the wait", async () => {
      const database = MemoryUserDatabase.create({
        processStore: InMemoryProcessStore.createForTesting(),
      });
      const repository = MemoryUserRepository.create({ database });
      const { id } = await repository.create({ name: "Ada", email: "ada@example.com" });
      const [row] = database.usersById([id]);
      if (row) database.writeUser({ ...row, signupConfirmationPending: true });

      await expect(repository.markEmailConfirmed({ id, email: "ada@example.com" })).resolves.toBe(
        "confirmed",
      );

      expect(database.usersById([id])[0]).toMatchObject({
        emailVerified: true,
        signupConfirmationPending: false,
      });
    });

    /** @scenario "Confirming an address by a proof records user's email verified fact" */
    it("commits one email verified intent, and none for a wrong address or a repeat", async () => {
      const processStore = InMemoryProcessStore.createForTesting();
      const database = MemoryUserDatabase.create({ processStore });
      const repository = MemoryUserRepository.create({ database });
      const { id } = await repository.create({ name: "Ada", email: "ada@example.com" });

      await expect(
        repository.markEmailConfirmed({ id, email: "someone-else@example.com" }),
      ).resolves.toBe("not_held");
      expect(await emailVerifiedFacts({ processStore, id })).toEqual([]);

      await expect(repository.markEmailConfirmed({ id, email: "ada@example.com" })).resolves.toBe(
        "confirmed",
      );
      await expect(repository.markEmailConfirmed({ id, email: "ada@example.com" })).resolves.toBe(
        "already_confirmed",
      );

      expect(await emailVerifiedFacts({ processStore, id })).toEqual([
        {
          type: "recordEmailVerified",
          data: { tenantId: id, userId: id, occurredAt: expect.any(Number) },
        },
      ]);
    });

    /** @scenario "Confirming an address by a proof records user's email verified fact" */
    it("commits one email verified intent when identity's projection confirmed the address first", async () => {
      const processStore = InMemoryProcessStore.createForTesting();
      const database = MemoryUserDatabase.create({ processStore });
      const repository = MemoryUserRepository.create({ database });
      const { id } = await repository.create({ name: "Ada", email: "ada@example.com" });
      const [row] = database.usersById([id]);
      // As identity's projection writes it: the row flipped, no fact recorded.
      if (row) database.writeUser({ ...row, emailVerified: true });
      const once = [
        {
          type: "recordEmailVerified",
          data: { tenantId: id, userId: id, occurredAt: expect.any(Number) },
        },
      ];

      await expect(repository.markEmailConfirmed({ id, email: "ada@example.com" })).resolves.toBe(
        "already_confirmed",
      );
      expect(await emailVerifiedFacts({ processStore, id })).toEqual(once);
      await expect(repository.markEmailConfirmed({ id, email: "ada@example.com" })).resolves.toBe(
        "already_confirmed",
      );
      expect(await emailVerifiedFacts({ processStore, id })).toEqual(once);
    });

    /** @scenario "A restate whose email verified fact cannot be appended still answers already confirmed" */
    it("answers already_confirmed when the restate cannot be appended, the address still confirmed", async () => {
      const { users, signInMethods, refuseFactAppends } = usersOverMemory();
      const { id } = await users.create({ name: "Ada", email: "ada@example.com" });
      signInMethods.confirmAddressAsIdentity({ userId: id });
      refuseFactAppends();

      await expect(
        users.markEmailConfirmed({ userId: id, email: "ada@example.com" }),
      ).resolves.toBe("already_confirmed");

      expect({
        confirmed: (await users.findById({ id }))?.emailVerified,
        facts: await signInMethods.emailVerifiedFactKeys({ userId: id }),
      }).toEqual({ confirmed: true, facts: [] });
    });

    /** @scenario "Confirming an address by any proof ends the sign-up's wait for its mailed link" */
    it("ends the wait on the User row Better Auth reads when both share its tables", async () => {
      const at = new Date(0);
      const tables = {
        User: [
          {
            id: "user-ada",
            email: "ada@example.com",
            emailVerified: false,
            signupConfirmationPending: true,
            createdAt: at,
            updatedAt: at,
          },
        ],
        Account: [],
        passkey: [],
        twoFactor: [],
      };
      const { users } = usersOverMemory({ tables });

      await expect(
        users.markEmailConfirmed({ userId: "user-ada", email: "ada@example.com" }),
      ).resolves.toBe("confirmed");

      expect(tables.User[0]).toMatchObject({
        emailVerified: true,
        signupConfirmationPending: false,
      });
    });
  });
});
