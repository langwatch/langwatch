import type { CodingAgentPullRequestUsageInput } from "@langwatch/coding-agent-contract";

import { isFieldRestricted } from "../../../rules/coding-agent-restricted-fields.rules.ts";
import type { CodingAgentViewerVisibility } from "../../../rules/coding-agent-viewer-visibility.rules.ts";
import type { CodingAgentScopeCaller } from "../../../services/coding-agent-scope-permissions.service.ts";
import type { CodingAgentViewerVisibilityReader } from "../../../services/coding-agent-viewer-visibility.service.ts";

type CallerProjects = Pick<
  CodingAgentPullRequestUsageInput,
  "permittedProjectIds" | "costProjectIds" | "projects"
>;

/** A project whose rules cannot be read shows nothing copied from an attribute. */
const NOTHING_VISIBLE: CodingAgentViewerVisibility = {
  canReadTitles: false,
  canSeeCosts: false,
  isRestricted: () => true,
  hasUnreadRules: true,
};

/** Whether the caller may learn which repository and branch a project's sessions worked on. */
export const showsPullRequests = ({ isRestricted }: CodingAgentViewerVisibility): boolean =>
  !isFieldRestricted({ field: "pullRequests", isRestricted });

/**
 * Reads pull-request usage through the attribute rules of every project that contributed to it. A
 * project whose repository or branch is restricted from the caller contributes nothing.
 */
export class CodingAgentPullRequestVisibilityService {
  static create(deps: {
    visibility: CodingAgentViewerVisibilityReader;
  }): CodingAgentPullRequestVisibilityService {
    return new CodingAgentPullRequestVisibilityService(deps.visibility);
  }

  private constructor(private readonly visibility: CodingAgentViewerVisibilityReader) {}

  /** Whether one project's pull requests may be read by the caller at all. */
  async canReadProject(input: {
    caller: CodingAgentScopeCaller;
    projectId: string;
  }): Promise<boolean> {
    return showsPullRequests(await this.readOne(input));
  }

  /** The answer over the projects the caller may read, and what each contributor's rules allow. */
  async read<T>({
    caller,
    scope,
    readUsage,
    projectIdsOf,
  }: {
    caller: CodingAgentScopeCaller;
    scope: CallerProjects;
    readUsage: (scope: CallerProjects) => Promise<T>;
    projectIdsOf: (answer: T) => readonly string[];
  }): Promise<{ answer: T; visibilityOf: (projectId: string) => CodingAgentViewerVisibility }> {
    const answer = await readUsage(scope);
    const projectIds = [...new Set(projectIdsOf(answer))];
    const visibilities = new Map(
      await Promise.all(
        projectIds.map(
          async (projectId) => [projectId, await this.readOne({ caller, projectId })] as const,
        ),
      ),
    );
    const withheld = new Set(
      scope.permittedProjectIds.filter((projectId) => {
        const visibility = visibilities.get(projectId);
        return visibility !== undefined && !showsPullRequests(visibility);
      }),
    );
    if (withheld.size > 0) {
      const isKept = (projectId: string) => !withheld.has(projectId);
      const narrowed = {
        ...scope,
        permittedProjectIds: scope.permittedProjectIds.filter(isKept),
        costProjectIds: scope.costProjectIds.filter(isKept),
      };
      return this.read({ caller, scope: narrowed, readUsage, projectIdsOf });
    }

    return {
      answer,
      visibilityOf: (projectId) => visibilities.get(projectId) ?? NOTHING_VISIBLE,
    };
  }

  private async readOne({
    caller,
    projectId,
  }: {
    caller: CodingAgentScopeCaller;
    projectId: string;
  }): Promise<CodingAgentViewerVisibility> {
    try {
      if (caller.kind === "user" && !caller.viaProjectKey) {
        return await this.visibility.readVisibility({ userId: caller.userId, projectId });
      }
      // Whoever holds a project's own key is unknown, so it reads as no one in particular.
      const principal =
        caller.kind === "apiKey" ? ({ type: "apiKey", id: caller.apiKeyId } as const) : null;
      return await this.visibility.readCredentialVisibility({ principal, projectId });
    } catch {
      return NOTHING_VISIBLE;
    }
  }
}
