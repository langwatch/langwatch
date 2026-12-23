/**
 * Acme and Birch on the live stores: the people, keys, projects and grants of the Background of
 * personal-project-privacy.feature, written as the product stores them.
 */
import { createHash, randomBytes } from "node:crypto";

import { API_KEY_PREFIX } from "@langwatch/api-key-contract";
import { AUTHZ_ENGINE_MIGRATION_NAME } from "@langwatch/authz-contract";
import { generate } from "@langwatch/ksuid";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";

import {
  type LiveSession,
  removeSeededTraces,
  removeSignedUpRows,
  seedOrganization,
  seedProject,
} from "./api-live.fixture.ts";

export const OVERSEER_FLAG = "personal_projects_overseer";
export const PEOPLE = [
  "olive",
  "adam",
  "gwen",
  "dina",
  "mia",
  "vera",
  "ada",
  "bruno",
  "bea",
] as const;
export type Person = (typeof PEOPLE)[number];
export type LiveKey = Readonly<{ id: string; token: string }>;
export type LiveProject = Awaited<ReturnType<typeof seedProject>>;

const ADMINS: readonly Person[] = ["adam", "ada", "bruno"];

/** Everything the doors are asked about; `remove` takes every seeded row away again. */
export async function seedAcmeAndBirch({
  prisma,
  sessions,
  license,
}: {
  prisma: PrismaClient;
  sessions: Readonly<Record<Person, LiveSession>>;
  license: string;
}) {
  const ns = generate("test").toString().toLowerCase();
  const idOf = (person: Person) => sessions[person].userId;

  async function organization(label: string) {
    const seeded = await seedOrganization({ prisma, label });
    await prisma.organization.update({ where: { id: seeded.organization.id }, data: { license } });
    await prisma.systemMigrationTenantState.create({
      data: {
        migrationName: AUTHZ_ENGINE_MIGRATION_NAME,
        tenantId: seeded.organization.id,
        status: "finalized",
        occurredAt: new Date(),
      },
    });
    return seeded;
  }
  const acme = await organization("acme");
  const birch = await organization("birch");
  const acmeId = acme.organization.id;
  const birchId = birch.organization.id;

  const grant = ({
    organizationId = acmeId,
    ...row
  }: {
    organizationId?: string;
    principalType: "USER" | "GROUP" | "API_KEY";
    principalId: string;
    roleKey: string;
    scopeType?: "ORGANIZATION" | "TEAM";
    scopeId?: string;
  }) =>
    prisma.grant.create({
      data: {
        id: `grant_${generate("test").toString()}`,
        organizationId,
        source: "grants-service",
        scopeType: "ORGANIZATION",
        scopeId: organizationId,
        occurredAt: new Date(),
        ...row,
      },
    });

  async function role(name: string, permissions: string[]): Promise<string> {
    const id = `role_${name}_${ns}`;
    await prisma.role.create({
      data: { id, organizationId: acmeId, name, permissions, occurredAt: new Date() },
    });
    return `custom:${id}`;
  }

  async function personalProject(person: Person, organizationId = acmeId): Promise<LiveProject> {
    const owned = { isPersonal: true, ownerUserId: idOf(person) };
    const team = await prisma.team.create({
      data: { name: person, slug: `--test-${person}-${ns}`, organizationId, ...owned },
    });
    const project = await seedProject({ prisma, teamId: team.id, label: person });
    await prisma.project.update({ where: { id: project.id }, data: owned });
    await grant({
      organizationId,
      principalType: "USER",
      principalId: idOf(person),
      roleKey: "admin",
      scopeType: "TEAM",
      scopeId: team.id,
    });
    return project;
  }

  /** A key granted everything on its organization; what its user lacks still caps it. */
  async function key({
    name,
    user,
    madeBy,
    organizationId = acmeId,
  }: {
    name: string;
    user: Person | null;
    madeBy: Person;
    organizationId?: string;
  }): Promise<LiveKey> {
    const lookupId = randomBytes(8).toString("hex");
    const secret = randomBytes(24).toString("hex");
    const { id } = await prisma.apiKey.create({
      data: {
        name,
        lookupId,
        hashedSecret: createHash("sha256").update(secret).digest("hex"),
        userId: user ? idOf(user) : null,
        createdByUserId: idOf(madeBy),
        organizationId,
      },
    });
    await grant({ organizationId, principalType: "API_KEY", principalId: id, roleKey: "admin" });
    return { id, token: `${API_KEY_PREFIX}${lookupId}_${secret}` };
  }

  for (const person of PEOPLE) {
    const organizationId = person === "bruno" || person === "bea" ? birchId : acmeId;
    const isAdmin = ADMINS.includes(person);
    await prisma.organizationUser.create({
      data: { userId: idOf(person), organizationId, role: isAdmin ? "ADMIN" : "MEMBER" },
    });
    if (isAdmin) {
      await grant({
        organizationId,
        principalType: "USER",
        principalId: idOf(person),
        roleKey: "admin",
      });
    }
  }

  const group = await prisma.group.create({
    data: {
      organizationId: acmeId,
      name: "Admins",
      slug: `admins-${ns}`,
      members: { create: { userId: idOf("gwen") } },
    },
  });
  await grant({ principalType: "GROUP", principalId: group.id, roleKey: "admin" });
  const overseer = await role("Overseer", ["personalProjects:view"]);
  for (const [person, roleKey] of [
    ["dina", await role("Manager", ["organization:manage", "traces:view"])],
    ["mia", await role("Analyst", ["analytics:view", "traces:view", "project:view"])],
    ["vera", overseer],
    ["ada", overseer],
  ] as const) {
    await grant({ principalType: "USER", principalId: idOf(person), roleKey });
  }

  const projects = {
    shop: acme.project,
    olives: await personalProject("olive"),
    mias: await personalProject("mia"),
    beas: await personalProject("bea", birchId),
  };
  const inBirch = { organizationId: birchId, madeBy: "bruno" } as const;
  const keys = {
    olives: await key({ name: "Olive's own", user: "olive", madeBy: "olive" }),
    adams: await key({ name: "Adam's own", user: "adam", madeBy: "adam" }),
    service: await key({ name: "Pipeline", user: null, madeBy: "adam" }),
    forOlive: await key({ name: "Made for Olive", user: "olive", madeBy: "adam" }),
    forAda: await key({ name: "Made for Ada", user: "ada", madeBy: "adam" }),
    mias: await key({ name: "Mia's own", user: "mia", madeBy: "mia" }),
    brunos: await key({ name: "Bruno's own", user: "bruno", ...inBirch }),
    birchService: await key({ name: "Birch pipeline", user: null, ...inBirch }),
  };

  async function remove() {
    const organizationIds = [acmeId, birchId];
    const where = { organizationId: { in: organizationIds } };
    const projectIds = Object.values(projects).map(({ id }) => id);
    await removeSeededTraces({ tenantIds: projectIds });
    await prisma.dashboard.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.auditLog.deleteMany({ where });
    await prisma.traceErasureRequest.deleteMany({ where });
    await prisma.retentionPolicy.deleteMany({ where });
    await prisma.storedObjectOwner.deleteMany({ where: { tenantId: { in: projectIds } } });
    await prisma.storedObject.deleteMany({ where: { tenantId: { in: projectIds } } });
    await prisma.roleBinding.deleteMany({ where });
    await prisma.apiKey.deleteMany({ where });
    await prisma.customRole.deleteMany({ where });
    await prisma.role.deleteMany({ where });
    await prisma.group.deleteMany({ where });
    for (const tenantId of organizationIds) {
      await prisma.systemMigrationTenantState.deleteMany({ where: { tenantId } });
    }
    await removeSignedUpRows({ prisma, userIds: PEOPLE.map(idOf), organizationIds });
  }

  return { acmeId, birchId, projects, keys, idOf, remove };
}

/** The operators' flag: opened for the organizations named, off everywhere else. */
export async function openOverseerAccessFor({
  prisma,
  organizationIds,
}: {
  prisma: PrismaClient;
  organizationIds: readonly string[];
}): Promise<void> {
  const row = {
    enabled: false,
    rules: organizationIds.map((organizationId) => ({ match: { organizationId }, enabled: true })),
  };
  await prisma.featureFlag.upsert({
    where: { key: OVERSEER_FLAG },
    create: { key: OVERSEER_FLAG, ...row },
    update: row,
  });
}

/** Remembers the flag's one row, shared by the whole database; the answer puts it back. */
export async function rememberOverseerFlag({
  prisma,
}: {
  prisma: PrismaClient;
}): Promise<() => Promise<void>> {
  const where = { key: OVERSEER_FLAG };
  const before = await prisma.featureFlag.findUnique({ where });
  return async () => {
    if (!before) {
      await prisma.featureFlag.deleteMany({ where });
      return;
    }
    const rules = before.rules === null ? Prisma.DbNull : (before.rules as Prisma.InputJsonValue);
    await prisma.featureFlag.update({ where, data: { enabled: before.enabled, rules } });
  };
}
