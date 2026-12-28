import { type AuthzApi, AuthzScopeNotFoundError } from "@langwatch/authz-contract";
import {
  AuditTrailDeniedError,
  type EnrichedAuditLog,
  PERSONAL_PROJECT_LOOKS_DAYS,
  PERSONAL_PROJECT_LOOKS_SHOWN,
  type PersonalProjectLooks,
} from "@langwatch/organization-contract";
import { toDate } from "@langwatch/time";

import type { OrganizationMembershipService } from "./organization-membership.service.ts";

/** What authz writes for each look inside somebody else's personal project (ADR-272). */
const LOOK_ACTION = "personal_project.view";
const DAY_MS = 24 * 60 * 60 * 1000;

type PersonalProjectLooksDependencies = Readonly<{
  authz: Pick<AuthzApi, "getScope">;
  auditTrail: Pick<OrganizationMembershipService, "getAuditLogs">;
  now?: () => number;
}>;

type OwnersQuestion = Readonly<{ organizationId: string; projectId: string; readerId: string }>;

/** Shows the owner of a personal project who looked inside it, whatever the switch says now. */
export class PersonalProjectLooksService {
  static create({
    now = Date.now,
    ...stores
  }: PersonalProjectLooksDependencies): PersonalProjectLooksService {
    return new PersonalProjectLooksService({ ...stores, now });
  }

  private constructor(private readonly deps: Required<PersonalProjectLooksDependencies>) {}

  /** Refused alike to a reader who is not the owner, and about any other project. */
  async findForOwner(asked: OwnersQuestion): Promise<PersonalProjectLooks> {
    if (!(await this.isOwnersProject(asked))) throw new AuditTrailDeniedError();

    const { organizationId, projectId, readerId } = asked;
    const { auditLogs } = await this.deps.auditTrail.getAuditLogs({
      organizationId,
      action: LOOK_ACTION,
      lookedInto: { projectId, ownerUserId: readerId },
      startDate: this.deps.now() - PERSONAL_PROJECT_LOOKS_DAYS * DAY_MS,
      pageOffset: 0,
      pageSize: PERSONAL_PROJECT_LOOKS_SHOWN,
    });
    return { looks: auditLogs.map(lookOf) };
  }

  private async isOwnersProject({
    organizationId,
    projectId,
    readerId,
  }: OwnersQuestion): Promise<boolean> {
    try {
      const scope = await this.deps.authz.getScope({ projectId });
      return (
        scope.type === "project" &&
        scope.organizationId === organizationId &&
        scope.isPersonal === true &&
        scope.ownerUserId === readerId
      );
    } catch (error) {
      if (AuthzScopeNotFoundError.is(error)) return false;
      throw error;
    }
  }
}

/** Built field by field: the row it comes from may name other projects and their owners. */
function lookOf({
  createdAt,
  userId,
  user,
  actorUserId,
  apiKeyId,
  staffAccess,
}: EnrichedAuditLog): PersonalProjectLooks["looks"][number] {
  const isStaffActingAs = actorUserId !== null && actorUserId !== userId;
  return {
    lookedAt: toDate(createdAt),
    // One of our staff's own keys is never shown under a person's name.
    name: staffAccess ? null : (user?.name ?? null),
    withKey: apiKeyId !== null && !staffAccess,
    byStaff: isStaffActingAs || staffAccess !== null,
  };
}
