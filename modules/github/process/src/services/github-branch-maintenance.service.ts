import type { AuthzApi } from "@langwatch/authz-contract";
import { Temporal, nowInstant } from "@langwatch/time";

import type { GithubPullRequestsRepository } from "../repositories/github-pull-requests.repository.ts";
import type {
  BranchMappingTarget,
  GithubBranchMappingService,
} from "./github-branch-mapping.service.ts";

const ACTIVE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

type GithubBranchMaintenanceDeps = {
  repository: GithubPullRequestsRepository;
  mapping: GithubBranchMappingService;
  standing: Pick<AuthzApi, "getStanding">;
  now?: () => number;
};

export type GithubBranchMaintenance = Pick<
  GithubBranchMaintenanceService,
  "recheckDueBranches" | "pruneStaleBranchLinkage"
>;

export class GithubBranchMaintenanceService {
  static create(deps: GithubBranchMaintenanceDeps): GithubBranchMaintenanceService {
    return new GithubBranchMaintenanceService(deps);
  }

  private constructor(private readonly deps: GithubBranchMaintenanceDeps) {}

  async recheckDueBranches(): Promise<number> {
    const now = this.deps.now?.() ?? nowInstant().epochMilliseconds;
    const due = await this.deps.repository.findRecheckDue({
      now: Temporal.Instant.fromEpochMilliseconds(now),
      activeWithinMs: ACTIVE_WINDOW_MS,
      limit: 50,
    });

    const standings = new Map<string, Promise<boolean>>();
    for (const row of due) {
      const target = this.tryTarget(row);
      if (!target) continue;
      // One read per organisation, however many of its branches are due.
      const stands = standings.get(target.organizationId) ?? this.organizationStands(target);
      standings.set(target.organizationId, stands);
      // Postponed, not passed over: the pass takes the oldest due rows, so it would hold up others.
      if (await stands) await this.deps.mapping.map(target);
      else await this.deps.mapping.postpone(target);
    }

    return due.length;
  }

  private async organizationStands({
    organizationId,
  }: Pick<BranchMappingTarget, "organizationId">): Promise<boolean> {
    const standing = await this.deps.standing.getStanding({ organizationId, userId: null });
    return standing.organization;
  }

  pruneStaleBranchLinkage(): Promise<{ branchChecks: number }> {
    const now = this.deps.now?.() ?? nowInstant().epochMilliseconds;

    return this.deps.repository.deleteStaleBefore({
      before: Temporal.Instant.fromEpochMilliseconds(now - ACTIVE_WINDOW_MS),
    });
  }

  private tryTarget(input: {
    organizationId: string;
    repositoryHost: string;
    repositoryFullName: string;
    headBranch: string;
  }): BranchMappingTarget | null {
    const [repositoryOwner, repositoryName] = input.repositoryFullName.split("/");
    if (!repositoryOwner || !repositoryName) {
      return null;
    }

    return {
      organizationId: input.organizationId,
      repositoryHost: input.repositoryHost,
      repositoryOwner,
      repositoryName,
      headBranch: input.headBranch,
      origin: "sweep",
    };
  }
}
