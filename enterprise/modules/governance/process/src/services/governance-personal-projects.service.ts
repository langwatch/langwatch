// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { AuthzPermission } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { GovernanceReader } from "@langwatch/enterprise-governance-contract";

type PersonalProjectsAuthz = Pick<
  AuthzApi,
  "findClosedPersonalProjects" | "recordPersonalProjectLooks"
>;

/**
 * ADR-272: which personal projects a read over the whole organisation keeps private. That is
 * everybody's but the reader's own, and for an overseer nobody's while overseer access is on. What
 * an overseer is shown of the others is a look, recorded before it is returned.
 */
export class GovernancePersonalProjectsService {
  static create(authz: PersonalProjectsAuthz): GovernancePersonalProjectsService {
    return new GovernancePersonalProjectsService(authz);
  }

  private constructor(private readonly authz: PersonalProjectsAuthz) {}

  /** One read, however many projects; a `null` reader, such as a webhook, owns none. */
  async findClosedTo({
    organizationId,
    projectIds,
    reader,
  }: {
    organizationId: string;
    projectIds: readonly (string | null)[];
    reader: GovernanceReader;
  }): Promise<ReadonlySet<string>> {
    const asked = [...new Set(projectIds.filter((id) => id !== null))];
    if (asked.length === 0) return new Set();
    return this.authz.findClosedPersonalProjects({
      organizationId,
      projectIds: asked,
      asker: reader ? { type: reader.type, id: reader.id } : { type: "anonymous" },
    });
  }

  /**
   * Records one look into the personal projects among these, which the reader is about to be shown.
   * Nothing for a `null` reader: every personal project is closed to it, so it is shown none.
   */
  async recordLooks({
    organizationId,
    projectIds,
    reader,
    permission,
  }: {
    organizationId: string;
    projectIds: readonly (string | null)[];
    reader: GovernanceReader;
    /** What is shown: an agent's details, or traces. */
    permission: Extract<AuthzPermission, "project:view" | "traces:view">;
  }): Promise<void> {
    const shown = [...new Set(projectIds.filter((id) => id !== null))];
    if (reader === null || shown.length === 0) return;
    await this.authz.recordPersonalProjectLooks({
      organizationId,
      projectIds: shown,
      principal: { type: reader.type, id: reader.id },
      permission,
      impersonatorId: reader.type === "user" ? reader.impersonatorId : null,
    });
  }
}
