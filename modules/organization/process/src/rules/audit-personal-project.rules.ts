import {
  auditTargetNameMetadataSchema,
  type EnrichedAuditLog,
} from "@langwatch/organization-contract";
import { z } from "zod";

type StoredAuditRow = Readonly<{
  action: string;
  projectId: string | null;
  targetId: string | null;
  metadata?: unknown;
}>;

/** The action of a row that records a look inside personal projects (ADR-272). */
export const PERSONAL_PROJECT_LOOK_ACTION = "personal_project.view";
const RIGHT_ACTIONS: ReadonlySet<string> = new Set([
  "personal_project.right_given",
  "personal_project.right_taken",
]);
const lookMetadataSchema = z.object({ projectIds: z.array(z.string().min(1)) });

/** Who was given, or lost, the right to look inside personal projects (ADR-272); null elsewhere. */
export function extractAuditRightReceiverId(
  row: Pick<StoredAuditRow, "action" | "targetId">,
): string | null {
  return RIGHT_ACTIONS.has(row.action) ? row.targetId : null;
}

/** What an entry is about, by the name its row recorded, else by its receiver's name or email. */
export function pickAuditTargetName({
  metadata,
  receiver,
}: {
  metadata: unknown;
  receiver: Readonly<{ name: string | null; email: string | null }> | undefined;
}): string | null {
  const recorded = auditTargetNameMetadataSchema.safeParse(metadata).data?.targetName;
  return recorded ?? [receiver?.name, receiver?.email].find((known) => !!known) ?? null;
}

/** The projects one look covered, when the row names no single one. */
export function auditLookProjectIds(row: Omit<StoredAuditRow, "targetId">): string[] {
  if (row.action !== PERSONAL_PROJECT_LOOK_ACTION || row.projectId) return [];
  return lookMetadataSchema.safeParse(row.metadata).data?.projectIds ?? [];
}

/** Those projects by name for the row's reader; no field at all on every other row. */
export function auditLookProjects({
  row,
  findName,
}: {
  row: Omit<StoredAuditRow, "targetId">;
  findName: (projectId: string) => string | undefined;
}): Pick<EnrichedAuditLog, "projects"> {
  const ids = auditLookProjectIds(row);
  if (ids.length === 0) return {};
  return { projects: ids.map((id) => ({ id, name: findName(id) ?? null })) };
}
