/**
 * An agent rotates or revokes one API key after its operator approved it with a passkey
 * (ADR-220), through the real api-key and authz modules, with staff access on Postgres when
 * `LANGWATCH_TEST_DATABASE_URL` names one and on the memory twins always.
 * @see modules/staff-access/specs/staff-access-api-key-rotate.feature
 */
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import { ClientAddress } from "@langwatch/api/policy";
import { createLogger } from "@langwatch/observability";
import type { OrganizationApi } from "@langwatch/organization-contract";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { StaffAccessDoorSession } from "@langwatch/staff-access-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import { PostgresStaffAccessRepositories } from "../../repositories/prisma/prisma.staff-access.repositories.ts";
import type { StaffAccessRepositories } from "../../repositories/staff-access.repositories.ts";
import { apiKeysInMemory } from "./support/staff-access-api-key-store.ts";
import {
  ACME,
  AGENT_IP,
  GLOBEX,
  OLIVIA,
  PEDRO,
  requestBody,
  staffAccessWorld,
  VERIFIER,
  type StaffAccessWorld,
} from "./support/staff-access-world.ts";

type Keys = Awaited<ReturnType<typeof apiKeysInMemory>>;
type Backend = Readonly<{ name: string; repositories: () => StaffAccessRepositories }>;
type Agent = Awaited<ReturnType<StaffAccessWorld["enrol"]>>;
type Action = "rotate" | "revoke";

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

async function doorSession({
  w,
  answer,
}: {
  w: StaffAccessWorld;
  answer: { opsToken?: string | undefined };
}): Promise<StaffAccessDoorSession> {
  const request = new Request("https://app.langwatch.test/api/staff-access/ops/api-key-rotations", {
    headers: { authorization: `Bearer ${answer.opsToken ?? ""}`, "user-agent": "langwatch-cli" },
  });
  ClientAddress.fromTrustedProxies({}).handle({ request, socketAddress: AGENT_IP });
  const caller = await w.app.staffAccessDoor.identify?.({ request });
  return caller?.session as StaffAccessDoorSession;
}

/** A live service key in `organizationId`, as a customer would make it. */
async function customerKey({
  apiKeys,
  organizationId = ACME.id,
  name = "Mirror egress",
  expiresAt = null,
  isSystemManaged = false,
}: {
  apiKeys: ApiKeyApi;
  organizationId?: string;
  name?: string;
  expiresAt?: Date | null;
  isSystemManaged?: boolean;
}) {
  const created = await apiKeys.create({
    name,
    organizationId,
    permissionMode: "all",
    expiresAt,
    isSystemManaged,
    bindings: [{ scopeType: "ORGANIZATION", scopeId: organizationId, role: "MEMBER" }],
  });
  return { id: created.apiKey.id, token: created.token };
}

function pendingRotation({
  w,
  agent,
  apiKeyId,
  action = "rotate",
}: {
  w: StaffAccessWorld;
  agent: Agent;
  apiKeyId: string;
  action?: Action;
}) {
  return w.app.createRequest({
    session: agent.session,
    body: requestBody({
      scopes: ["api-key:rotate"],
      apiKeyAction: { apiKeyId, action },
      reason: "Leaked key",
    }),
  });
}

/** Approved by Olivia with her passkey and ACME typed, redeemed, and read back at the door. */
async function liveRotation({
  w,
  agent,
  apiKeyId,
  action = "rotate",
}: {
  w: StaffAccessWorld;
  agent: Agent;
  apiKeyId: string;
  action?: Action;
}) {
  const created = await pendingRotation({ w, agent, apiKeyId, action });
  await w.approve({
    choice: {
      requestId: created.requestId,
      spendApproved: false,
      typedOrganizationName: ACME.name,
    },
  });
  const answer = await w.app.redeem({
    session: agent.session,
    requestId: created.requestId,
    codeVerifier: VERIFIER,
  });
  return { requestId: created.requestId, answer, session: await doorSession({ w, answer }) };
}

/** A redeemed session of another scope, for the door checks. */
async function liveOther({
  w,
  agent,
  scope,
}: {
  w: StaffAccessWorld;
  agent: Agent;
  scope: "ops:read" | "signup:ban-domain";
}) {
  const created = await w.app.createRequest({
    session: agent.session,
    body: requestBody(
      scope === "ops:read"
        ? { scopes: ["ops:read"] }
        : { scopes: ["signup:ban-domain"], bannedDomains: ["a.example"] },
    ),
  });
  await w.approve({ choice: { requestId: created.requestId, spendApproved: false } });
  const answer = await w.app.redeem({
    session: agent.session,
    requestId: created.requestId,
    codeVerifier: VERIFIER,
  });
  return { session: await doorSession({ w, answer }) };
}

