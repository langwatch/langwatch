/**
 * A session answers to its person's standing on Better Auth's endpoints too (ADR-210), over a real
 * Better Auth on Postgres and Redis; the user module is a double reading the stored person row.
 * Spec: modules/auth/specs/retired-person-session.feature
 * @vitest-environment node
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { instantiateRepositories } from "@langwatch/process";
import { RedisConnectionService, type RedisConnection } from "@langwatch/redis-client";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi, UserProfile } from "@langwatch/user-contract";
import { hash } from "bcrypt";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { authRepositories } from "../../repositories/auth-repositories.registry.ts";
import { providerAccountIssuer } from "../../rules/provider-account-issuer.rules.ts";
import { presentedSessionCookie } from "../../rules/session-cookie.rules.ts";
import { composedAuth, SEAM_BASE, sessionCookie } from "./support/seam-auth-app.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const REDIS_URL = process.env.LANGWATCH_TEST_REDIS_URL;
const ns = `retired-${randomUUID().slice(0, 8)}`;
const PASSWORD = "correct-horse-battery";
const IDENTITY_ENCRYPTION = {
  encrypt: (value: string) => value,
  decrypt: (value: string) => value,
};

const prisma = PrismaConnectionService.create({
  guard: PrismaTenancyGuardService.create(),
  logger: createLogger("langwatch:auth:test:retired-person-session"),
}).connect(
  PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }),
).client;

/** The stored person, read from Postgres as the user module would answer it. */
const users = createApiFixture<UserApi>(
  {
    hasAnyAccount: async () => true,
    findById: async ({ id }): Promise<UserProfile | null> => {
      const row = await prisma.user.findUnique({ where: { id } });
      if (!row) return null;
      return {
        id: row.id,
        name: row.name,
        email: row.email,
        emailVerified: row.emailVerified,
        image: row.image,
        pendingSsoSetup: row.pendingSsoSetup,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        lastLoginAt: row.lastLoginAt,
        deactivatedAt: row.deactivatedAt,
      };
    },
  },
  "UserApi",
);

async function person(label: string): Promise<{ id: string; email: string }> {
  const email = `${ns}-${label}@company.test`;
  const user = await prisma.user.create({ data: { email, name: label, emailVerified: true } });
  await prisma.account.create({
    data: {
      userId: user.id,
      type: "credential",
      provider: "credential",
      providerAccountId: user.id,
      issuer: providerAccountIssuer({ connectionIssuer: undefined, provider: "credential" }),
      password: await hash(PASSWORD, 4),
    },
  });
  return { id: user.id, email };
}

const listSessions = (cookie: string) =>
  new Request(`${SEAM_BASE}/api/auth/list-sessions`, { headers: { cookie, origin: SEAM_BASE } });

describe.skipIf(!DB_URL || !REDIS_URL)("a retired person's session on Better Auth's door", () => {
  let redis: RedisConnection;
  let auth: Awaited<ReturnType<typeof composedAuth>>;

  beforeAll(async () => {
    redis = new RedisConnectionService().connect({
      url: REDIS_URL,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
    const members = { prisma, redis, rateLimiter: {}, encryption: IDENTITY_ENCRYPTION };
    const repositories = instantiateRepositories(authRepositories, { tier: "live", members });
    auth = await composedAuth({ repositories, users });
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { startsWith: ns } } });
    await prisma.$disconnect();
    await redis?.quit();
  });

  async function signedIn(label: string) {
    const { id, email } = await person(label);
    const response = await auth.call("/sign-in/email", { body: { email, password: PASSWORD } });
    expect(response.status).toBe(200);
    return { id, cookie: sessionCookie(response) };
  }

  describe("when the session row is gone but Better Auth's cached copy stayed", () => {
    /** @scenario A Better Auth endpoint is not handed a session the session check refuses */
    it("answers Better Auth's own endpoint as signed out, though Better Auth alone accepts the copy", async () => {
      const { id, cookie } = await signedIn("copy");
      await prisma.session.deleteMany({ where: { userId: id } });

      const direct = await auth.transport.handler(listSessions(cookie));
      const throughDoor = await auth.app.betterAuthHandshake(listSessions(cookie));

      expect(direct.status).toBe(200);
      expect(throughDoor.status).toBe(401);
    });
  });

  describe("when the person is deactivated while their session row still exists", () => {
    /** @scenario A deactivated person's session reads as nobody while its row still exists */
    it("resolves nobody on the app's door and Better Auth's alike", async () => {
      const { id, cookie } = await signedIn("deactivated");
      await prisma.user.update({ where: { id }, data: { deactivatedAt: new Date() } });

      const poll = await auth.app.getSessionByCookie({ cookie });
      const throughDoor = await auth.app.betterAuthHandshake(listSessions(cookie));

      expect(await prisma.session.count({ where: { userId: id } })).toBeGreaterThan(0);
      expect(poll.document).toBeNull();
      expect(throughDoor.status).toBe(401);
    });
  });

  describe("when all of a person's sessions are ended", () => {
    /** @scenario Ending all of a person's sessions clears every cached copy */
    it("leaves no copy in Redis, so Better Auth alone no longer accepts the cookie", async () => {
      const { id, cookie } = await signedIn("ended");
      const presented = presentedSessionCookie(new Headers({ cookie }));
      const token = presented.kind === "present" ? presented.token : "";
      expect(await redis.get(`better-auth:${token}`)).not.toBeNull();

      await auth.app.revokeAllBrowserSessions({ userId: id });

      expect(await redis.get(`better-auth:${token}`)).toBeNull();
      expect((await auth.transport.handler(listSessions(cookie))).status).toBe(401);
    });
  });
});
