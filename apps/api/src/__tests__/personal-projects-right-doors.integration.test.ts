/**
 * The right to look inside personal projects at three doors of the api booted wholly live (§7):
 * the directory token, the "all" key, and an organisation key taking the right over REST.
 * @vitest-environment node
 * @see specs/ai-gateway/governance/personal-project-privacy.feature
 */
import { createSign, generateKeyPairSync } from "node:crypto";

import { AUTHZ_ENGINE_MIGRATION_NAME } from "@langwatch/authz-contract";
import type { LicenseData } from "@langwatch/enterprise-licensing-contract";
import { generate } from "@langwatch/ksuid";
import { Prisma } from "@langwatch/prisma-client/generated";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  bootLiveApi,
  callTrpc,
  type LiveApi,
  type LiveSession,
  liveStoresConfigured,
  openLivePrisma,
  removeSignedUpRows,
  seedOrganization,
  signUpSession,
} from "./api-live.fixture.ts";

const database = liveStoresConfigured
  ? openLivePrisma({ label: "personal-projects-right-doors" })
  : null;
const prisma = database?.prisma as NonNullable<typeof database>["prisma"];

const ns = generate("test").toString().toLowerCase();
const OVERSEER_FLAG = "personal_projects_overseer";
const STATES = ["never opened", "opened"] as const;
type State = (typeof STATES)[number];

const mintedKeySchema = z.object({ token: z.string(), apiKey: z.object({ id: z.string() }) });
const identifiedSchema = z.object({ id: z.string() });

vi.setConfig({ testTimeout: 90_000 });

/** The licence an Enterprise organization holds: signed by a key pair only this suite knows. */
function signedEnterpriseLicense({ privateKey }: { privateKey: string }): string {
  const data: LicenseData = {
    licenseId: `lic-${ns}`,
    version: 1,
    organizationName: `Acme ${ns}`,
    email: "admin@acme.example",
    issuedAt: "2024-01-01T00:00:00Z",
    expiresAt: "2099-12-31T23:59:59Z",
    plan: {
      type: "ENTERPRISE",
      name: "Enterprise",
      maxMembers: 100,
      maxProjects: 500,
      maxMessagesPerMonth: 10_000_000,
      maxWorkflows: 1000,
      maxPrompts: 1000,
      maxEvaluators: 1000,
      maxScenarios: 1000,
      canPublish: true,
    },
  };
  const signature = createSign("SHA256").update(JSON.stringify(data)).sign(privateKey, "base64");

  return Buffer.from(JSON.stringify({ data, signature }), "utf-8").toString("base64");
}

