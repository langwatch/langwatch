import {
  GITHUB_LINKING_PULL_REQUEST_ACTIONS,
  type GithubPullRequestEvent,
} from "@langwatch/github-contract";
import { HandledError } from "@langwatch/handled-error";
import { createLogger } from "@langwatch/observability";
import { Temporal, nowInstant, toEpochMs, type Instant } from "@langwatch/time";

import { type GithubAppTokenCache, type GithubPullRequestSummary } from "../app/github.app.ts";
import { GithubRateLimitedError } from "../channels/github-api.channel.ts";
import type {
  GithubPullRequestsRepository,
  UpsertGithubPullRequestInput,
} from "../repositories/github-pull-requests.repository.ts";
import type { GithubHost } from "../rules/github-host.rules.ts";
import type { GithubInstallationLookup } from "./github-installation-access.service.ts";

const logger = createLogger("langwatch:github:branch-mapping");
const FRESH_MAPPING_MS = 15 * 60 * 1000;
const LOOKUP_CLAIM_LEASE_MS = 60 * 1000;
const REQUEST_TOUCH_MS = 60 * 60 * 1000;
const EMPTY_BACKOFF_MS = [
  15 * 60 * 1000,
  60 * 60 * 1000,
  4 * 60 * 60 * 1000,
  24 * 60 * 60 * 1000,
] as const;
const ACTIVE_BRANCH_MAX_BACKOFF_MS = EMPTY_BACKOFF_MS[0];

type BranchMappingOrigin = "demand" | "sweep";
type BranchAddress = {
  organizationId: string;
  repositoryHost: string;
  repositoryOwner: string;
  repositoryName: string;
  headBranch: string;
};
export type BranchMappingTarget = BranchAddress & {
  origin: BranchMappingOrigin;
};
type BranchScope = {
  organizationId: string;
  repositoryHost: string;
  repositoryFullName: string;
  headBranch: string;
};
type BranchMappingDeps = {
  repository: GithubPullRequestsRepository;
  installations: GithubInstallationLookup;
  appTokens: GithubAppTokenCache;
  host: GithubHost;
  now?: () => number;
};

/** A timestamp as GitHub's REST answer spells it, read through the same lenient parse. */
function instantOf(value: string): Instant {
  return Temporal.Instant.fromEpochMilliseconds(toEpochMs(value));
}

function nowMs(deps: { now?: () => number }): number {
  return deps.now?.() ?? nowInstant().epochMilliseconds;
}

function backoffMsFor(attempts: number): number {
  const index = Math.min(Math.max(attempts - 1, 0), EMPTY_BACKOFF_MS.length - 1);

  return EMPTY_BACKOFF_MS[index]!;
}

/**
 * Asking GitHub which pull requests a branch has, and writing down the answer. This is the half
 * the fleet-wide sweep runs, so its collaborators are the ones the sweep can actually supply:
 * the pull-request rows, the installation that covers a repository, an App token, and the host.
 */
export class GithubBranchMappingService {
  static create(deps: BranchMappingDeps): GithubBranchMappingService {
    return new GithubBranchMappingService(deps);
  }

  private constructor(private readonly deps: BranchMappingDeps) {}

  async applyPullRequestEvent(event: GithubPullRequestEvent): Promise<boolean> {
    const links = GITHUB_LINKING_PULL_REQUEST_ACTIONS.some((action) => action === event.action);
    if (!links) {
      return false;
    }

    const installation = await this.deps.installations.findByInstallationId(event.installationId);
    if (!installation) {
      logger.info(
        { installationId: event.installationId, action: event.action },
        "pull request event has no local installation",
      );

      return false;
    }

    const scope = this.tryScope({
      organizationId: installation.organizationId,
      repositoryHost: this.deps.host.getHost(),
      repositoryOwner: event.repositoryOwner,
      repositoryName: event.repositoryName,
      headBranch: event.headBranch,
    });
    if (!scope) {
      return false;
    }

    await this.recordAnswer({
      scope,
      pullRequests: [event.pullRequest],
      isExhaustive: false,
      origin: "demand",
    });

    return true;
  }

  /**
   * Maps one branch, answering how many pull requests it recorded.
   */
  async map(target: BranchMappingTarget): Promise<number> {
    const scope = this.tryScope(target);
    if (!scope) {
      return 0;
    }

    const covering = await this.deps.installations
      .getInstallationForRepository({
        organizationId: scope.organizationId,
        repositoryFullName: scope.repositoryFullName,
      })
      .catch((error: unknown) => {
        if (HandledError.isHandled(error) && error.code === "github_repo_not_accessible") {
          return undefined;
        }
        throw error;
      });
    if (!covering) {
      // A swept branch the connection no longer covers backs off; with no App, nothing is written.
      if (target.origin === "sweep" && this.deps.appTokens.configured) {
        await this.backOff(scope, target.origin);
      }
      return 0;
    }
    if (!(await this.claim(scope, target.origin))) {
      return 0;
    }

    try {
      const pullRequests = await this.deps.appTokens.listPullRequestsForHead({
        installationId: covering.installationId,
        repositoryId: covering.repositoryId,
        owner: target.repositoryOwner,
        repo: target.repositoryName,
        branch: scope.headBranch,
      });
      await this.recordAnswer({
        scope,
        pullRequests,
        isExhaustive: true,
        origin: target.origin,
      });

      return pullRequests.length;
    } catch (error) {
      await this.recordFailure(scope, error, target.origin);

      return 0;
    }
  }

