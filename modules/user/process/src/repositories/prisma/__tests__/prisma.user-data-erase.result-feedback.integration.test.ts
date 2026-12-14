/**
 * @vitest-environment node
 * Postgres erasure of a person's verdicts on stored experiment outputs: the verdict stays without
 * its author, and a deleted project takes its verdicts with it.
 * @see modules/user/specs/data-erasure.feature
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaConnection,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaGdprUserDataEraseRepository } from "../prisma.user-data-erase.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const RUN = `erase-feedback-${randomUUID()}`;

/** The erase is cross-tenant by design, so it runs unscoped. */
class AllowEraseQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

describe.skipIf(!databaseUrl)("Postgres erasure of experiment result feedback", () => {
  let connection: PrismaConnection;
  let ana = "";
  let ben = "";
  let organizationId = "";
  let teamId = "";
  let keptProjectId = "";
  let erasedProjectId = "";
  let startedAt = new Date();
  let createdAts: Date[] = [];

  const verdictRow = ({
    projectId,
    userId,
    resultKey,
  }: {
    projectId: string;
    userId: string;
    resultKey: string;
  }) => ({
    id: `feedback_${randomUUID()}`,
    projectId,
    experimentId: "experiment_1",
    resultKey,
    runId: "run_1",
    rowIndex: 0,
    targetId: "target_a",
    traceId: "trace_1",
    userId,
    verdict: "down",
    comment: "Too curt",
  });

  const repository = () =>
    PrismaGdprUserDataEraseRepository.create({ database: connection.client });

  beforeAll(async () => {
    if (!databaseUrl) throw new Error("Test database URL is required");
    connection = PrismaConnectionService.create({
      guard: new AllowEraseQueries(),
      logger: createLogger("langwatch:user-data-erase:test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }));
    const prisma = connection.client;
    startedAt = new Date();
    ana = (await prisma.user.create({ data: { name: "Ana", email: `ana@${RUN}.test` } })).id;
    ben = (await prisma.user.create({ data: { name: "Ben", email: `ben@${RUN}.test` } })).id;
    createdAts = (
      await prisma.user.findMany({ where: { id: { in: [ana, ben] } }, select: { createdAt: true } })
    ).map((account) => account.createdAt);
    organizationId = (await prisma.organization.create({ data: { name: RUN, slug: RUN } })).id;
    teamId = (await prisma.team.create({ data: { name: RUN, slug: RUN, organizationId } })).id;
    const projects = await Promise.all(
      ["kept", "erased"].map((suffix) =>
        prisma.project.create({
          data: {
            name: `${RUN}-${suffix}`,
            slug: `${RUN}-${suffix}`,
            apiKey: `${RUN}-${suffix}`,
            teamId,
            language: "typescript",
            framework: "other",
          },
        }),
      ),
    );
    keptProjectId = projects[0]!.id;
    erasedProjectId = projects[1]!.id;
    await prisma.experimentResultFeedback.createMany({
      data: [
        verdictRow({ projectId: keptProjectId, userId: ana, resultKey: "v1:ana-kept" }),
        verdictRow({ projectId: keptProjectId, userId: ben, resultKey: "v1:ben-kept" }),
        verdictRow({ projectId: erasedProjectId, userId: ben, resultKey: "v1:ben-erased" }),
      ],
    });
  });

  afterAll(async () => {
    const prisma = connection.client;
    const projectId = { in: [keptProjectId, erasedProjectId] };
    await prisma.experimentResultFeedback.deleteMany({ where: { projectId } });
    await prisma.processManagerOutbox.deleteMany({ where: { tenantId: { in: [ana, ben] } } });
    // Only the history this suite's erasures wrote: the accounts' creation times, since its start.
    await prisma.userErasure.deleteMany({
      where: {
        erasedAt: { gte: startedAt },
        accountCreatedAt: { in: createdAts },
      },
    });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.team.deleteMany({ where: { id: teamId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.user.deleteMany({ where: { id: { in: [ana, ben] } } });
    await prisma.$disconnect();
  });

  /** @scenario "Erasing a user in Postgres detaches only their verdicts and keeps the rows" */
  it("detaches only the erased person's verdicts and keeps the rows", async () => {
    await repository().eraseUserAndOwnedResources({
      userId: ana,
      projectIds: [],
      soleOwnedTeamIds: [],
      soleOwnedOrgIds: [],
    });

    const rows = await connection.client.experimentResultFeedback.findMany({
      where: { projectId: keptProjectId },
      orderBy: { resultKey: "asc" },
    });
    expect(rows.map((row) => [row.resultKey, row.userId, row.comment])).toEqual([
      ["v1:ana-kept", null, "Too curt"],
      ["v1:ben-kept", ben, "Too curt"],
    ]);
  });

  /** @scenario "Erasing a project deletes the verdicts given inside it" */
  it("deletes the verdicts of an erased project and no other", async () => {
    await repository().eraseUserAndOwnedResources({
      userId: ben,
      projectIds: [erasedProjectId],
      soleOwnedTeamIds: [],
      soleOwnedOrgIds: [],
    });

    const rows = await connection.client.experimentResultFeedback.findMany({
      where: { projectId: { in: [keptProjectId, erasedProjectId] } },
      orderBy: { resultKey: "asc" },
    });
    expect(rows.map((row) => [row.projectId, row.resultKey])).toEqual([
      [keptProjectId, "v1:ana-kept"],
      [keptProjectId, "v1:ben-kept"],
    ]);
  });
});
