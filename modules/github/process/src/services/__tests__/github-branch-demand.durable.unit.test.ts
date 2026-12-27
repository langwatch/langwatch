import type { AuthzApi } from "@langwatch/authz-contract";
import {
  GithubRepositoryNotAccessibleError,
  type GithubRepository,
} from "@langwatch/github-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
/**
 * @unit
 * @see specs/coding-agent/pull-request-linkage.feature
 */
import { describe, expect, it } from "vitest";

import type {
  GithubAppTokenCache,
  GithubInstallationDetails,
  GithubInstallationToken,
  GithubPullRequestSummary,
} from "../../app/github.app.ts";
import { GithubRateLimitedError } from "../../channels/github-api.channel.ts";
import { MemoryGithubPullRequestsRepository } from "../../repositories/memory/memory.github-pull-requests.repository.ts";
import { MemoryGithubDatabase } from "../../repositories/memory/memory.github.database.ts";
import type { GithubHost } from "../../rules/github-host.rules.ts";
import { GithubBranchDemandService } from "../github-branch-demand.service.ts";
import { GithubBranchMaintenanceService } from "../github-branch-maintenance.service.ts";
import { GithubBranchMappingService } from "../github-branch-mapping.service.ts";
import type { GithubInstallationLookup } from "../github-installation-access.service.ts";
import { createTestProjects } from "./fixtures/github-services.fixture.ts";

const NOW = Date.UTC(2026, 7, 2);
/** Past the lookup lease and the first backoff, when the sweep runs again. */
const LATER = NOW + 16 * 60 * 1000;

const REQUEST = {
  tenantId: "project-1",
  repositoryHost: "github.com",
  repositoryOwner: "acme",
  repositoryName: "gadgets",
  headBranch: "feat/sub",
};

class GithubDotCom implements GithubHost {
  getHost(): string {
    return "github.com";
  }
  getApiBase(): string {
    return "https://api.github.com";
  }
  getWebBase(): string {
    return "https://github.com";
  }
  getAppInstallUrl(): string {
    return "https://github.com/apps/langwatch/installations/new";
  }
  isMappable(repositoryHost: string): boolean {
    return repositoryHost === "github.com";
  }
  normalize(repositoryHost: string): string {
    return repositoryHost.toLowerCase();
  }
}

/** An installation that covers every repository until told otherwise. */
class Installations implements GithubInstallationLookup {
  covers = true;
  findByInstallationId(): Promise<{ organizationId: string } | null> {
    return Promise.resolve(null);
  }
  getInstallationForRepository(input: {
    repositoryFullName: string;
  }): Promise<{ installationId: string; repositoryId: string }> {
    if (!this.covers) {
      return Promise.reject(
        new GithubRepositoryNotAccessibleError({ repositoryFullName: input.repositoryFullName }),
      );
    }
    return Promise.resolve({ installationId: "install-1", repositoryId: "repo-1" });
  }
}

/** GitHub's pull-request listing, failing until told otherwise. */
class AppTokens implements GithubAppTokenCache {
  readonly configured = true;
  failure: Error | null = null;
  listPullRequestsForHead(): Promise<GithubPullRequestSummary[]> {
    if (this.failure) return Promise.reject(this.failure);
    return Promise.resolve([]);
  }
  getInstallation(): Promise<GithubInstallationDetails> {
    return Promise.reject(new Error("not used"));
  }
  mintInstallationToken(): Promise<GithubInstallationToken> {
    return Promise.reject(new Error("not used"));
  }
  listInstallationRepositories(): Promise<GithubRepository[]> {
    return Promise.reject(new Error("not used"));
  }
  getPullRequest(): Promise<GithubPullRequestSummary> {
    return Promise.reject(new Error("not used"));
  }
  readCommitChecks(): ReturnType<GithubAppTokenCache["readCommitChecks"]> {
    return Promise.reject(new Error("not used"));
  }
  computeRepoScopeKey(): string {
    throw new Error("not used");
  }
}

function setup() {
  const repository = MemoryGithubPullRequestsRepository.create({
    memory: MemoryGithubDatabase.create(),
  });
  const installations = new Installations();
  const appTokens = new AppTokens();
  const host = new GithubDotCom();
  const mapping = GithubBranchMappingService.create({
    repository,
    installations,
    appTokens,
    host,
    now: () => NOW,
  });
  const demand = GithubBranchDemandService.create({
    mapping,
    project: createTestProjects({ organizationId: "organization-1" }),
    host,
    now: () => NOW,
  });
  const dueAt = async (atMs: number) =>
    (
      await repository.findRecheckDue({
        now: Temporal.Instant.fromEpochMilliseconds(atMs),
        activeWithinMs: 7 * 24 * 60 * 60 * 1000,
        limit: 50,
      })
    ).map((row) => `${row.repositoryFullName}:${row.headBranch}`);
  const dueLater = () => dueAt(LATER);
  const sweepAt = (atMs: number) =>
    GithubBranchMaintenanceService.create({
      standing: createApiFixture<AuthzApi>({
        getStanding: async () => ({ person: true, organization: true }),
      }),
      repository,
      mapping,
      now: () => atMs,
    });
  return { demand, appTokens, installations, dueAt, dueLater, sweepAt };
}

describe("GitHub branch demand for a branch never seen before", () => {
  describe("when GitHub fails the lookup after the branch is claimed", () => {
    /** @scenario A branch whose first mapping request fails is asked again by the sweep */
    it("leaves the branch due for the sweep once the claim lapses", async () => {
      const { demand, appTokens, dueLater } = setup();
      appTokens.failure = new Error("502 Bad Gateway");

      await demand.request(REQUEST);

      expect(await dueLater()).toEqual(["acme/gadgets:feat/sub"]);
    });

    /** @scenario A branch whose first mapping request fails is asked again by the sweep */
    it("backs the branch off instead of re-asking it on every sweep", async () => {
      const { demand, appTokens, dueAt } = setup();
      appTokens.failure = new Error("502 Bad Gateway");

      await demand.request(REQUEST);

      expect(await dueAt(NOW + 11 * 60 * 1000)).toEqual([]);
    });
  });

  describe("when GitHub rate limits the first lookup", () => {
    /** @scenario A branch whose first mapping request fails is asked again by the sweep */
    it("swallows the limit and leaves the branch due after its backoff", async () => {
      const { demand, appTokens, dueLater } = setup();
      appTokens.failure = new GithubRateLimitedError({ retryAfterSec: 60, resetAt: null });

      await expect(demand.request(REQUEST)).resolves.toBeUndefined();

      expect(await dueLater()).toEqual(["acme/gadgets:feat/sub"]);
    });
  });

  describe("when the connection stops covering a branch the sweep holds", () => {
    /** @scenario A branch whose first mapping request fails is asked again by the sweep */
    it("backs the branch off instead of selecting it on every sweep", async () => {
      const { demand, appTokens, installations, dueAt, sweepAt } = setup();
      appTokens.failure = new Error("502 Bad Gateway");
      await demand.request(REQUEST);
      installations.covers = false;

      await sweepAt(LATER).recheckDueBranches();

      expect(await dueAt(LATER + 60 * 1000)).toEqual([]);
    });
  });

  describe("when the lookup answers that the branch has no pull request", () => {
    it("keeps the branch on the sweep, as before", async () => {
      const { demand, dueLater } = setup();

      await demand.request(REQUEST);

      expect(await dueLater()).toEqual(["acme/gadgets:feat/sub"]);
    });
  });
});
