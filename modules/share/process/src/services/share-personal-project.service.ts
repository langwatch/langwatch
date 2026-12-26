import type { AuthzApi } from "@langwatch/authz-contract";
import type { ShareWithProject } from "@langwatch/share-contract";

type SharePersonalProjectAuthz = Pick<
  AuthzApi,
  "authorizeContentPermission" | "passesOwnerOnlyRule"
>;

/** What the rule on personal projects (ADR-272) asks of share links and pins. */
export class SharePersonalProjectService {
  static create(authz: SharePersonalProjectAuthz): SharePersonalProjectService {
    return new SharePersonalProjectService(authz);
  }

  private constructor(private readonly authz: SharePersonalProjectAuthz) {}

  /**
   * A link opens something in a personal project only when its owner made it: an overseer looks,
   * and shares nothing. One with no maker on record is nobody's, so it opens nothing there.
   */
  isHonoured({ projectId, userId }: ShareWithProject): Promise<boolean> {
    return this.authz.passesOwnerOnlyRule({
      asker: userId === null ? null : { type: "user", id: userId },
      scope: { type: "project", id: projectId },
    });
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
