// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import { GrantExceedsCallerPermissionsError } from "@langwatch/authz-contract";
import type { ScimPatchOperation } from "@langwatch/enterprise-scim-contract";

import type { ScimRepository } from "../repositories/scim.repository.ts";
import type { ScimGrantsService } from "./scim-grants.service.ts";
import type { ScimGroupMembershipService } from "./scim-group-membership.service.ts";

/**
 * A token never hands on through a group what it was minted without (a key-minted token and
 * braids:manage), asked before anything is written, as the organization's own group door asks.
 */
export class ScimTokenCeilingService {
  private constructor(
    private readonly dependencies: {
      repository: Pick<ScimRepository, "findGroupMemberIds">;
      grants: Pick<ScimGrantsService, "findGroupConferredPermissions">;
      membership: Pick<ScimGroupMembershipService, "membersAddedByPatch">;
    },
  ) {}

  static create(dependencies: ScimTokenCeilingService["dependencies"]): ScimTokenCeilingService {
    return new ScimTokenCeilingService(dependencies);
  }

  /** A PUT that names someone not already in the group adds them. */
  async assertReplaceWithin({
    organizationId,
    groupId,
    withheld,
    memberIds,
  }: {
    organizationId: string;
    groupId: string;
    withheld: readonly string[];
    memberIds: readonly string[];
  }): Promise<void> {
    if (withheld.length === 0 || memberIds.length === 0) return;
    const current = new Set(await this.dependencies.repository.findGroupMemberIds({ groupId }));
    if (!memberIds.some((id) => !current.has(id))) return;
    await this.assertGroupWithin({ organizationId, groupId, withheld });
  }

  /** A PATCH whose operations add anyone. */
  async assertPatchWithin({
    organizationId,
    groupId,
    withheld,
    operations,
  }: {
    organizationId: string;
    groupId: string;
    withheld: readonly string[];
    operations: readonly ScimPatchOperation[];
  }): Promise<void> {
    if (withheld.length === 0) return;
    const added = await this.dependencies.membership.membersAddedByPatch({ groupId, operations });
    if (added.length === 0) return;
    await this.assertGroupWithin({ organizationId, groupId, withheld });
  }

  private async assertGroupWithin({
    organizationId,
    groupId,
    withheld,
  }: {
    organizationId: string;
    groupId: string;
    withheld: readonly string[];
  }): Promise<void> {
    const conferred = await this.dependencies.grants.findGroupConferredPermissions({
      organizationId,
      groupId,
    });
    const beyond = withheld.filter((permission) => conferred.has(permission));
    if (beyond.length > 0) throw new GrantExceedsCallerPermissionsError(beyond);
  }
}
