import type { AuditLogApi, AuditLogJsonValue } from "@langwatch/audit-log-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import { retentionTestGraph } from "../../app/__tests__/data-retention.fixture.ts";

const organizationId = retentionTestGraph.organizationId ?? "";

/** One row of the organization's log; it names the test project unless it says otherwise. */
export type AuditEntry = {
  action: string;
  at?: number;
  projectId?: string | null;
  args?: AuditLogJsonValue;
};

/** Answers the two reads as the log does: the listing names no arguments, the history does. */
export function auditLogOf(entries: readonly AuditEntry[]): AuditLogApi {
  const rows = entries.map((entry, index) => ({
    id: `entry-${String(index).padStart(5, "0")}`,
    createdAt: new Date(entry.at ?? 2_000),
    action: entry.action,
    projectId: entry.projectId === undefined ? retentionTestGraph.projectId : entry.projectId,
    args: entry.args ?? null,
  }));
  return createApiFixture<AuditLogApi>({
    findForOrganization: async ({ afterMs, afterId, limit }) =>
      rows
        .filter(({ id, createdAt }) => {
          const at = createdAt.getTime();
          return at > afterMs || (at === afterMs && id > afterId);
        })
        .toSorted((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
        .slice(0, limit)
        .map(({ args: _args, ...row }) => ({
          ...row,
          organizationId,
          userId: "user-1",
          actorUserId: null,
          error: null,
          ipAddress: null,
          userAgent: null,
          targetKind: null,
          targetId: null,
          auditedProjectIds: [],
        })),
    listEntityHistory: async (input) =>
      rows
        .filter((row) => row.projectId === input.projectId)
        .filter((row) => row.action.startsWith(input.actionPrefix))
        .slice(0, input.limit)
        .map(({ id, action, createdAt, args }) => ({
          id,
          userId: "user-1",
          action,
          createdAt,
          args,
        })),
  });
}