function scenarios(backend: Backend): void {
  let booted: Keys | null = null;
  beforeEach(async () => {
    booted = await apiKeysInMemory();
  });
  afterEach(async () => {
    await booted?.stop();
  });
  const apiKeys = (): ApiKeyApi => {
    if (!booted) throw new Error("the api-key module is booted before each test");
    return booted.apiKeys;
  };
  /** No domain is banned yet, so a ban-domain request can wait for approval beside these. */
  const noBans = createApiFixture<
    Pick<
      OrganizationApi,
      "findBannedEmailDomains" | "findListedBannedEmailDomains" | "banEmailDomains"
    >
  >({ findListedBannedEmailDomains: async () => [] });
  const world = () =>
    staffAccessWorld({ repositories: backend.repositories(), keys: apiKeys(), bans: noBans });
  const resolves = async (token: string) =>
    (await apiKeys().findVerifiedToken({ token }))?.id ?? null;

  describe(`on ${backend.name}`, () => {
    /** @scenario "The approved session rotates exactly the signed key, answers the secret once and ends" */
    it("answers a new secret for the same key, refuses the old one and ends the session", async () => {
      const w = world();
      const key = await customerKey({ apiKeys: apiKeys() });
      const { requestId, session, answer } = await liveRotation({
        w,
        agent: await w.enrol(),
        apiKeyId: key.id,
      });
      expect(answer.opsToken).toEqual(expect.stringMatching(/^lwsa_/));
      expect(answer.apiKey).toBeUndefined();

      const rotated = await w.app.rotateApiKey({
        session,
        body: { apiKeyId: key.id, action: "rotate" },
      });

      expect(rotated).toMatchObject({ apiKeyId: key.id, apiKeyName: "Mirror egress" });
      expect(rotated.token).toEqual(expect.stringMatching(/^sk-lw-/));
      expect(rotated.token).not.toBe(key.token);
      await expect(resolves(key.token)).resolves.toBeNull();
      await expect(resolves(rotated.token ?? "")).resolves.toBe(key.id);
      const [row] = await w.repositories.requests.findById({ id: requestId });
      expect(row?.revokedAt).not.toBeNull();
      const trail = await w.repositories.events.findByRequest({ requestId });
      expect(trail.map((event) => event.permissions)).toEqual([["opsApiKeyRotate:create"]]);
      expect(trail.map((event) => [event.status, event.errorCode])).toEqual([[200, null]]);
      expect(JSON.stringify(trail)).not.toContain(rotated.token);
      const audit = w.state.audit.filter((entry) => entry.action === "staffAccess.apiKeyRotated");
      expect(audit).toMatchObject([
        {
          organizationId: ACME.id,
          actorUserId: OLIVIA,
          targetKind: "apiKey",
          targetId: key.id,
          idempotencyKey: expect.any(String),
          metadata: { approval: requestId, apiKeyName: "Mirror egress" },
        },
      ]);
      expect(JSON.stringify(w.state.audit)).not.toContain(rotated.token);
    });

    /** @scenario "The approved session revokes exactly the signed key" */
    it("revokes the key, answers no secret and records the revocation", async () => {
      const w = world();
      const key = await customerKey({ apiKeys: apiKeys() });
      const { session } = await liveRotation({
        w,
        agent: await w.enrol(),
        apiKeyId: key.id,
        action: "revoke",
      });

      const revoked = await w.app.rotateApiKey({
        session,
        body: { apiKeyId: key.id, action: "revoke" },
      });

      expect(revoked).toEqual({
        apiKeyId: key.id,
        apiKeyName: "Mirror egress",
        action: "revoke",
        token: null,
      });
      await expect(resolves(key.token)).resolves.toBeNull();
      expect((await apiKeys().findById({ id: key.id }))?.revokedAt).not.toBeNull();
      expect(w.state.audit.map((entry) => entry.action)).toContain("staffAccess.apiKeyRevoked");
    });

    /** @scenario "A customer audit row that cannot be written is tried three times and the secret still answered" */
    it("tries the audit row three times and still answers the new secret", async () => {
      const w = world();
      const key = await customerKey({ apiKeys: apiKeys() });
      const { session } = await liveRotation({ w, agent: await w.enrol(), apiKeyId: key.id });
      w.state.auditRefusedFor = { organizationId: ACME.id, action: "staffAccess.apiKeyRotated" };

      const rotated = await w.app.rotateApiKey({
        session,
        body: { apiKeyId: key.id, action: "rotate" },
      });

      expect(w.state.auditRefusedTries).toBe(3);
      await expect(resolves(key.token)).resolves.toBeNull();
      await expect(resolves(rotated.token ?? "")).resolves.toBe(key.id);
    });

    /** @scenario "A body naming another key or another action than the passkey signed is refused" */
    it("refuses another key or action, then still runs the signed write", async () => {
      const w = world();
      const key = await customerKey({ apiKeys: apiKeys() });
      const other = await customerKey({ apiKeys: apiKeys(), name: "CI" });
      const { session } = await liveRotation({ w, agent: await w.enrol(), apiKeyId: key.id });

      for (const body of [
        { apiKeyId: other.id, action: "rotate" as const },
        { apiKeyId: key.id, action: "revoke" as const },
      ]) {
        await expect(codeOf(w.app.rotateApiKey({ session, body }))).resolves.toBe(
          "staff_api_key_action_mismatch",
        );
      }
      await expect(resolves(key.token)).resolves.toBe(key.id);
      await expect(resolves(other.token)).resolves.toBe(other.id);

      const rotated = await w.app.rotateApiKey({
        session,
        body: { apiKeyId: key.id, action: "rotate" },
      });
      expect(rotated.apiKeyId).toBe(key.id);
    });

    /** @scenario "A second write on the same session is refused as ended" */
    it("refuses a second post on the same session and keeps the first secret", async () => {
      const w = world();
      const key = await customerKey({ apiKeys: apiKeys() });
      const { session } = await liveRotation({ w, agent: await w.enrol(), apiKeyId: key.id });
      const first = await w.app.rotateApiKey({
        session,
        body: { apiKeyId: key.id, action: "rotate" },
      });

      await expect(
        codeOf(w.app.rotateApiKey({ session, body: { apiKeyId: key.id, action: "rotate" } })),
      ).resolves.toBe("staff_access_revoked");
      await expect(resolves(first.token ?? "")).resolves.toBe(key.id);
    });

    /** @scenario "A key revoked after approval answers the refusal and spends the approval" */
    it("answers api_key_already_revoked and ends the session", async () => {
      const w = world();
      const key = await customerKey({ apiKeys: apiKeys() });
      const { session, requestId } = await liveRotation({
        w,
        agent: await w.enrol(),
        apiKeyId: key.id,
      });
      await apiKeys().revoke({
        id: key.id,
        organizationId: ACME.id,
        callerUserId: null,
        callerIsAdmin: true,
      });

      await expect(
        codeOf(w.app.rotateApiKey({ session, body: { apiKeyId: key.id, action: "rotate" } })),
      ).resolves.toBe("api_key_already_revoked");
      const [row] = await w.repositories.requests.findById({ id: requestId });
      expect(row?.revokedAt).not.toBeNull();
      const trail = await w.repositories.events.findByRequest({ requestId });
      expect(trail.map((event) => event.errorCode)).toEqual(["api_key_already_revoked"]);
    });

    /** @scenario "A request naming a key that cannot be rotated is refused before approval" */
    it("refuses an unknown, foreign, system or revoked key before asking", async () => {
      const w = world();
      const agent = await w.enrol();
      const foreign = await customerKey({ apiKeys: apiKeys(), organizationId: GLOBEX.id });
      const system = await customerKey({
        apiKeys: apiKeys(),
        name: "Langy session",
        isSystemManaged: true,
      });
      const revoked = await customerKey({ apiKeys: apiKeys(), name: "Old" });
      await apiKeys().revoke({
        id: revoked.id,
        organizationId: ACME.id,
        callerUserId: null,
        callerIsAdmin: true,
      });

      for (const [apiKeyId, code] of [
        ["key_unknown", "staff_api_key_not_found"],
        [foreign.id, "staff_api_key_not_found"],
        [system.id, "staff_api_key_not_found"],
        [revoked.id, "staff_api_key_already_revoked"],
      ] as const) {
        await expect(codeOf(pendingRotation({ w, agent, apiKeyId })), apiKeyId).resolves.toBe(code);
      }
      expect(
        await w.repositories.requests.countSince({
          requesterId: agent.requester.id,
          since: w.state.at.subtract({ hours: 1 }),
        }),
      ).toBe(0);
    });

    /** @scenario "A request to rotate an expired key is refused before approval, revoking it is not" */
    it("refuses rotating an expired key and lets a revoke wait for approval", async () => {
      const w = world();
      const agent = await w.enrol();
      const expired = await customerKey({
        apiKeys: apiKeys(),
        name: "Old CI",
        expiresAt: new Date(w.state.at.subtract({ hours: 24 }).epochMilliseconds),
      });

      await expect(codeOf(pendingRotation({ w, agent, apiKeyId: expired.id }))).resolves.toBe(
        "staff_api_key_expired",
      );
      const revoke = await pendingRotation({ w, agent, apiKeyId: expired.id, action: "revoke" });
      const page = await w.app.getApprovalRequest({
        ...w.operator(OLIVIA),
        requestId: revoke.requestId,
      });
      expect(page).toMatchObject({
        status: "pending",
        apiKeyAction: { apiKeyId: expired.id, apiKeyName: "Old CI", action: "revoke" },
      });
    });

    /** @scenario "Only an api-key session reaches the rotation route" */
    it("answers opsApiKeyRotate:create only to an api-key session", async () => {
      const w = world();
      const agent = await w.enrol();
      const key = await customerKey({ apiKeys: apiKeys() });
      const rotation = await liveRotation({ w, agent, apiKeyId: key.id });
      const read = await liveOther({ w, agent, scope: "ops:read" });
      const ban = await liveOther({ w, agent, scope: "signup:ban-domain" });
      const ask = (session: StaffAccessDoorSession) =>
        w.app.staffAccessDoor.authorizePlatform?.({
          caller: { actor: null, scope: null, session } as never,
          permission: "opsApiKeyRotate:create",
        });

      expect(ask(rotation.session)).toEqual({ permitted: true });
      expect(ask(read.session)).toEqual({ permitted: false });
      expect(ask(ban.session)).toEqual({ permitted: false });
      for (const other of [read, ban]) {
        await expect(
          codeOf(
            w.app.rotateApiKey({
              session: other.session,
              body: { apiKeyId: key.id, action: "rotate" },
            }),
          ),
        ).resolves.toBe("not_found");
      }
      await expect(resolves(key.token)).resolves.toBe(key.id);
    });

    /** @scenario "The approval page shows the key and what will happen to it" */
    it("shows ACME, the key and the effect, and mails the other operators the key", async () => {
      const w = world();
      const key = await customerKey({ apiKeys: apiKeys() });
      const created = await pendingRotation({ w, agent: await w.enrol(), apiKeyId: key.id });

      const page = await w.app.getApprovalRequest({
        ...w.operator(OLIVIA),
        requestId: created.requestId,
      });
      expect(page).toMatchObject({
        scopes: ["api-key:rotate"],
        organizationId: ACME.id,
        organizationName: ACME.name,
        apiKeyAction: { apiKeyId: key.id, apiKeyName: "Mirror egress", action: "rotate" },
        typedNameRequired: { withSpend: true, withoutSpend: true },
      });

      w.state.mail.length = 0;
      await w.approve({
        choice: {
          requestId: created.requestId,
          spendApproved: false,
          typedOrganizationName: ACME.name,
        },
      });
      const approved = w.state.mail.find(
        (mail) => mail.subject === "An operator approved staff access",
      );
      expect(approved?.to).toBe(`${PEDRO}@langwatch.test`);
      expect(approved?.html).toContain(`Mirror egress (${key.id})`);
      expect(approved?.html).toContain("the old secret stops working at once");
    });
  });
}

