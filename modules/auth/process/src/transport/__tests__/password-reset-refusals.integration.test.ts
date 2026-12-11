/**
 * @vitest-environment node
 * @see specs/auth/password-reset.feature
 * The process's real Better Auth transport over one in-memory identity store:
 * a reset token that will not spend, and a sign-in that cannot say which half was wrong.
 */
import { randomUUID } from "node:crypto";

import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { usersOverMemory } from "@langwatch/user-process/testing";
import { hash } from "bcrypt";
import { memoryAdapter } from "better-auth/adapters/memory";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { BetterAuthHooksRepository } from "../../repositories/better-auth-hooks.repository.ts";
import {
  MemoryAuthDatabase,
  type MemoryUserRow,
} from "../../repositories/memory/memory.auth.database.ts";
import { MemoryBetterAuthHooksRepository } from "../../repositories/memory/memory.better-auth-hooks.repository.ts";
import { betterAuthTransportFor } from "./better-auth-transport.test-helpers.ts";

type MemoryDb = MemoryAuthDatabase["db"];

const BASE_URL = "https://app.langwatch.test";
const EMAIL = "holder@company.test";
const OLD_PASSWORD = "the-old-password-1";

afterEach(() => {
  vi.useRealTimers();
});

async function seededHolder() {
  const memory = MemoryAuthDatabase.create();
  const userId = `user-${randomUUID()}`;
  memory.db.User.push({
    id: userId,
    name: "Holder",
    email: EMAIL,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  memory.db.Account.push({
    id: `account-${randomUUID()}`,
    userId,
    // The stored column names Better Auth's `accountId` and `providerId` are mapped to.
    providerAccountId: userId,
    provider: "credential",
    password: await hash(OLD_PASSWORD, 10),
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  return { memory, db: memory.db, userId };
}

/** The holder's row as the hooks repository reads it; a test deactivates or erases it here. */
function holderRow({ db, userId }: { db: MemoryDb; userId: string }): MemoryUserRow {
  const row = db.User.find((user) => user.id === userId);
  if (!row) throw new Error("the holder's row is gone");
  return row as MemoryUserRow;
}

function transportOver({
  memory,
  repository = MemoryBetterAuthHooksRepository.create({ memory }),
}: {
  memory: MemoryAuthDatabase;
  repository?: BetterAuthHooksRepository;
}) {
  const sent: { email: string; token: string }[] = [];
  const revoked: string[] = [];
  const transport = betterAuthTransportFor(
    {},
    {
      storage: memoryAdapter(memory.db),
      database: repository,
      sendResetPassword: async (mail) => {
        sent.push(mail);
      },
      auth: {
        revokeAllBrowserSessions: async ({ userId }: { userId: string }) => {
          revoked.push(userId);
        },
      } as never,
      // The user module holds no such account, so a completed reset adopts nothing.
      users: usersOverMemory().users,
    },
  );

  const post = (path: string, body: unknown) =>
    transport.handler(
      new Request(`${BASE_URL}/api/auth${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE_URL },
        body: JSON.stringify(body),
      }),
    );

  const requestToken = async () => {
    const answered = await post("/request-password-reset", { email: EMAIL });
    expect(answered.status).toBe(200);
    const mail = sent.at(-1);
    if (!mail) throw new Error("no reset mail was sent");

    return mail.token;
  };

  return { post, requestToken, revoked, sent };
}

/** The transport releases a handled refusal as a throw; the host's error handler answers it. */
async function refusalOf(answer: Promise<Response>): Promise<unknown> {
  try {
    return await answer;
  } catch (error) {
    return error;
  }
}

const credentialOf = (db: MemoryDb) => db.Account?.map((account) => account.password);

describe("a reset token that will not spend", () => {
  /** @scenario A consumed reset token cannot change credentials or mint a session */
  it("refuses a token that has already changed the password and changes nothing", async () => {
    const { memory, db } = await seededHolder();
    const { post, requestToken } = transportOver({ memory });
    const token = await requestToken();
    const first = await post("/reset-password", { token, newPassword: "the-first-new-password" });
    expect(first.status).toBe(200);
    const credentialAfterFirst = credentialOf(db);

    const sessionsAfterFirst = structuredClone(db.Session);

    const refusal = await refusalOf(
      post("/reset-password", { token, newPassword: "a-different-password-2" }),
    );

    expect(refusal).toMatchObject({ code: "identity_reset_link_invalid", httpStatus: 400 });
    expect(credentialOf(db)).toEqual(credentialAfterFirst);
    expect(db.Session).toEqual(sessionsAfterFirst);
  });

  /** @scenario An expired reset token cannot change credentials or mint a session */
  it("refuses a token past its hour and changes nothing", async () => {
    const { memory, db } = await seededHolder();
    const { post, requestToken } = transportOver({ memory });
    vi.useFakeTimers({ toFake: ["Date"] });
    const token = await requestToken();
    const credentialBefore = credentialOf(db);
    vi.setSystemTime(Date.now() + 61 * 60 * 1000);

    const refusal = await refusalOf(
      post("/reset-password", { token, newPassword: "the-first-new-password" }),
    );

    expect(refusal).toMatchObject({ code: "identity_reset_link_invalid", httpStatus: 400 });
    expect(credentialOf(db)).toEqual(credentialBefore);
    expect(db.Session).toEqual([]);
  });
});

describe("a sign-in that cannot be told which half was wrong", () => {
  /** @scenario Wrong-password and unknown-email attempts have one backend refusal */
  it("refuses a wrong password and an unknown address with the same answer and creates nothing", async () => {
    const { memory, db } = await seededHolder();
    const { post } = transportOver({ memory });
    const before = structuredClone(db);

    const wrongPassword = await refusalOf(
      post("/sign-in/email", { email: EMAIL, password: "not-the-password-1" }),
    );
    const unknownAddress = await refusalOf(
      post("/sign-in/email", { email: "nobody@company.test", password: "not-the-password-1" }),
    );

    expect(wrongPassword).toMatchObject({ code: "identity_sign_in_refused" });
    expect(unknownAddress).toMatchObject({ code: "identity_sign_in_refused" });
    expect((unknownAddress as { httpStatus: number }).httpStatus).toBe(
      (wrongPassword as { httpStatus: number }).httpStatus,
    );
    expect((unknownAddress as Error).message).toBe((wrongPassword as Error).message);
    expect(db.User).toEqual(before.User);
    expect(db.Account).toEqual(before.Account);
    expect(db.Session).toEqual([]);
  });
});

describe("a deactivated account", () => {
  describe("when it asks for a reset link", () => {
    /** @scenario A deactivated account is sent no reset link and is answered like an unknown address */
    it("sends no mail and answers exactly as it answers an unknown address", async () => {
      const { memory, db, userId } = await seededHolder();
      holderRow({ db, userId }).deactivatedAt = new Date();
      const { post, sent } = transportOver({ memory });

      const deactivated = await post("/request-password-reset", { email: EMAIL });
      const unknown = await post("/request-password-reset", { email: "nobody@company.test" });

      expect(deactivated.status).toBe(200);
      expect(deactivated.status).toBe(unknown.status);
      expect(await deactivated.json()).toEqual(await unknown.json());
      expect(sent).toEqual([]);
      expect(db.VerificationToken).toEqual([]);
    });
  });

  it("sends no unusable link when the account reopens before mail delivery", async () => {
    const { memory, db, userId } = await seededHolder();
    holderRow({ db, userId }).deactivatedAt = new Date();
    const repository = MemoryBetterAuthHooksRepository.create({ memory });
    // The refused link write is the first standing read; the row reopens before the sender's read.
    const reopenedAfterFirstRead = createApiFixture<BetterAuthHooksRepository>({
      getUserForHooks: async (input) => {
        const user = await repository.getUserForHooks(input);
        holderRow({ db, userId }).deactivatedAt = null;
        return user;
      },
    });
    const { post, sent } = transportOver({ memory, repository: reopenedAfterFirstRead });

    expect((await post("/request-password-reset", { email: EMAIL })).status).toBe(200);
    expect(holderRow({ db, userId }).deactivatedAt).toBeNull();
    expect(db.VerificationToken).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("refuses an outstanding link as invalid after the account is erased", async () => {
    const { memory, db, userId } = await seededHolder();
    const { post, requestToken } = transportOver({ memory });
    const token = await requestToken();
    db.User = db.User.filter((user) => user.id !== userId);

    const refusal = await refusalOf(post("/reset-password", { token, newPassword: OLD_PASSWORD }));
    expect(refusal).toMatchObject({ code: "identity_reset_link_invalid", httpStatus: 400 });
    expect(db.Session).toEqual([]);
  });

  describe("when it spends a reset link issued before it was deactivated", () => {
    /** @scenario A deactivated account cannot complete a reset or get a session from one */
    it("refuses the link as invalid, keeps the old password and opens no session", async () => {
      const { memory, db, userId } = await seededHolder();
      const { post, requestToken } = transportOver({ memory });
      const token = await requestToken();
      const credentialBefore = credentialOf(db);
      holderRow({ db, userId }).deactivatedAt = new Date();

      const refusal = await refusalOf(
        post("/reset-password", { token, newPassword: "the-first-new-password" }),
      );

      expect(refusal).toMatchObject({ code: "identity_reset_link_invalid", httpStatus: 400 });
      expect(credentialOf(db)).toEqual(credentialBefore);
      expect(db.Session).toEqual([]);
    });
  });
});
