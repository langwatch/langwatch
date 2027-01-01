/**
 * @vitest-environment node
 * A personal project's own old key refusal is stamped once on the project's row, over real
 * Postgres, and closing the notice is stamped once too.
 * @see modules/project/specs/legacy-key-refusal-notice.feature
 */
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
  type PrismaConnection,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { createTestLogger } from "@langwatch/test-harness";
import { Temporal, toDate } from "@langwatch/time";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaProjectRepository } from "../prisma.project.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

describe.skipIf(!DB_URL)("PrismaProjectRepository legacy key refusal over Postgres", () => {
  const ns = `project-legacy-refusal-${nanoid(8)}`;
  const connection: PrismaConnection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createTestLogger().logger,
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client as PrismaClient;
  const repository = PrismaProjectRepository.create({ prisma });
  const ids = { organization: "", team: "", project: "" };

  beforeAll(async () => {
    const organization = await prisma.organization.create({
      data: { name: `Org ${ns}`, slug: `org-${ns}` },
    });
    ids.organization = organization.id;
    const team = await prisma.team.create({
      data: { name: `Team ${ns}`, slug: `team-${ns}`, organizationId: organization.id },
    });
    ids.team = team.id;
    const project = await prisma.project.create({
      data: {
        teamId: team.id,
        language: "python",
        framework: "openai",
        name: `App ${ns}`,
        slug: `app-${ns}`,
        apiKey: `key-app-${ns}`,
      },
    });
    ids.project = project.id;
  });

  afterAll(async () => {
    await prisma.project.deleteMany({ where: { id: ids.project } });
    await prisma.team.deleteMany({ where: { id: ids.team } });
    await prisma.organization.deleteMany({ where: { id: ids.organization } });
    await prisma.$disconnect();
  });

  it("keeps the first refusal and the first closing, whatever comes after", async () => {
    const first = Temporal.Instant.from("2026-12-29T08:00:00Z");
    const later = Temporal.Instant.from("2026-12-30T08:00:00Z");

    await expect(repository.getLegacyApiKeyRefusal({ projectId: ids.project })).resolves.toEqual({
      refusedAt: null,
      noticeClosedAt: null,
    });
    await repository.markLegacyApiKeyRefused({ projectId: ids.project, at: first });
    await repository.markLegacyApiKeyRefused({ projectId: ids.project, at: later });
    await repository.closeLegacyApiKeyNotice({ projectId: ids.project, at: first });
    await repository.closeLegacyApiKeyNotice({ projectId: ids.project, at: later });

    const refusal = await repository.getLegacyApiKeyRefusal({ projectId: ids.project });
    expect(refusal.refusedAt && toDate(refusal.refusedAt)).toEqual(toDate(first));
    expect(refusal.noticeClosedAt && toDate(refusal.noticeClosedAt)).toEqual(toDate(first));
  });

  /** @scenario "The project still reads back once it carries a refusal" */
  it("still reads the project back once it carries a refusal and a closing", async () => {
    const at = Temporal.Instant.from("2026-12-29T08:00:00Z");
    await repository.markLegacyApiKeyRefused({ projectId: ids.project, at });
    await repository.closeLegacyApiKeyNotice({ projectId: ids.project, at });

    const project = await repository.findById(ids.project);

    expect(project?.id).toBe(ids.project);
    expect(project).not.toHaveProperty("legacyApiKeyRefusedAt");
    expect(project).not.toHaveProperty("legacyApiKeyNoticeClosedAt");
  });

  it("refuses to read a project that is not there", async () => {
    await expect(
      repository.getLegacyApiKeyRefusal({ projectId: `missing-${ns}` }),
    ).rejects.toMatchObject({ code: "project_not_found" });
  });
});
