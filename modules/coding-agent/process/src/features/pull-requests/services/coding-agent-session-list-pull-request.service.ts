import type {
  CodingAgentSession,
  CodingAgentSessionBranchRepository,
  CodingAgentSessionListPullRequest as ListedPullRequest,
} from "@langwatch/coding-agent-contract";
import type { GithubPullRequest, GithubApi } from "@langwatch/github-contract";
import type { ProjectApi } from "@langwatch/project-contract";

import type { CodingAgentPullRequestAssignmentService } from "./coding-agent-pull-request-assignment.service.ts";

/** Private GitHub enrichment collaborator for the bounded session-list view. */
export class CodingAgentSessionListPullRequestService {
  static create(options: {
    github: GithubApi;
    projects: ProjectApi;
    assignments: CodingAgentPullRequestAssignmentService;
  }): CodingAgentSessionListPullRequestService {
    return new CodingAgentSessionListPullRequestService(options);
  }

  private constructor(
    private readonly dependencies: {
      github: GithubApi;
      projects: ProjectApi;
      assignments: CodingAgentPullRequestAssignmentService;
    },
  ) {}

  async findForProject(input: {
    projectId: string;
    sessions: CodingAgentSession[];
  }): Promise<Map<string, ListedPullRequest[]>> {
    const drives = this.listBranchDrives(input.sessions);
    if (drives.length === 0) {
      return new Map();
    }

    try {
      const project = await this.dependencies.projects.findWithTeam(input.projectId);
      if (project === null) {
        return new Map();
      }

      const candidates = await this.dependencies.github.findForBranches({
        organizationId: project.team.organizationId,
        keys: this.uniqueBranchKeys(drives),
      });

      return this.linkedPullRequests(drives, candidates);
    } catch {
      return new Map();
    }
  }

  private listBranchDrives(sessions: readonly CodingAgentSession[]): ListBranchDrive[] {
    const drives: ListBranchDrive[] = [];
    for (const session of sessions) {
      for (const branch of this.branchRepositoriesOf(session)) {
        drives.push({
          tenantId: session.tenantId,
          sessionId: session.sessionId,
          startedAtMs: session.startedAtMs,
          repositoryHost: this.dependencies.github.normalizeRepositoryHost(branch.repositoryHost),
          repositoryFullName: `${branch.repositoryOwner}/${branch.repositoryName}`.toLowerCase(),
          headBranch: branch.branch,
        });
      }
    }

    return drives;
  }

  /**
   * Each branch with the repository it was declared in. A branch with none on record (a row
   * folded before 00149 or by an older image, or a declaration that named no repository) takes
   * the session's, and is dropped when the session has none either.
   */
  private branchRepositoriesOf(session: CodingAgentSession): CodingAgentSessionBranchRepository[] {
    const declared = new Set(session.gitBranchRepositories.map((entry) => entry.branch));
    const unknown = [
      ...session.gitBranchRepositories.filter((entry) => !hasRepository(entry)).map(nameOf),
      ...this.dependencies.assignments.branchesOf(session).filter((name) => !declared.has(name)),
    ];
    const inSession = hasRepository(session)
      ? unknown.map((branch) => ({
          repositoryHost: session.repositoryHost,
          repositoryOwner: session.repositoryOwner,
          repositoryName: session.repositoryName,
          branch,
        }))
      : [];

    return [...session.gitBranchRepositories.filter(hasRepository), ...inSession];
  }

  private uniqueBranchKeys(
    drives: readonly ListBranchDrive[],
  ): { repositoryHost: string; repositoryFullName: string; headBranch: string }[] {
    const keys = new Map<
      string,
      { repositoryHost: string; repositoryFullName: string; headBranch: string }
    >();
    for (const drive of drives) {
      keys.set(`${drive.repositoryHost} ${drive.repositoryFullName} ${drive.headBranch}`, {
        repositoryHost: drive.repositoryHost,
        repositoryFullName: drive.repositoryFullName,
        headBranch: drive.headBranch,
      });
    }

    return [...keys.values()];
  }

  private linkedPullRequests(
    drives: readonly ListBranchDrive[],
    candidates: readonly GithubPullRequest[],
  ): Map<string, ListedPullRequest[]> {
    const found = new Map<string, Map<string, ListedPullRequest>>();
    const byRepository = new Map<string, ListBranchDrive[]>();
    for (const drive of drives) {
      const key = `${drive.repositoryHost.toLowerCase()} ${drive.repositoryFullName.toLowerCase()}`;
      const bucket = byRepository.get(key) ?? [];
      bucket.push(drive);
      byRepository.set(key, bucket);
    }

    for (const [bucket, bucketDrives] of byRepository) {
      const bucketCandidates = candidates.filter(
        (candidate) =>
          `${candidate.repositoryHost.toLowerCase()} ${candidate.repositoryFullName.toLowerCase()}` ===
          bucket,
      );
      const assignments = this.dependencies.assignments.assignSessions({
        sessions: bucketDrives.map((drive) => ({
          sessionId: `${drive.sessionId}\0${drive.headBranch}`,
          startedAtMs: drive.startedAtMs,
          headBranch: drive.headBranch,
        })),
        pullRequests: bucketCandidates.map((pullRequest) => ({
          prNumber: pullRequest.prNumber,
          headBranch: pullRequest.headBranch,
          prCreatedAtMs: pullRequest.prCreatedAt.getTime(),
          prClosedAtMs: pullRequest.prClosedAt?.getTime() ?? null,
          prMergedAtMs: pullRequest.prMergedAt?.getTime() ?? null,
        })),
      });
      for (const drive of bucketDrives) {
        const candidate = bucketCandidates.find(
          (row) => row.prNumber === assignments.get(`${drive.sessionId}\0${drive.headBranch}`),
        );
        if (!candidate) {
          continue;
        }

        const rows = found.get(sessionListKey(drive)) ?? new Map();
        rows.set(`${bucket} ${candidate.prNumber}`, {
          number: candidate.prNumber,
          url: candidate.htmlUrl,
          title: candidate.title,
          repositoryHost: candidate.repositoryHost,
          repositoryFullName: candidate.repositoryFullName,
        });
        found.set(sessionListKey(drive), rows);
      }
    }

    return new Map(
      [...found].map(([key, rows]) => [
        key,
        [...rows.values()].toSorted((a, b) => a.number - b.number || a.url.localeCompare(b.url)),
      ]),
    );
  }
}

/** The key a session's pull requests sit under: one session id in two members is two sessions. */
export function sessionListKey(session: { tenantId: string; sessionId: string }): string {
  return `${session.tenantId}\0${session.sessionId}`;
}

type ListBranchDrive = {
  tenantId: string;
  sessionId: string;
  startedAtMs: number;
  repositoryHost: string;
  repositoryFullName: string;
  headBranch: string;
};

function hasRepository(entry: { repositoryOwner: string; repositoryName: string }): boolean {
  return entry.repositoryOwner !== "" && entry.repositoryName !== "";
}

function nameOf(entry: CodingAgentSessionBranchRepository): string {
  return entry.branch;
}
