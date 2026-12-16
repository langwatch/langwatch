// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import { GrantExceedsCallerPermissionsError } from "@langwatch/authz-contract";
import type { ScimPatchOperation } from "@langwatch/enterprise-scim-contract";

import type { ScimRepository } from "../repositories/scim.repository.ts";
import type { ScimGrantsService } from "./scim-grants.service.ts";
import type { ScimGroupMembershipService } from "./scim-group-membership.service.ts";

/** Whether the write that follows may insert memberships at all. */
export type ScimMembershipAllowance = { addsAllowed: boolean };

/**
 * A token never hands on through a group what it was minted without (a key-minted token and
 * braids:manage), asked before anything is written, as the organization's own group door asks.
 * Someone already in a group beyond the ceiling is exempt only by the write inserting nobody,
 * so a removal that lands between this read and the write is never undone by a re-add.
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
  async allowReplace({
    organizationId,
    groupId,
    withheld,
    memberIds,
  }: {
    organizationId: string;
    groupId: string;
    withheld: readonly string[];
    memberIds: readonly string[];
  }): Promise<ScimMembershipAllowance> {
    if (withheld.length === 0 || memberIds.length === 0) return { addsAllowed: true };
    const current = new Set(await this.dependencies.repository.findGroupMemberIds({ groupId }));
    const added = memberIds.filter((id) => !current.has(id));
    return this.allowance({ organizationId, groupId, withheld, added });
  }

  /** A PATCH whose operations add anyone. */
  async allowPatch({
    organizationId,
    groupId,
    withheld,
    operations,
  }: {
    organizationId: string;
    groupId: string;
    withheld: readonly string[];
    operations: readonly ScimPatchOperation[];
  }): Promise<ScimMembershipAllowance> {
    if (withheld.length === 0) return { addsAllowed: true };
    const added = await this.dependencies.membership.membersAddedByPatch({ groupId, operations });
    return this.allowance({ organizationId, groupId, withheld, added });
  }

  /** Refuses a newcomer to a group beyond the ceiling; otherwise says whether adds may be written. */
  private async allowance({
    organizationId,
    groupId,
    withheld,
    added,
  }: {
    organizationId: string;
    groupId: string;
    withheld: readonly string[];
    added: readonly string[];
  }): Promise<ScimMembershipAllowance> {
    const conferred = await this.dependencies.grants.findGroupConferredPermissions({
      organizationId,
      groupId,
    });
    const beyond = withheld.filter((permission) => conferred.has(permission));
    if (beyond.length === 0) return { addsAllowed: true };
    if (added.length > 0) throw new GrantExceedsCallerPermissionsError(beyond);
    return { addsAllowed: false };
  }
}
