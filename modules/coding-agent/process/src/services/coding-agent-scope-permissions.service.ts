import type { AuthzApi } from "@langwatch/authz-contract";

import type { CodingAgentScopeProject } from "./coding-agent-scope-directory.service.ts";

/** The two cuts a pull-request rollup is resolved over. */
type CodingAgentScopePermission = "traces:view" | "cost:view";

// Cross-project cut resolver; API keys may narrow holder's access, so scope
// resolved from key's bindings, not holder's; SERVICE keys have no user.
export type CodingAgentScopeCaller =
  | {
      readonly kind: "user";
      readonly userId: string;
      /** The operator acting as this user; null when nobody is, left out when not known. */
      readonly impersonatorId?: string | null;
      /** Read with the project's own key: its scope is the owner's, its reader is unknown. */
      readonly viaProjectKey?: boolean;
    }
  | { readonly kind: "apiKey"; readonly apiKeyId: string; readonly userId: string | null };

/**
 * Batch permission resolution; absent answers deny. The rollup reads what the first permission's
 * cut holds, so that is what it sees inside personal projects and what gets recorded.
 */
export interface CodingAgentScopePermissions {
  projectCuts(input: {
    caller: CodingAgentScopeCaller;
    organizationId: string;
    projects: readonly CodingAgentScopeProject[];
    permissions: readonly CodingAgentScopePermission[];
  }): Promise<ReadonlyMap<CodingAgentScopePermission, ReadonlySet<string>>>;
}

type ScopeAuthz = Pick<AuthzApi, "canBatchPermissionsByIds" | "recordPersonalProjectLooks">;

/** Both permission cuts in ONE batched ask, decided off a single grant snapshot. */
export class CodingAgentScopePermissionsService implements CodingAgentScopePermissions {
  static create(peers: { authz: ScopeAuthz }): CodingAgentScopePermissionsService {
    return new CodingAgentScopePermissionsService(peers.authz);
  }

  private constructor(private readonly authz: ScopeAuthz) {}

  async projectCuts(input: {
    caller: CodingAgentScopeCaller;
    organizationId: string;
    projects: readonly CodingAgentScopeProject[];
    permissions: readonly CodingAgentScopePermission[];
  }): Promise<ReadonlyMap<CodingAgentScopePermission, ReadonlySet<string>>> {
    const { caller, organizationId } = input;
    const principal =
      caller.kind === "user"
        ? ({ type: "user", id: caller.userId } as const)
        : ({ type: "apiKey", id: caller.apiKeyId } as const);
    const { byPermission } = await this.authz.canBatchPermissionsByIds({
      principal,
      permissions: [...input.permissions],
      organizationId,
      teams: [],
      projects: input.projects.map((project) => ({
        projectId: project.id,
        teamId: project.teamId,
      })),
    });

    const cuts = new Map(
      input.permissions.map((permission) => [
        permission,
        new Set(
          [...(byPermission.get(permission)?.projects ?? new Map<string, boolean>())]
            .filter(([, allowed]) => allowed)
            .map(([projectId]) => projectId),
        ),
      ]),
    );
    const [permission] = input.permissions;
    const read = permission && cuts.get(permission);
    if (permission && read?.size) {
      await this.authz.recordPersonalProjectLooks({
        principal,
        organizationId,
        projectIds: [...read],
        permission,
        impersonatorId: caller.kind === "user" ? caller.impersonatorId : null,
      });
    }

    return cuts;
  }
}
