import { generateKeyPairSync } from "node:crypto";

import type { AuthzApi } from "@langwatch/authz-contract";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
/**
 * Tests that branch-refresh sweep works with just a database, without the
 * full GitHub API composition.
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { prismaDouble } from "@langwatch/test-harness/client-doubles/prisma";
import { afterEach, describe, expect, it, vi } from "vitest";

import { unansweredRedisRepositories } from "../../__tests__/support/github-unanswered-redis.support.ts";
import { GithubModule } from "../../app/github.app.ts";
import { HttpGithubApiAdapter } from "../../channels/http/http.github-api.channel.ts";
import { PrismaGithubInstallationsRepository } from "../../repositories/prisma/prisma.github-installations.repository.ts";
import { PrismaGithubPullRequestsRepository } from "../../repositories/prisma/prisma.github-pull-requests.repository.ts";
import { githubHostOf } from "../../rules/github-host.rules.ts";

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

const DUE_BRANCH = {
  organizationId: "organization-1",
  repositoryHost: "github.com",
  repositoryFullName: "acme/refunds",
  headBranch: "feat/refunds",
  lastCheckedAt: new Date("2026-08-01T00:00:00.000Z"),
  prCount: 0,
  notFoundAt: new Date("2026-08-01T00:00:00.000Z"),
  recheckAfter: new Date("2026-08-01T00:15:00.000Z"),
  attempts: 1,
  lastRequestedAt: new Date("2026-08-01T00:00:00.000Z"),
};

const PULL_REQUEST = {
  number: 7,
  html_url: "https://github.com/acme/refunds/pull/7",
  title: "Refunds",
  state: "open",
  draft: false,
  merged_at: null,
  closed_at: null,
  created_at: "2026-08-01T00:00:00.000Z",
  updated_at: "2026-08-02T00:00:00.000Z",
  user: { login: "someone" },
};

type Written = { model: string; args: Record<string, unknown> };

/** A Prisma stand-in holding one due branch and one installation. */
function database(over: { due?: (typeof DUE_BRANCH)[]; claimed?: number } = {}) {
  const writes: Written[] = [];
  const write = (model: string) => async (args: Record<string, unknown>) => {
    writes.push({ model, args });
    return model.endsWith("updateMany") ? { count: 0 } : {};
  };

  return {
    writes,
    client: prismaDouble({
      githubInstallation: {
        findMany: async () => [
          {
            installationId: "install-1",
            organizationId: "organization-1",
            accountLogin: "acme",
            accountType: "Organization",
            accountId: "1",
            repositorySelection: "selected",
            repositories: [{ id: "42", fullName: "acme/refunds" }],
            suspendedAt: null,
            createdAt: new Date(0),
            updatedAt: new Date(0),
          },
        ],
      },
      githubPullRequest: {
        findMany: async () => [],
        updateMany: write("githubPullRequest.updateMany"),
        create: write("githubPullRequest.create"),
      },
      githubBranchPullRequestCheck: {
        findMany: async () => over.due ?? [DUE_BRANCH],
        findUnique: async () => null,
        updateMany: write("githubBranchPullRequestCheck.updateMany"),
        upsert: write("githubBranchPullRequestCheck.upsert"),
      },
      $executeRaw: async () => over.claimed ?? 1,
    }),
  };
}

/** GitHub, reduced to the token mint and the branch's pull requests. */
function githubApi() {
  const paths: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    paths.push(new URL(url).pathname + new URL(url).search);
    if (url.includes("access_tokens")) {
      return Response.json({ token: "ghs_1", expires_at: "2026-08-02T01:00:00.000Z" });
    }
    return Response.json([PULL_REQUEST]);
  });
  return paths;
}

const standing = (stands: boolean): AuthzApi["getStanding"] => {
  return async () => ({ person: true, organization: stands });
};

