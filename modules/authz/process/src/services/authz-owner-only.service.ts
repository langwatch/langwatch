import {
  type AuthzOwnerOnlyInput,
  AuthzScopeNotFoundError,
  type AuthzScopeRef,
} from "@langwatch/authz-contract";

import type { AuthzService } from "./authz.service.ts";

type AuthzOwnerOnlyOptions = {
  permissions: Pick<AuthzService, "getScope" | "personalProjects">;
};

/**
 * What a kept permission allows in a shared project, and in a personal one only to whom the rule
 * lets in: deciding where its new prompts and answers go (ADR-272, decision 4).
 */
export class AuthzOwnerOnlyService {
  static create(options: AuthzOwnerOnlyOptions): AuthzOwnerOnlyService {
    return new AuthzOwnerOnlyService(options);
  }

  private constructor(private readonly options: AuthzOwnerOnlyOptions) {}

  async passes({ asker, scope }: AuthzOwnerOnlyInput): Promise<boolean> {
    const ref = await this.findScope(scope);
    if (!ref || ref.type === "organization") return true;
    // Any content permission will do: a kept one is never about whose the project is.
    const { personalProjects } = this.options.permissions;
    const personalProject = await personalProjects.findAt({
      scope: ref,
      permissions: ["project:view"],
    });
    if (!personalProject || personalProject.isOpen) return true;
    if (asker === null) return false;

    return personalProjects.letsIn({ personalProject, scope: ref, principal: asker });
  }

  /** Null for a scope that is gone, which the caller's own permission check already refuses. */
  private async findScope({
    type,
    id,
  }: AuthzOwnerOnlyInput["scope"]): Promise<AuthzScopeRef | null> {
    try {
      return await this.options.permissions.getScope(
        type === "team" ? { teamId: id } : { projectId: id },
      );
    } catch (error) {
      if (AuthzScopeNotFoundError.is(error)) return null;
      throw error;
    }
  }
}
