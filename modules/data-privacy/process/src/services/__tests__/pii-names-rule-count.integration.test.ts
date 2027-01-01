import { randomUUID } from "node:crypto";

/**
 * @vitest-environment node
 * Which rules count as hiding names, over the archived and live rows Postgres holds.
 * Spec: modules/data-privacy/specs/pii-names-need-price.feature
 */
import type { DataPrivacyPolicy } from "@langwatch/data-privacy-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaDataPrivacyDirectoryRepository } from "../../repositories/prisma/prisma.data-privacy-directory.repository.ts";
import { PrismaDataPrivacyProjectScopeRepository } from "../../repositories/prisma/prisma.data-privacy-project-scope.repository.ts";
import { DataPrivacyProjectScopeService } from "../data-privacy-project-scope.service.ts";
import { PiiNamesRuleCountService } from "../pii-names-rule-count.service.ts";

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createLogger("data-privacy-names-rule-count-test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

function database(): PrismaClient {
  if (connection === null) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");
  return connection.client;
}

describe.skipIf(!databaseUrl)("given archived scopes stored in Postgres", () => {
  const ns = randomUUID();
  const organizationId = `org_names_${ns}`;
  const id = (name: string) => `${name}_${ns}`;

  /** A live project sits in the team and department named "used"; nothing live in "empty". */
  beforeAll(async () => {
    const archivedAt = new Date();
    const slugged = (name: string) => ({ id: id(name), name, slug: id(name) });
    await database().organization.create({
      data: { id: organizationId, name: "Acme", slug: organizationId },
    });
    for (const name of ["used", "empty"]) {
      const row = { organizationId, archivedAt };
      await database().team.create({ data: { ...slugged(`team_${name}`), ...row } });
      await database().department.create({
        data: { id: id(`department_${name}`), name, ...row },
      });
      await database().project.create({
        data: {
          ...slugged(`project_${name}`),
          apiKey: id(`key_${name}`),
          teamId: id(`team_${name}`),
          departmentId: id(`department_${name}`),
          language: "python",
          framework: "openai",
          archivedAt: name === "empty" ? archivedAt : null,
        },
      });
    }
  });

  afterAll(async () => {
    try {
      await cleanupTestRows(database(), [
        ["project", { id: { in: [id("project_used"), id("project_empty")] } }],
        ["organizationUser", { organizationId }],
        ["user", { id: id("owner") }],
        ["department", { organizationId }],
        ["team", { organizationId }],
        ["organization", { id: organizationId }],
      ]);
    } finally {
      await connection?.closeOnce();
    }
  });

  async function countAt(
    scopeType: DataPrivacyPolicy["scopeType"],
    scopeId: string,
    personalOnly = false,
  ) {
    const scopes = DataPrivacyProjectScopeService.create({
      repository: PrismaDataPrivacyProjectScopeRepository.create(database()),
    });
    const directory = PrismaDataPrivacyDirectoryRepository.create(database());
    return PiiNamesRuleCountService.create({ scopes }).count({
      rules: [
        {
          id: "rule",
          organizationId,
          scopeType,
          scopeId,
          personalOnly,
          config: { pii: { level: "strict" } },
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
      directory: await directory.findOrganizationDirectory({ organizationId }),
    });
  }

  /** @scenario "A rule left on something archived does not count as hiding names" */
  it("does not count a rule where no live project is", async () => {
    await expect(countAt("PROJECT", id("project_empty"))).resolves.toBe(0);
    await expect(countAt("TEAM", id("team_empty"))).resolves.toBe(0);
    await expect(countAt("DEPARTMENT", id("department_empty"))).resolves.toBe(0);
  });

  /** @scenario "A rule on an archived team or department counts while a live project sits in it" */
  it("counts a rule that a live project follows", async () => {
    await expect(countAt("PROJECT", id("project_used"))).resolves.toBe(1);
    await expect(countAt("TEAM", id("team_used"))).resolves.toBe(1);
    await expect(countAt("DEPARTMENT", id("department_used"))).resolves.toBe(1);
  });

  /** @scenario "A rule for personal projects on an archived department needs a live personal project" */
  it("counts a rule for personal projects once a personal project follows it", async () => {
    const department = id("department_used");
    await expect(countAt("DEPARTMENT", department, true)).resolves.toBe(0);

    // A personal project sits in its owner's department.
    const ownerUserId = id("owner");
    await database().user.create({ data: { id: ownerUserId, name: "Owner" } });
    await database().organizationUser.create({
      data: { organizationId, userId: ownerUserId, role: "MEMBER", departmentId: department },
    });
    await database().project.update({
      where: { id: id("project_used") },
      data: { isPersonal: true, ownerUserId },
    });

    await expect(countAt("DEPARTMENT", department, true)).resolves.toBe(1);
  });
});
