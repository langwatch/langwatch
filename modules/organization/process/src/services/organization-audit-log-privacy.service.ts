import type { AuthzApi } from "@langwatch/authz-contract";
import { auditedProjectIds, type EnrichedAuditLog } from "@langwatch/organization-contract";

type AuditLogAuthz = Pick<AuthzApi, "findClosedPersonalProjects" | "recordPersonalProjectLooks">;

/**
 * ADR-272: a row about a closed personal project says who, what and when to every reader of the
 * audit log, and what was in it only to those the personal project rule lets in. An overseer who
 * is shown it has looked inside, and the look is recorded before the page is returned.
 */
export class OrganizationAuditLogPrivacyService {
  static create(authz: AuditLogAuthz): OrganizationAuditLogPrivacyService {
    return new OrganizationAuditLogPrivacyService(authz);
  }

  private constructor(private readonly authz: AuditLogAuthz) {}

  /** The same rows, in the same order, without the details this reader may not see. */
  async hideDetails({
    organizationId,
    reader,
    auditLogs,
  }: {
    organizationId: string;
    /** `impersonatorId` is the operator acting as the reader, null when nobody is. */
    reader: Readonly<{ id: string; impersonatorId?: string | null }>;
    auditLogs: EnrichedAuditLog[];
  }): Promise<EnrichedAuditLog[]> {
    const projectIds = [...new Set(auditLogs.flatMap(projectIdsHoldingDetails))];
    if (projectIds.length === 0) return auditLogs;
    const closed = await this.authz.findClosedPersonalProjects({
      organizationId,
      projectIds,
      asker: { type: "user", id: reader.id },
    });
    const isClosed = (log: EnrichedAuditLog) =>
      projectIdsHoldingDetails(log).some((id) => closed.has(id));

    const shown = auditLogs.filter((log) => holdsDetails(log) && !isClosed(log));
    const shownProjectIds = [...new Set(shown.flatMap(projectIdsHoldingDetails))];
    if (shownProjectIds.length > 0) {
      await this.authz.recordPersonalProjectLooks({
        organizationId,
        projectIds: shownProjectIds,
        principal: { type: "user", id: reader.id },
        permission: "project:view",
        impersonatorId: reader.impersonatorId,
      });
    }
    return auditLogs.map((log) => (isClosed(log) ? withoutDetails(log) : log));
  }
}

function projectIdsHoldingDetails({
  payload,
  args,
  before,
  after,
  ...row
}: EnrichedAuditLog): string[] {
  return auditedProjectIds({ ...row, details: [payload, args, before, after] });
}

/** A row that says only who, what and when shows nothing from inside. */
function holdsDetails({ payload, args, before, after, error }: EnrichedAuditLog): boolean {
  return [payload, args, before, after, error].some((detail) => detail != null);
}

function withoutDetails(log: EnrichedAuditLog): EnrichedAuditLog {
  return {
    ...log,
    payload: null,
    args: null,
    before: null,
    after: null,
    error: null,
    detailsHidden: true,
    ...(log.error ? { hasFailed: true as const } : {}),
  };
}
