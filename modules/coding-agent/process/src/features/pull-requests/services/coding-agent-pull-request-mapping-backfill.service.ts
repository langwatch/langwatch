import {
  codingAgentPullRequestMappingBackfillInputSchema,
  type CodingAgentPullRequestMappingBackfillInput,
  type CodingAgentSession,
  type CodingAgentSessionBranchRepository,
} from "@langwatch/coding-agent-contract";
import type { GithubApi } from "@langwatch/github-contract";
import { createLogger } from "@langwatch/observability";

import type { CodingAgentClock } from "../../../services/coding-agent-clock.service.ts";
import type { CodingAgentSessionReadService } from "../../../services/coding-agent-session-read.service.ts";

export const PULL_REQUEST_MAPPING_BACKFILL_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;
export const PULL_REQUEST_MAPPING_BACKFILL_BRANCH_CAP = 500;
export const PULL_REQUEST_MAPPING_BACKFILL_SESSIONS_PER_PROJECT = 500;
const PULL_REQUEST_MAPPING_BACKFILL_CONCURRENCY = 5;

const logger = createLogger("langwatch:coding-agent:backfill");

/**
 * The one read the backfill makes: a project's recent sessions in a window.
 * Named as its own surface so a caller composes what the backfill uses rather
 * than the whole session-read graph.
 */
type CodingAgentSessionReads = Pick<CodingAgentSessionReadService, "listRecent">;

/**
 * The one project read the backfill makes, and the one field it reads back.
 * `ProjectApi` satisfies it; stating it this narrowly is what lets a
 * caller compose the backfill without the whole project graph.
 */
type CodingAgentBackfillProjects = {
  listByOrganization(input: {
    organizationId: string;
    page: number;
    limit: number;
    includeGovernance?: boolean;
  }): Promise<{ data: readonly { id: string }[] }>;
};

/** What the installation-connected peer lane calls; the feature service satisfies it. */
export type CodingAgentPullRequestMappingBackfill = {
  backfillPullRequestMappings(input: CodingAgentPullRequestMappingBackfillInput): Promise<void>;
};

/** Private installation follow-up that discovers Coding Agent's own session branches. */
export class CodingAgentPullRequestMappingBackfillService {
  static create(options: {
    sessionReads: CodingAgentSessionReads;
    github: GithubApi;
    projects: CodingAgentBackfillProjects;
    clock: CodingAgentClock;
  }): CodingAgentPullRequestMappingBackfillService {
    return new CodingAgentPullRequestMappingBackfillService(options);
  }

  private constructor(
    private readonly dependencies: {
      sessionReads: CodingAgentSessionReads;
      github: GithubApi;
      projects: CodingAgentBackfillProjects;
      clock: CodingAgentClock;
    },
  ) {}

  async backfill(input: CodingAgentPullRequestMappingBackfillInput): Promise<void> {
    const parsed = codingAgentPullRequestMappingBackfillInputSchema.parse(input);
    const toMs = this.dependencies.clock.nowMs();
    const projectIds = (
      await this.dependencies.projects.listByOrganization({
        organizationId: parsed.organizationId,
        page: 1,
        limit: PULL_REQUEST_MAPPING_BACKFILL_BRANCH_CAP,
        includeGovernance: true,
      })
    ).data.map((project) => project.id);
    const targets = new Map<string, PullRequestMappingTarget>();
    for (const projectId of projectIds) {
      if (targets.size >= PULL_REQUEST_MAPPING_BACKFILL_BRANCH_CAP) {
        break;
      }

      const sessions = await this.readProjectSessions({
        organizationId: parsed.organizationId,
        projectId,
        fromMs: toMs - PULL_REQUEST_MAPPING_BACKFILL_WINDOW_MS,
        toMs,
      });
      this.collectTargets({ projectId, sessions, targets });
    }

    await this.requestTargets(targets);
  }

  private async readProjectSessions(input: {
    organizationId: string;
    projectId: string;
    fromMs: number;
    toMs: number;
  }): Promise<CodingAgentSession[]> {
    try {
      return await this.dependencies.sessionReads.listRecent({
        projectId: input.projectId,
        fromMs: input.fromMs,
        toMs: input.toMs,
        limit: PULL_REQUEST_MAPPING_BACKFILL_SESSIONS_PER_PROJECT,
        shouldIncludeRemoved: true,
      });
    } catch (error) {
      logger.warn(
        { error, organizationId: input.organizationId, projectId: input.projectId },
        "backfill could not read a project's sessions",
      );

      return [];
    }
  }

  private collectTargets(input: {
    projectId: string;
    sessions: CodingAgentSession[];
    targets: Map<string, PullRequestMappingTarget>;
  }): void {
    for (const session of input.sessions) {
      for (const branch of this.branchesToMap(session)) {
        if (input.targets.size >= PULL_REQUEST_MAPPING_BACKFILL_BRANCH_CAP) {
          return;
        }

        this.collectTarget({ projectId: input.projectId, branch, targets: input.targets });
      }
    }
  }

  /** The session's own branch, then each one kept with its repository (a subagent's may differ). */
  private branchesToMap(session: CodingAgentSession): CodingAgentSessionBranchRepository[] {
    return [
      {
        repositoryHost: session.repositoryHost,
        repositoryOwner: session.repositoryOwner,
        repositoryName: session.repositoryName,
        branch: session.gitBranch,
      },
      ...session.gitBranchRepositories,
    ];
  }

  private collectTarget(input: {
    projectId: string;
    branch: CodingAgentSessionBranchRepository;
    targets: Map<string, PullRequestMappingTarget>;
  }): void {
    const { branch } = input;
    if (!branch.repositoryOwner || !branch.repositoryName || !branch.branch) {
      return;
    }

    const repositoryHost = this.dependencies.github.normalizeRepositoryHost(branch.repositoryHost);
    if (!this.dependencies.github.canMapRepositoryHost(repositoryHost)) {
      return;
    }

    const target = {
      tenantId: input.projectId,
      repositoryHost,
      repositoryOwner: branch.repositoryOwner,
      repositoryName: branch.repositoryName,
      headBranch: branch.branch,
    };
    const key = [
      target.repositoryHost,
      target.repositoryOwner.toLowerCase(),
      target.repositoryName.toLowerCase(),
      target.headBranch,
    ].join("\0");
    if (!input.targets.has(key)) {
      input.targets.set(key, target);
    }
  }

  private async requestTargets(
    targets: ReadonlyMap<string, PullRequestMappingTarget>,
  ): Promise<void> {
    const values = [...targets.values()];
    for (let index = 0; index < values.length; index += PULL_REQUEST_MAPPING_BACKFILL_CONCURRENCY) {
      await Promise.all(
        values.slice(index, index + PULL_REQUEST_MAPPING_BACKFILL_CONCURRENCY).map((target) =>
          this.dependencies.github.requestBranchMapping(target).catch((error: unknown) => {
            logger.warn({ error, ...target }, "backfill could not map a branch");
          }),
        ),
      );
    }
  }
}

type PullRequestMappingTarget = {
  tenantId: string;
  repositoryHost: string;
  repositoryOwner: string;
  repositoryName: string;
  headBranch: string;
};
