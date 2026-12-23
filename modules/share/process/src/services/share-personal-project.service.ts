import type { AuthzApi } from "@langwatch/authz-contract";
import type { ShareWithProject } from "@langwatch/share-contract";

type SharePersonalProjectAuthz = Pick<
  AuthzApi,
  "authorizeContentPermission" | "findClosedPersonalProjects"
>;

/** What the rule on personal projects (ADR-272) asks of share links and pins. */
export class SharePersonalProjectService {
  static create(authz: SharePersonalProjectAuthz): SharePersonalProjectService {
    return new SharePersonalProjectService(authz);
  }

  private constructor(private readonly authz: SharePersonalProjectAuthz) {}

  /**
   * A link opens something in a closed personal project only when whoever made it sees inside. One
   * with no maker on record is asked about as the admins', so it opens nothing there.
   */
  async isHonoured({ projectId, project, userId }: ShareWithProject): Promise<boolean> {
    const closed = await this.authz.findClosedPersonalProjects({
      organizationId: project.team.organizationId,
      projectIds: [projectId],
      asker: userId === null ? { type: "organizationAdmins" } : { type: "user", id: userId },
    });

    return closed.size === 0;
  }

  /** Pinning asks only to run the project, and touches a trace inside it. */
  authorizePin({ projectId, userId }: { projectId: string; userId: string }): Promise<void> {
    return this.authz.authorizeContentPermission({
      principal: { type: "user", id: userId },
      projectId,
      permission: "project:view",
    });
  }
}
