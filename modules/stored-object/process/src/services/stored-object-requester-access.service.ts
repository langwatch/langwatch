import type { AuthzPermission } from "@langwatch/authorization";
import { type AuthzApi, deriveKeyPrincipal } from "@langwatch/authz-contract";
import type { StoredObjectRequester } from "@langwatch/stored-object-contract";

type RequesterAuthz = Pick<
  AuthzApi,
  | "authorizeContentPermission"
  | "canAnyByIds"
  | "findClosedPersonalProjects"
  | "getScope"
  | "recordPersonalProjectLooks"
>;

/** What whoever holds a key, or is signed in, may do with a project's files (ADR-272). */
export class StoredObjectRequesterAccessService {
  static create(authz: RequesterAuthz): StoredObjectRequesterAccessService {
    return new StoredObjectRequesterAccessService(authz);
  }

  private constructor(private readonly authz: RequesterAuthz) {}

  /** Putting a file in or taking one out touches what is inside; its own permission does not. */
  authorizeContentWrite({
    projectId,
    requester,
  }: {
    projectId: string;
    requester: StoredObjectRequester;
  }): Promise<void> {
    return this.authz.authorizeContentPermission({
      principal: deriveKeyPrincipal(requester),
      projectId,
      permission: "project:view",
    });
  }

  /**
   * A key reads every file of its project, so only a personal project can be closed to it. The
   * engine is asked first: its answer records a look. A key it refuses may still be let in as whose
   * it is, whatever it lists; one that names nobody never is.
   */
  async isClosedTo({
    requester,
    projectId,
    permissions,
  }: {
    requester: StoredObjectRequester;
    projectId: string;
    permissions: readonly AuthzPermission[];
  }): Promise<boolean> {
    const scope = await this.authz.getScope({ projectId });
    if (scope.type !== "project" || scope.isPersonal === false) return false;

    const principal = deriveKeyPrincipal(requester);
    if (principal) {
      const { allowed } = await this.authz.canAnyByIds({ principal, permissions, projectId });
      if (allowed) return false;
    }
    const asked = { organizationId: scope.organizationId, projectIds: [projectId] };
    const closed = await this.authz.findClosedPersonalProjects({
      ...asked,
      asker: principal ?? { type: "anonymous" },
    });
    if (closed.size > 0) return true;
    // An overseer's key passes only when it carries every view, so this one names its look.
    if (principal) {
      await this.authz.recordPersonalProjectLooks({
        ...asked,
        principal,
        permission: "project:view",
        impersonatorId: null,
      });
    }
    return false;
  }
}
