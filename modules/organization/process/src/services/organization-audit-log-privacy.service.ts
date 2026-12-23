import type { AuthzApi } from "@langwatch/authz-contract";
import type { EnrichedAuditLog } from "@langwatch/organization-contract";

import { projectIdsNamedIn } from "../rules/audit-log-named-projects.rules.ts";

/** Rows about who may look and who looked: they never hold content, so all readers see them. */
const RECORDS_OF_LOOKS: ReadonlySet<string> = new Set([
  "personal_project.view",
  "personal_project.right_given",
  "personal_project.right_taken",
]);

/**
 * ADR-272: a row about a closed personal project says who, what and when to every reader of the
 * audit log, and what was in it only to those the personal project rule lets in.
 */
export class OrganizationAuditLogPrivacyService {
  static create(
    authz: Pick<AuthzApi, "findClosedPersonalProjects">,
  ): OrganizationAuditLogPrivacyService {
    return new OrganizationAuditLogPrivacyService(authz);
  }

  private constructor(private readonly authz: Pick<AuthzApi, "findClosedPersonalProjects">) {}

  /** The same rows, in the same order, without the details this reader may not see. */
  async hideDetails({
    organizationId,
    readerId,
    auditLogs,
  }: {
    organizationId: string;
    readerId: string;
    auditLogs: EnrichedAuditLog[];
  }): Promise<EnrichedAuditLog[]> {
    const projectIds = [...new Set(auditLogs.flatMap(projectIdsHoldingDetails))];
    if (projectIds.length === 0) return auditLogs;
    const closed = await this.authz.findClosedPersonalProjects({
      organizationId,
      projectIds,
      asker: { type: "user", id: readerId },
    });
    if (closed.size === 0) return auditLogs;

    return auditLogs.map((log) => {
      const isClosed = projectIdsHoldingDetails(log).some((id) => closed.has(id));
      return isClosed ? withoutDetails(log) : log;
    });
  }
}

/** The projects a row is about: by its own column, as its target, or named in its details. */
function projectIdsHoldingDetails({
  action,
  projectId,
  targetKind,
  targetId,
  payload,
  args,
  before,
  after,
}: EnrichedAuditLog): string[] {
  if (RECORDS_OF_LOOKS.has(action)) return [];
  return [
    projectId,
    targetKind === "project" ? targetId : null,
    ...projectIdsNamedIn([payload, args, before, after]),
  ].filter((id) => id !== null);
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