  /**
   * Pulls a branch's next sweep into the active window. Demand is what this records: a branch
   * somebody just asked about is worth re-asking GitHub about soon, whatever backoff an earlier
   * empty answer had pushed it out to.
   */
  async bringRecheckForward(target: BranchMappingTarget): Promise<void> {
    const scope = this.tryScope(target);
    if (!scope) {
      return;
    }

    await this.deps.repository.bringBranchRecheckForward({
      ...scope,
      dueAt: Temporal.Instant.fromEpochMilliseconds(
        nowMs(this.deps) + ACTIVE_BRANCH_MAX_BACKOFF_MS,
      ),
    });
  }

  /** Pushes a swept branch's next check out without asking GitHub (a suspended organization's). */
  async postpone(target: BranchMappingTarget): Promise<void> {
    const scope = this.tryScope(target);
    if (scope && this.deps.appTokens.configured) await this.backOff(scope, target.origin);
  }

  private tryScope(address: BranchAddress): BranchScope | null {
    if (
      !this.deps.host.isMappable(address.repositoryHost) ||
      !address.headBranch ||
      !address.repositoryOwner ||
      !address.repositoryName
    ) {
      return null;
    }

    return {
      organizationId: address.organizationId,
      repositoryHost: this.deps.host.normalize(address.repositoryHost),
      repositoryFullName: `${address.repositoryOwner}/${address.repositoryName}`,
      headBranch: address.headBranch,
    };
  }

  private async claim(scope: BranchScope, origin: BranchMappingOrigin): Promise<boolean> {
    const now = nowMs(this.deps);
    const claimed = await this.deps.repository.claimBranchLookup({
      ...scope,
      now: Temporal.Instant.fromEpochMilliseconds(now),
      freshMappingMs: FRESH_MAPPING_MS,
      leaseMs: LOOKUP_CLAIM_LEASE_MS,
      shouldRecordDemand: origin === "demand",
    });
    if (claimed || origin !== "demand") {
      return claimed;
    }

    await this.deps.repository.touchBranchCheckRequestedAt({
      ...scope,
      lastRequestedAt: Temporal.Instant.fromEpochMilliseconds(now),
      staleBefore: Temporal.Instant.fromEpochMilliseconds(now - REQUEST_TOUCH_MS),
    });

    return false;
  }

  private async recordAnswer(input: {
    scope: BranchScope;
    pullRequests: readonly GithubPullRequestSummary[];
    isExhaustive: boolean;
    origin: BranchMappingOrigin;
  }): Promise<void> {
    const now = Temporal.Instant.fromEpochMilliseconds(nowMs(this.deps));
    if (input.pullRequests.length > 0) {
      await this.deps.repository.upsertPullRequests({
        pullRequests: input.pullRequests.map((pull) => this.toUpsertInput(input.scope, pull)),
      });
    }

    const existing = await this.deps.repository.findBranchCheck(input.scope);
    const hasPullRequests = input.pullRequests.length > 0;
    const attempts = hasPullRequests ? 0 : (existing?.attempts ?? 0) + 1;
    await this.deps.repository.upsertBranchCheck({
      ...input.scope,
      lastCheckedAt: now,
      prCount: input.isExhaustive
        ? input.pullRequests.length
        : Math.max(existing?.prCount ?? 0, input.pullRequests.length),
      notFoundAt: hasPullRequests ? null : (existing?.notFoundAt ?? now),
      recheckAfter: hasPullRequests ? null : now.add({ milliseconds: backoffMsFor(attempts) }),
      attempts,
      lastRequestedAt: input.origin === "demand" ? now : null,
    });
  }

  private async recordFailure(
    scope: BranchScope,
    error: unknown,
    origin: BranchMappingOrigin,
  ): Promise<void> {
    // Any failure backs off, so a branch GitHub keeps failing is not re-asked on every sweep.
    if (!(error instanceof GithubRateLimitedError)) {
      logger.warn({ error, ...scope }, "branch pull-request mapping failed");
    }
    await this.backOff(scope, origin);
  }

  private async backOff(scope: BranchScope, origin: BranchMappingOrigin): Promise<void> {
    const now = Temporal.Instant.fromEpochMilliseconds(nowMs(this.deps));
    const existing = await this.deps.repository.findBranchCheck(scope);
    const attempts = (existing?.attempts ?? 0) + 1;
    await this.deps.repository.upsertBranchCheck({
      ...scope,
      lastCheckedAt: existing?.lastCheckedAt ?? now,
      prCount: existing?.prCount ?? 0,
      notFoundAt: existing?.notFoundAt ?? null,
      recheckAfter: now.add({ milliseconds: backoffMsFor(attempts) }),
      attempts,
      lastRequestedAt: origin === "demand" ? now : null,
    });
  }

  private toUpsertInput(
    scope: BranchScope,
    pull: GithubPullRequestSummary,
  ): UpsertGithubPullRequestInput {
    return {
      ...scope,
      prNumber: pull.number,
      htmlUrl: pull.htmlUrl,
      title: pull.title,
      state: pull.state,
      isDraft: pull.draft,
      authorLogin: pull.authorLogin,
      prCreatedAt: instantOf(pull.createdAt),
      prClosedAt: pull.closedAt ? instantOf(pull.closedAt) : null,
      prMergedAt: pull.mergedAt ? instantOf(pull.mergedAt) : null,
      prUpdatedAt: instantOf(pull.updatedAt),
    };
  }
}
