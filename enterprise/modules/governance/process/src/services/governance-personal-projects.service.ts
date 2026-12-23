// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { AuthzApi } from "@langwatch/authz-contract";
import type { GovernanceReader } from "@langwatch/enterprise-governance-contract";

type ClosedProjectsReader = Pick<AuthzApi, "findClosedPersonalProjects">;

/**
 * ADR-272: which personal projects a read over the whole organisation keeps private. That is
 * everybody's but the reader's own while overseer access is off, and nobody's while it is on.
 */
export class GovernancePersonalProjectsService {
  static create(authz: ClosedProjectsReader): GovernancePersonalProjectsService {
    return new GovernancePersonalProjectsService(authz);
  }

  private constructor(private readonly authz: ClosedProjectsReader) {}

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
      asker: reader ?? { type: "organizationAdmins" },
    });
  }
}
