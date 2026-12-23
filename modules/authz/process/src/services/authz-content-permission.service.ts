import { PermissionDeniedError } from "@langwatch/authorization";
import type { AuthzContentPermissionInput } from "@langwatch/authz-contract";

import type { AuthzService } from "./authz.service.ts";

type AuthzContentPermissionOptions = {
  permissions: Pick<AuthzService, "getScope" | "checkByIds" | "personalProjects">;
};

/**
 * The question of a route that changes what is inside a personal project while its own permission
 * only runs the project, or only looks (ADR-272, decision 4). The right to look never answers it.
 */
export class AuthzContentPermissionService {
  static create(options: AuthzContentPermissionOptions): AuthzContentPermissionService {
    return new AuthzContentPermissionService(options);
  }

  private constructor(private readonly options: AuthzContentPermissionOptions) {}

  async authorize({
    principal,
    projectId,
    permission,
  }: AuthzContentPermissionInput): Promise<void> {
    const { permissions } = this.options;
    const { personalProjects } = permissions;
    const scope = await permissions.getScope({ projectId });
    if (scope.type !== "project") return;
    const personalProject = await personalProjects.findAt({ scope, permissions: [permission] });
    if (!personalProject) return;

    if (principal === null) {
      if (personalProject.isOpen) return;
      throw new PermissionDeniedError({
        permission,
        scope,
        denialReason: "personal-project-private",
      });
    }
    const change = await personalProjects.decideChange({
      personalProject,
      scope,
      principal,
      permission,
    });
    if (change === null) return;
    // The check records a look, so it is asked only for someone who is let through.
    const { allowed, denialReason } = change.allowed
      ? await permissions.checkByIds({ principal, permission, projectId })
      : change;
    if (!allowed) {
      throw new PermissionDeniedError({
        permission,
        scope,
        denialReason: denialReason ?? "no-grant",
      });
    }
  }
}
