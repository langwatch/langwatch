/**
 * @vitest-environment node
 * A branch's lookup claim records it as not found yet, against a real Postgres.
 * Spec: specs/coding-agent/pull-request-linkage.feature
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
  type PrismaConnection,
} from "@langwatch/prisma-client";
import { Temporal } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaGithubPullRequestsRepository } from "../prisma.github-pull-requests.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const RUN = `claim-${randomUUID()}`;
const ORGANIZATION_ID = `org-${RUN}`;
const REPOSITORY = `acme/${RUN}`;
const HOUR = 60 * 60 * 1000;
const NOW = Temporal.Instant.fromEpochMilliseconds(Date.UTC(2026, 7, 2, 12));

describe.skipIf(!databaseUrl)("given a branch lookup claim", () => {
  let connection: PrismaConnection;
  let repository: PrismaGithubPullRequestsRepository;

  const claim = (headBranch: string) =>
    repository.claimBranchLookup({
      organizationId: ORGANIZATION_ID,
      repositoryHost: "github.com",
      repositoryFullName: REPOSITORY,
      headBranch,
      now: NOW,
      freshMappingMs: HOUR,
      leaseMs: 60 * 1000,
      shouldRecordDemand: true,
    });
  const check = (headBranch: string) =>
    repository.findBranchCheck({
      organizationId: ORGANIZATION_ID,
      repositoryHost: "github.com",
      repositoryFullName: REPOSITORY,
      headBranch,
    });
  const stored = (headBranch: string, prCount: number) =>
    repository.upsertBranchCheck({
      organizationId: ORGANIZATION_ID,
      repositoryHost: "github.com",
      repositoryFullName: REPOSITORY,
      headBranch,
      lastCheckedAt: NOW.subtract({ milliseconds: 2 * HOUR }),
      prCount,
      notFoundAt: null,
      recheckAfter: null,
      attempts: 0,
      lastRequestedAt: NOW.subtract({ milliseconds: 2 * HOUR }),
    });

  beforeAll(async () => {
    if (!databaseUrl) throw new Error("Test database URL is required");
    connection = PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:github-branch-claim:test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }));
    await connection.client.organization.create({
      data: { id: ORGANIZATION_ID, name: `Claim ${RUN}`, slug: RUN },
    });
    repository = PrismaGithubPullRequestsRepository.create(connection.client);
  });

  afterAll(async () => {
    try {
      await connection?.client.githubBranchPullRequestCheck.deleteMany({
        where: { organizationId: ORGANIZATION_ID },
      });
      await connection?.client.organization.deleteMany({ where: { id: ORGANIZATION_ID } });
    } finally {
      await connection?.closeOnce();
    }
  });

  describe("when the branch was never seen", () => {
    it("records it as not found yet, so a failed lookup stays on the sweep", async () => {
      await expect(claim("feat/new")).resolves.toBe(true);

      expect((await check("feat/new"))?.notFoundAt?.epochMilliseconds).toBe(NOW.epochMilliseconds);
    });
  });

  describe("when the branch was claimed before but never answered", () => {
    it("records it as not found yet", async () => {
      await stored("feat/unanswered", 0);

      await expect(claim("feat/unanswered")).resolves.toBe(true);

      expect((await check("feat/unanswered"))?.notFoundAt?.epochMilliseconds).toBe(
        NOW.epochMilliseconds,
      );
    });
  });

  describe("when the branch already has pull requests", () => {
    it("leaves it found", async () => {
      await stored("feat/found", 2);

      await expect(claim("feat/found")).resolves.toBe(true);

      expect((await check("feat/found"))?.notFoundAt).toBeNull();
    });
  });
});
