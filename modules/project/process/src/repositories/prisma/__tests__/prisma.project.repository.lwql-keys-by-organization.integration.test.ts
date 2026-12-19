import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaShutdownService,
  PrismaTenancyGuardService,
  type PrismaConnection,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { createTestLogger } from "@langwatch/test-harness";
/**
 * @vitest-environment node
 * The organisation key read pages by keyset over real rows: a project archived between pages
 * is never skipped, and the governance project is read.
 * @see specs/lwql/isolation.feature
 * @see modules/project/specs/project-service.feature
 */
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaProjectRepository } from "../prisma.project.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

describe.skipIf(!DB_URL)("PrismaProjectRepository.findLwqlKeysByOrganization over Postgres", () => {
  const ns = `lwql-keys-${nanoid(8)}`;
  const connection: PrismaConnection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createTestLogger().logger,
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client as PrismaClient;
  const repository = PrismaProjectRepository.create({ prisma });
  const ids = { organization: "", team: "", other: "", projects: [] as string[], governance: "" };

  beforeAll(async () => {
    const organization = await prisma.organization.create({
      data: { name: `Org ${ns}`, slug: `org-${ns}` },
    });
    ids.organization = organization.id;
    const team = await prisma.team.create({
      data: { name: `Team ${ns}`, slug: `team-${ns}`, organizationId: organization.id },
    });
    ids.team = team.id;
    const otherOrganization = await prisma.organization.create({
      data: { name: `Other ${ns}`, slug: `other-${ns}` },
    });
    const otherTeam = await prisma.team.create({
      data: {
        name: `Other team ${ns}`,
        slug: `other-team-${ns}`,
        organizationId: otherOrganization.id,
      },
    });
    ids.other = otherOrganization.id;
    const base = { language: "python", framework: "openai" };
    for (const label of ["a", "b", "c"]) {
      const project = await prisma.project.create({
        data: {
          ...base,
          teamId: team.id,
          name: label,
          slug: `${label}-${ns}`,
          apiKey: `key-${label}-${ns}`,
        },
      });
      ids.projects.push(project.id);
    }
    const governance = await prisma.project.create({
      data: {
        ...base,
        teamId: team.id,
        name: "Governance",
        slug: `governance-${ns}`,
        apiKey: `key-gov-${ns}`,
        kind: "internal_governance",
      },
    });
    ids.governance = governance.id;
    const foreign = await prisma.project.create({
      data: {
        ...base,
        teamId: otherTeam.id,
        name: "Foreign",
        slug: `foreign-${ns}`,
        apiKey: `key-foreign-${ns}`,
      },
    });
    ids.projects.push(foreign.id);
  });

  afterAll(async () => {
    await prisma.project.deleteMany({ where: { id: { in: [...ids.projects, ids.governance] } } });
    await prisma.team.deleteMany({
      where: { organizationId: { in: [ids.organization, ids.other] } },
    });
    await prisma.organization.deleteMany({ where: { id: { in: [ids.organization, ids.other] } } });
    await PrismaShutdownService.create().shutdown(connection);
  });

  /** In Postgres's id order: its collation, not JavaScript's code-unit sort, orders mixed case. */
  const ownIds = async () => {
    const own = await prisma.project.findMany({
      where: { id: { in: [...ids.projects.slice(0, 3), ids.governance] } },
      select: { id: true },
      orderBy: { id: "asc" },
    });
    return own.map((project) => project.id);
  };

  describe("when an organisation has live projects, a governance project and a foreign neighbour", () => {
    /** @scenario A reconcile inserts every live project's missing row and deletes nothing */
    it("reads the governance project with its key, in id order, for this organisation only", async () => {
      const rows = await repository.findLwqlKeysByOrganization({
        organizationId: ids.organization,
        limit: 50,
      });

      expect(rows.map((row) => row.id)).toEqual(await ownIds());
      expect(rows.map((row) => row.id)).toContain(ids.governance);
      expect(rows.every((row) => row.lwqlKey.length > 0)).toBe(true);
    });
  });

  describe("when a project is archived between two pages", () => {
    /** @scenario A project archived while its organisation's projects are paged is never skipped */
    it("never misses a project that is still live at the end of the read", async () => {
      const own = await ownIds();
      const first = await repository.findLwqlKeysByOrganization({
        organizationId: ids.organization,
        limit: 2,
      });
      const archivedId = own[2] as string;
      await prisma.project.update({ where: { id: archivedId }, data: { archivedAt: new Date() } });
      const second = await repository.findLwqlKeysByOrganization({
        organizationId: ids.organization,
        afterId: first.at(-1)?.id,
        limit: 2,
      });

      const seen = [...first, ...second].map((row) => row.id);
      expect(seen.slice(0, 2)).toEqual(own.slice(0, 2));
      expect(own.filter((id) => id !== archivedId).every((id) => seen.includes(id))).toBe(true);
      expect(second.map((row) => row.id)).not.toContain(archivedId);
    });
  });

  describe("when a key map's foreign tenants are resolved to their organisations", () => {
    /** @scenario A foreign project is found however many of the organisation's own archived projects the key map holds */
    it("names each existing project's organisation in one read, archived included", async () => {
      const [archivedId = "", ownId = "", , foreignId = ""] = ids.projects;
      await prisma.project.update({ where: { id: archivedId }, data: { archivedAt: new Date() } });

      const owners = await repository.findOrganizationIds({
        projectIds: [archivedId, ownId, foreignId, `missing-${ns}`],
      });

      expect(owners.toSorted((a, b) => a.id.localeCompare(b.id))).toEqual(
        [
          { id: archivedId, organizationId: ids.organization },
          { id: ownId, organizationId: ids.organization },
          { id: foreignId, organizationId: ids.other },
        ].toSorted((a, b) => a.id.localeCompare(b.id)),
      );
    });

    /** @scenario Resolving projects to their organisations leaves out a project whose team is gone */
    it("leaves out a project whose team is gone instead of failing the read", async () => {
      const [, ownId = ""] = ids.projects;
      const orphan = await prisma.project.create({
        data: {
          language: "python",
          framework: "openai",
          teamId: `gone-${ns}`,
          name: "Orphan",
          slug: `orphan-${ns}`,
          apiKey: `key-orphan-${ns}`,
        },
      });
      ids.projects.push(orphan.id);

      const owners = await repository.findOrganizationIds({ projectIds: [orphan.id, ownId] });

      expect(owners).toEqual([{ id: ownId, organizationId: ids.organization }]);
    });
  });
});
