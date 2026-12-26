/**
 * What a team conversation's access is measured on: an Enterprise organization over the live
 * api and worker, with people of several seats and, per project, a team key and a service key.
 */
import { createHash, createSign, generateKeyPairSync } from "node:crypto";

import { ApiKeyApi, LANGY_TEAM_API_KEY_NAME } from "@langwatch/api-key-contract";
import { AUTHZ_ENGINE_MIGRATION_NAME } from "@langwatch/authz-contract";
import type { LicenseData } from "@langwatch/enterprise-licensing-contract";
import { generate } from "@langwatch/ksuid";
import { LANGY_TEAM_KEY_PERMISSIONS } from "@langwatch/langy-contract";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";

import {
  bootLiveApi,
  type LiveApi,
  type LiveSession,
  removeSeededTraces,
  removeSignedUpRows,
  seedProject,
  seedRestrictedProjectKey,
  signUpSession,
} from "./api-live.fixture.ts";
import {
  langWatchQLEnvironment,
  mapLangWatchQLKeys,
  provisionLangWatchQL,
} from "./live-langwatch-ql.fixture.ts";

const HOUR_MS = 60 * 60 * 1000;
const LANGY_FLAG = "release_langy_enabled";
/** A 32-digit trace id or, cut to 16, a span id: the same for the same label. */
export const hexId = (label: string) => createHash("sha256").update(label).digest("hex");

