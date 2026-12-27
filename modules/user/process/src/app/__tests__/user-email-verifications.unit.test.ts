/**
 * @vitest-environment node
 * A page of accounts' confirmation flags, read through the module on its memory repositories.
 * @see modules/user/specs/user.feature
 */
import { InMemoryProcessStore } from "@langwatch/eventing";
import { fromDate } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryUserDatabase } from "../../repositories/memory/memory.user.database.ts";
import { MemoryUserRepositories } from "../../repositories/memory/memory.user.repositories.ts";
import { MemoryUserRepository } from "../../repositories/memory/memory.user.repository.ts";
import { createUserTestApp } from "./user.fixture.ts";

const CHANGED_AT = Date.UTC(2026, 10, 1);
const UP_TO = CHANGED_AT + 60_000;

const idOf = (index: number) => `user-${String(index).padStart(3, "0")}`;

/** `count` accounts changed one millisecond apart, the first signing in with `azure-ad`. */
function seeded(count: number) {
  const database = MemoryUserDatabase.create({
    processStore: InMemoryProcessStore.createForTesting(),
  });
  for (let index = 0; index < count; index++) {
    const changedAt = fromDate(new Date(CHANGED_AT + index));
    database.writeUser({
      id: idOf(index),
      name: null,
      email: `${idOf(index)}@acme.com`,
      emailVerified: false,
      image: null,
      pendingSsoSetup: false,
      createdAt: changedAt,
      updatedAt: changedAt,
      lastLoginAt: null,
      deactivatedAt: null,
      lastHomePath: null,
      tracesExplorerTourDismissedAt: null,
      passkeyNudgeDismissedAt: null,
      twoFactorEnabled: false,
      joinOfferDismissedDomains: [],
      notificationPreferences: {},
    });
  }
  database.writeAccount({
    id: "account-azure",
    userId: idOf(0),
    type: "oauth",
    provider: "azure-ad",
    issuer: "https://login.microsoftonline.com/tenant",
    providerAccountId: "subject-0",
    password: null,
  });
  return createUserTestApp({
    repositories: {
      ...MemoryUserRepositories.create({ processStore: InMemoryProcessStore.createForTesting() }),
      users: MemoryUserRepository.create({ database }),
    },
  });
}

describe("UserModule.listEmailVerifications", () => {
  describe("given an account that signs in with azure-ad", () => {
    it("reads it as microsoft", async () => {
      const app = seeded(1);

      await expect(app.listEmailVerifications({ upTo: UP_TO, limit: 10 })).resolves.toEqual([
        { userId: idOf(0), updatedAt: CHANGED_AT, emailVerified: false, methods: ["microsoft"] },
      ]);
    });
  });

  describe("given more accounts than one page", () => {
    it("continues strictly after the last account of the page before", async () => {
      const app = seeded(3);

      const first = await app.listEmailVerifications({ upTo: UP_TO, limit: 2 });
      const last = first.at(-1);
      if (!last) throw new Error("the first page was empty");
      const second = await app.listEmailVerifications({
        after: { updatedAt: last.updatedAt, userId: last.userId },
        upTo: UP_TO,
        limit: 2,
      });

      expect(first.map(({ userId }) => userId)).toEqual([idOf(0), idOf(1)]);
      expect(second.map(({ userId }) => userId)).toEqual([idOf(2)]);
    });
  });

  describe("given a list of user ids", () => {
    it("answers those accounts only", async () => {
      const app = seeded(3);

      const page = await app.listEmailVerifications({
        upTo: UP_TO,
        limit: 10,
        userIds: [idOf(2), idOf(0)],
      });

      expect(page.map(({ userId }) => userId)).toEqual([idOf(0), idOf(2)]);
    });
  });

  describe("given a limit above 500", () => {
    it("answers 500 accounts", async () => {
      const app = seeded(501);

      await expect(app.listEmailVerifications({ upTo: UP_TO, limit: 1000 })).resolves.toHaveLength(
        500,
      );
    });
  });
});
