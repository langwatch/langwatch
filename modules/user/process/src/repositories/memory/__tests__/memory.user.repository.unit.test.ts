/**
 * @vitest-environment node
 * @see modules/user/specs/user.feature
 */
import { InMemoryProcessStore } from "@langwatch/eventing";
import { EmailAlreadyRegisteredError } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { usersOverMemory } from "../../../__tests__/support/users-over-memory.test-fakes.ts";
import { MemoryUserDatabase } from "../memory.user.database.ts";
import { MemoryUserRepository } from "../memory.user.repository.ts";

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