/** An Enterprise licence signed by a key pair only the caller's suite knows. */
function signedEnterpriseLicense({ ns, privateKey }: { ns: string; privateKey: string }): string {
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

/** Releases Langy for one organization; the answer puts the shared flag row back as it was. */
async function releaseLangyFor({
  prisma,
  organizationId,
}: {
  prisma: PrismaClient;
  organizationId: string;
}): Promise<() => Promise<void>> {
  const where = { key: LANGY_FLAG };
  const before = await prisma.featureFlag.findUnique({ where });
  const rules = [{ match: { organizationId }, enabled: true }];
  await prisma.featureFlag.upsert({
    where,
    create: { key: LANGY_FLAG, enabled: false, rules },
    update: { rules: [...rules, ...((before?.rules as Prisma.InputJsonArray | null) ?? [])] },
  });

  return async () => {
    if (!before) {
      await prisma.featureFlag.deleteMany({ where });
      return;
    }
    const rulesBefore =
      before.rules === null ? Prisma.DbNull : (before.rules as Prisma.InputJsonValue);
    await prisma.featureFlag.update({
      where,
      data: { enabled: before.enabled, rules: rulesBefore },
    });
  };
}

/** Boots the api and worker and founds the organization; `close` takes every row away again. */
export async function openTeamAccessWorld({ prisma }: { prisma: PrismaClient }) {
  const ns = generate("test").toString().toLowerCase();
  const signer = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const query = langWatchQLEnvironment({ suite: "langy_team_access" });
  await provisionLangWatchQL({ environment: query });
  const api: LiveApi = await bootLiveApi({
    withWorker: true,
    environment: { ...query, LANGWATCH_LICENSE_PUBLIC_KEY: signer.publicKey },
  });
  const { id: organizationId } = await prisma.organization.create({
    data: {
      name: `Acme ${ns}`,
      slug: `--test-org-team-access-${ns}`,
      license: signedEnterpriseLicense({ ns, privateKey: signer.privateKey }),
    },
  });
  await prisma.systemMigrationTenantState.create({
    data: {
      migrationName: AUTHZ_ENGINE_MIGRATION_NAME,
      tenantId: organizationId,
      status: "finalized",
      occurredAt: new Date(),
    },
  });
  const team = await prisma.team.create({
    data: { name: "Platform", slug: `--test-team-team-access-${ns}`, organizationId },
  });
  const withdrawLangy = await releaseLangyFor({ prisma, organizationId });
  const userIds: string[] = [];
  const projectIds: string[] = [];

  /** Someone signed in, on this seat, holding this role on the team (an admin: everywhere). */
  async function person({
    name,
    seat,
    roleKey,
  }: {
    name: string;
    seat: "ADMIN" | "MEMBER" | "EXTERNAL";
    roleKey: string;
  }): Promise<LiveSession> {
    const session = await signUpSession({ api, label: name });
    userIds.push(session.userId);
    await prisma.organizationUser.create({
      data: { userId: session.userId, organizationId, role: seat },
    });
    await prisma.grant.create({
      data: {
        id: `grant-${name}-${ns}`,
        organizationId,
        principalType: "USER",
        principalId: session.userId,
        roleKey,
        source: "grants-service",
        scopeType: seat === "ADMIN" ? "ORGANIZATION" : "TEAM",
        scopeId: seat === "ADMIN" ? organizationId : team.id,
        occurredAt: new Date(),
      },
    });
    return session;
  }

  /** A custom role; the answer is the key a grant names it by. */
  async function customRole(permissions: readonly string[]): Promise<string> {
    const id = `role-${hexId(permissions.join()).slice(0, 8)}-${ns}`;
    await prisma.role.create({
      data: {
        id,
        organizationId,
        name: id,
        permissions: [...permissions],
        occurredAt: new Date(),
      },
    });
    return `custom:${id}`;
  }

  /**
   * A project, with the key LangyCredentialService.mintTeamTurnKey asks for in it and an ordinary
   * service key of the same permissions.
   */
  async function project(label: string) {
    const row = await seedProject({ prisma, teamId: team.id, label });
    projectIds.push(row.id);
    await mapLangWatchQLKeys({ projects: [row] });
    const { token } = await api.application.service(ApiKeyApi).createHeld({
      holdKey: `langy-team-conversation:${row.id}:${ns}`,
      key: {
        isSystemManaged: true,
        name: LANGY_TEAM_API_KEY_NAME,
        userId: null,
        createdByUserId: null,
        organizationId,
        permissionMode: "restricted",
        permissions: [...LANGY_TEAM_KEY_PERMISSIONS],
        bindings: [{ role: "CUSTOM", scopeType: "PROJECT", scopeId: row.id }],
        expiresAt: new Date(Date.now() + 6 * HOUR_MS),
      },
    });
    const serviceKey = await seedRestrictedProjectKey({
      prisma,
      organizationId,
      projectId: row.id,
      userId: null,
      permissions: LANGY_TEAM_KEY_PERMISSIONS,
      name: "Pipeline",
    });
    return { id: row.id, teamKey: token, serviceKey };
  }
  type SeededProject = Awaited<ReturnType<typeof project>>;

  /** One request in a project with a team turn's key, or with its service key. */
  async function send({
    at,
    as = "teamKey",
    path,
    body,
  }: {
    at: SeededProject;
    as?: "teamKey" | "serviceKey";
    path: string;
    body?: unknown;
  }) {
    const response = await api.fetch(path, {
      headers: {
        Authorization: `Bearer ${at[as]}`,
        "X-Project-Id": at.id,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.text() };
  }

  async function removeRows() {
    const where = { organizationId };
    await removeSeededTraces({ tenantIds: projectIds });
    for (const projectId of projectIds) {
      await prisma.langyConversationProjection.deleteMany({ where: { projectId } });
    }
    await prisma.auditLog.deleteMany({ where });
    await prisma.role.deleteMany({ where });
    await prisma.roleBinding.deleteMany({ where });
    await prisma.customRole.deleteMany({ where });
    await prisma.apiKey.deleteMany({ where });
    await prisma.systemMigrationTenantState.deleteMany({ where: { tenantId: organizationId } });
    await removeSignedUpRows({ prisma, userIds, organizationIds: [organizationId] });
  }

  return {
    api,
    ns,
    organizationId,
    person,
    customRole,
    project,
    send,
    close: async () => {
      try {
        await api.close();
      } finally {
        await withdrawLangy();
        await removeRows();
      }
    },
  };
}

export type TeamAccessWorld = Awaited<ReturnType<typeof openTeamAccessWorld>>;
export type TeamAccessProject = Awaited<ReturnType<TeamAccessWorld["project"]>>;