describe.skipIf(!liveStoresConfigured)("given Adam, an admin who does not hold the right", () => {
  const keys = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const organizationIds: Partial<Record<State, string>> = {};
  const userIds: string[] = [];
  let api: LiveApi;
  let adam: LiveSession;
  /** Undefined until setup reads the row; null when it read and there was none. */
  let flagBefore: Awaited<ReturnType<typeof prisma.featureFlag.findUnique>> | undefined;

  function organizationIn(state: State): string {
    const id = organizationIds[state];
    if (!id) throw new Error(`no organization was seeded that is ${state}`);
    return id;
  }
  const connectionIn = (state: State) => `sso-${organizationIn(state)}`;

  /** An Enterprise organization with a directory connection a token can be made for. */
  async function seedEnterprise(state: State) {
    const { organization } = await seedOrganization({
      prisma,
      label: state === "opened" ? "right-opened" : "right-never-opened",
    });
    const organizationId = organization.id;
    organizationIds[state] = organizationId;
    await prisma.organization.update({
      where: { id: organizationId },
      data: { license: signedEnterpriseLicense({ privateKey: keys.privateKey }) },
    });
    const now = new Date();
    await prisma.systemMigrationTenantState.create({
      data: {
        migrationName: AUTHZ_ENGINE_MIGRATION_NAME,
        tenantId: organizationId,
        status: "finalized",
        occurredAt: now,
      },
    });
    await prisma.ssoConnection.create({
      data: {
        id: connectionIn(state),
        organizationId,
        type: "oidc",
        state: "ACTIVE",
        claimedDomains: [],
        approvedDomains: [],
        verifiedDomains: [],
        lapsedDomains: [],
        idpMetadata: {},
        source: "test",
        occurredAt: now,
        lastEventId: `event-${organizationId}`,
        acceptedAt: now,
        projectionVersion: "1",
        createdAt: now,
        updatedAt: now,
      },
    });
  }

  async function seatAdam(organizationId: string) {
    await prisma.organizationUser.create({
      data: { userId: adam.userId, organizationId, role: "ADMIN" },
    });
    await prisma.grant.create({
      data: {
        id: `grant-adam-${organizationId}`,
        organizationId,
        principalType: "USER",
        principalId: adam.userId,
        roleKey: "admin",
        source: "grants-service",
        scopeType: "ORGANIZATION",
        scopeId: organizationId,
        occurredAt: new Date(),
      },
    });
  }

  const asAdam = (path: string, input: unknown) =>
    callTrpc({ api, path, kind: "mutation", input, session: adam });

  /** What one of Adam's requests answered, or the refusal in full. */
  async function answered<T>(path: string, input: unknown, schema: z.ZodType<T>): Promise<T> {
    const answer = await asAdam(path, input);
    expect(answer.status, answer.body).toBe(200);
    return schema.parse(answer.data);
  }

  const keyWithEverything = (state: State, keyType: "personal" | "service", name: string) =>
    answered(
      "apiKey.create",
      {
        organizationId: organizationIn(state),
        name,
        keyType,
        permissionMode: "all",
        bindings: [{ role: "ADMIN", scopeType: "ORGANIZATION", scopeId: organizationIn(state) }],
      },
      mintedKeySchema,
    );

  const isOpen = async (state: State) => {
    const answer = await callTrpc({
      api,
      path: "authz.arePersonalProjectsOpen",
      kind: "query",
      input: { organizationId: organizationIn(state) },
      session: adam,
    });
    return answer.data;
  };

  /** The flag's row is one for the whole database, so it is left as it was found. */
  async function putFlagBack() {
    if (flagBefore === undefined) return;
    const where = { key: OVERSEER_FLAG };
    if (flagBefore === null) {
      await prisma.featureFlag.deleteMany({ where });
      return;
    }
    const { enabled, rules } = flagBefore;
    await prisma.featureFlag.update({
      where,
      data: { enabled, rules: rules === null ? Prisma.DbNull : (rules as Prisma.InputJsonValue) },
    });
  }

  beforeAll(async () => {
    for (const state of STATES) await seedEnterprise(state);
    flagBefore = await prisma.featureFlag.findUnique({ where: { key: OVERSEER_FLAG } });
    const opened = {
      enabled: false,
      rules: [{ match: { organizationId: organizationIn("opened") }, enabled: true }],
    };
    await prisma.featureFlag.upsert({
      where: { key: OVERSEER_FLAG },
      create: { key: OVERSEER_FLAG, ...opened },
      update: opened,
    });
    api = await bootLiveApi({
      withWorker: true,
      environment: { LANGWATCH_LICENSE_PUBLIC_KEY: keys.publicKey },
    });
    adam = await signUpSession({ api, label: "adam" });
    userIds.push(adam.userId);
    for (const state of STATES) await seatAdam(organizationIn(state));
  }, 300_000);

  async function removeSeededRows() {
    const seeded = Object.values(organizationIds);
    if (seeded.length > 0) {
      const where = { organizationId: { in: seeded } };
      await prisma.auditLog.deleteMany({ where });
      await prisma.scimToken.deleteMany({ where });
      await prisma.ssoConnection.deleteMany({ where });
      await prisma.roleBinding.deleteMany({ where });
      await prisma.apiKey.deleteMany({ where });
      await prisma.customRole.deleteMany({ where });
      await prisma.role.deleteMany({ where });
      for (const tenantId of seeded) {
        await prisma.systemMigrationTenantState.deleteMany({ where: { tenantId } });
      }
    }
    await removeSignedUpRows({ prisma, userIds, organizationIds: seeded });
  }

  afterAll(async () => {
    try {
      await api?.close();
    } finally {
      try {
        await putFlagBack();
        await removeSeededRows();
      } finally {
        await database?.close();
      }
    }
  });

  describe.each(STATES)("when the organisation is %s", (state) => {
    /** @scenario PP28h An admin without the right still makes a directory token and an "all" key */
    it("gives him a directory token and a key with every permission", async () => {
      expect(await isOpen(state)).toEqual({ isOpen: state === "opened" });

      const directoryToken = await answered(
        "scimToken.generate",
        { organizationId: organizationIn(state), connectionId: connectionIn(state) },
        z.object({ token: z.string() }),
      );
      const key = await keyWithEverything(state, "personal", "Everything");

      expect(directoryToken.token).not.toBe("");
      expect(key.token).toMatch(/^sk-lw-/);
    });
  });

  describe("when an organisation key with no user takes the right from Vera over REST", () => {
    /** @scenario PP30 Giving and taking the right each leave a row */
    it("writes a row naming the key, whose right it was and the role", async () => {
      const organizationId = organizationIn("opened");
      const vera = await prisma.user.create({
        data: { name: "Vera", email: `vera-${ns}@example.com` },
      });
      userIds.push(vera.id);
      await prisma.organizationUser.create({
        data: { userId: vera.id, organizationId, role: "MEMBER" },
      });
      const key = await keyWithEverything("opened", "service", "Directory cleanup");
      const stored = await prisma.apiKey.findFirst({
        where: { id: key.apiKey.id, organizationId },
      });
      const role = await answered(
        "role.create",
        { organizationId, name: "Overseer", permissions: ["personalProjects:view"] },
        identifiedSchema,
      );
      const grant = await answered(
        "authz.createGrant",
        {
          organizationId,
          grant: {
            principal: { type: "user", id: vera.id },
            roleId: role.id,
            scope: { type: "organization", id: organizationId },
          },
        },
        identifiedSchema,
      );

      const revoked = await api.fetch(`/api/grants/${grant.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${key.token}` },
      });

      expect(revoked.status, await revoked.text()).toBe(200);
      expect(stored?.userId).toBeNull();
      const row = await vi.waitFor(
        () =>
          prisma.auditLog.findFirstOrThrow({
            where: { organizationId, action: "personal_project.right_taken" },
          }),
        { timeout: 30_000, interval: 200 },
      );
      expect(row).toMatchObject({
        userId: `apikey:${key.apiKey.id}`,
        targetKind: "user",
        targetId: vera.id,
        metadata: {
          by: "API key",
          apiKeyId: key.apiKey.id,
          apiKeyName: "Directory cleanup",
          grantId: grant.id,
          roleId: role.id,
          roleName: "Overseer",
        },
      });
    });
  });
});