scenarios({ name: "memory", repositories: () => MemoryStaffAccessRepositories.create() });

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const connection = DB_URL
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:staff-access:test:api-key-rotate"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL, log: ["error"] }))
  : null;

/** Every row these tests write belongs to the two test operators. */
async function removeTestRows(): Promise<void> {
  const prisma = connection?.client;
  if (!prisma) return;
  const owners = { in: [OLIVIA, PEDRO] };
  const requests = await prisma.staffAccessRequest.findMany({
    where: { ownerUserId: owners },
    select: { id: true },
  });
  await prisma.staffAccessEvent.deleteMany({
    where: { requestId: { in: requests.map((request) => request.id) } },
  });
  await prisma.staffAccessRequest.deleteMany({ where: { ownerUserId: owners } });
  await prisma.staffAccessRequester.deleteMany({ where: { ownerUserId: owners } });
  await prisma.staffAccessChallenge.deleteMany({ where: { userId: owners } });
}

describe.skipIf(!connection)("StaffAccessModule API key rotation on Postgres", () => {
  beforeEach(removeTestRows);
  afterAll(async () => {
    await removeTestRows();
    await connection?.client.$disconnect();
  });

  scenarios({
    name: "Postgres",
    repositories: () => {
      if (!connection) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");
      return PostgresStaffAccessRepositories.create({ prisma: connection.client });
    },
  });
});