function sweep(client: PrismaClient, getStanding: AuthzApi["getStanding"] = standing(true)) {
  return GithubModule.composeBranchMaintenance({
    standing: createApiFixture<AuthzApi>({ getStanding }),
    repositories: {
      ...unansweredRedisRepositories(),
      installations: PrismaGithubInstallationsRepository.create(client),
      pullRequests: PrismaGithubPullRequestsRepository.create(client),
    },
    api: HttpGithubApiAdapter.create("1234", privateKey, githubHostOf()),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the GitHub branch sweep composed from Postgres alone", () => {
  describe("given a due branch and an installation that covers it", () => {
    /** @scenario "The branch sweep runs without an organization or a project service" */
    it("maps the branch and stores the pull request it found", async () => {
      const { client, writes } = database();
      const paths = githubApi();

      await expect(sweep(client).recheckDueBranches()).resolves.toBe(1);

      expect(paths).toEqual([
        "/app/installations/install-1/access_tokens",
        "/repos/acme/refunds/pulls?head=acme%3Afeat%2Frefunds&state=all&per_page=50",
      ]);
      expect(
        writes.find((entry) => entry.model === "githubPullRequest.create")?.args.data,
      ).toMatchObject({
        organizationId: "organization-1",
        repositoryFullName: "acme/refunds",
        headBranch: "feat/refunds",
        prNumber: 7,
      });
    });

    /** @scenario "The branch sweep records what it found against the branch" */
    it("clears the branch's not-found bookkeeping once it maps", async () => {
      const { client, writes } = database();
      githubApi();

      await sweep(client).recheckDueBranches();

      const check = writes.find((entry) => entry.model === "githubBranchPullRequestCheck.upsert")
        ?.args.create as Record<string, unknown> | undefined;
      expect(check).toMatchObject({ prCount: 1, notFoundAt: null, recheckAfter: null });
    });
  });

  describe("given a due branch of an organization nobody stands in", () => {
    /** @scenario "The sweep asks GitHub nothing for a suspended organization" */
    it("asks GitHub nothing and pushes the branch's next re-check out", async () => {
      const { client, writes } = database();
      const paths = githubApi();

      await expect(sweep(client, standing(false)).recheckDueBranches()).resolves.toBe(1);

      expect(paths).toEqual([]);
      expect(writes.filter((entry) => entry.model.startsWith("githubPullRequest."))).toEqual([]);
      const check = writes.find((entry) => entry.model === "githubBranchPullRequestCheck.upsert")
        ?.args.update as { recheckAfter?: Date } | undefined;
      expect(check?.recheckAfter?.getTime()).toBeGreaterThan(DUE_BRANCH.recheckAfter.getTime());
    });
  });

  describe("given several due branches of one organization", () => {
    it("reads the organization's standing once", async () => {
      const due = [DUE_BRANCH, { ...DUE_BRANCH, headBranch: "feat/ledger" }];
      const { client } = database({ due });
      githubApi();
      const getStanding = vi.fn(standing(true));

      await expect(sweep(client, getStanding).recheckDueBranches()).resolves.toBe(2);

      expect(getStanding.mock.calls).toEqual([
        [{ organizationId: "organization-1", userId: null }],
      ]);
    });
  });

  describe("given a due branch of an organization whose standing cannot be read", () => {
    /** @scenario "The sweep waits when an organization's standing cannot be read" */
    it("fails the pass, asks GitHub nothing and leaves the branch due", async () => {
      const { client, writes } = database();
      const paths = githubApi();
      const unreadable = new Error("standing unreadable");

      await expect(
        sweep(client, () => Promise.reject(unreadable)).recheckDueBranches(),
      ).rejects.toBe(unreadable);

      expect(paths).toEqual([]);
      expect(writes).toEqual([]);
    });
  });

  describe("given no GitHub App credentials", () => {
    /** @scenario "A sweep without App credentials asks GitHub nothing" */
    it("asks GitHub nothing and writes nothing, rather than failing", async () => {
      const { client, writes } = database();
      const paths = githubApi();
      const uncredentialed = GithubModule.composeBranchMaintenance({
        standing: createApiFixture<AuthzApi>({
          getStanding: async () => ({ person: true, organization: true }),
        }),
        repositories: {
          ...unansweredRedisRepositories(),
          installations: PrismaGithubInstallationsRepository.create(client),
          pullRequests: PrismaGithubPullRequestsRepository.create(client),
        },
        api: HttpGithubApiAdapter.create("", "", githubHostOf()),
      });

      await expect(uncredentialed.recheckDueBranches()).resolves.toBe(1);

      expect(paths).toEqual([]);
      expect(writes).toEqual([]);
    });

    /** @scenario "The retention prune runs without App credentials" */
    it("still prunes bookkeeping past the activity horizon", async () => {
      const { client } = database();
      const uncredentialed = GithubModule.composeBranchMaintenance({
        standing: createApiFixture<AuthzApi>({
          getStanding: async () => ({ person: true, organization: true }),
        }),
        repositories: {
          ...unansweredRedisRepositories(),
          installations: PrismaGithubInstallationsRepository.create(client),
          pullRequests: PrismaGithubPullRequestsRepository.create(client),
        },
        api: HttpGithubApiAdapter.create("", "", githubHostOf()),
      });

      await expect(uncredentialed.pruneStaleBranchLinkage()).resolves.toEqual({
        branchChecks: 1,
      });
    });
  });
});
