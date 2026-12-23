/** Rows about who may look and who looked: they never hold content, so all readers see them. */
const RECORDS_OF_LOOKS: ReadonlySet<string> = new Set([
  "personal_project.view",
  "personal_project.right_given",
  "personal_project.right_taken",
]);

/** `projectId`, `projectIds`, `sourceProjectId`, `trace_project_id` and the like. */
const NAMES_PROJECTS = /project_?ids?$/i;

/** An audit row, with whatever it holds of what was asked and what changed. */
export type AuditedRow = Readonly<{
  action: string;
  projectId?: string | null | undefined;
  targetKind?: string | null | undefined;
  targetId?: string | null | undefined;
  details: readonly unknown[];
}>;

/**
 * The projects an audit row is about: by its own column, as its target, or named in its details.
 * What the row holds is shown only to those who may see inside each of them (ADR-272, decision 8).
 */
export function auditedProjectIds({
  action,
  projectId,
  targetKind,
  targetId,
  details,
}: AuditedRow): string[] {
  if (RECORDS_OF_LOOKS.has(action)) return [];
  const target = targetKind === "project" ? targetId : null;
  const ids = [projectId, target, ...projectIdsNamedIn(details)];
  return [...new Set(ids.filter((id) => typeof id === "string"))];
}

/** Wherever in the details they are: copying from a project is recorded under another, or none. */
function projectIdsNamedIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(projectIdsNamedIn);
  if (typeof value !== "object" || value === null) return [];
  const named = Object.entries(value).flatMap(([key, held]) =>
    NAMES_PROJECTS.test(key) ? stringsIn(held) : projectIdsNamedIn(held),
  );
  return [...named, ...projectScopeIn(value)];
}

/** `{ scopeType: "PROJECT", scopeId }`, and the same said with `type` and `id`. */
function projectScopeIn(value: object): string[] {
  const { scopeType, scopeId, type, id } = value as Readonly<Record<string, unknown>>;
  const isProject = [scopeType, type].some(
    (kind) => typeof kind === "string" && kind.toLowerCase() === "project",
  );
  return isProject ? stringsIn(scopeId ?? id) : [];
}

function stringsIn(value: unknown): string[] {
  return [value].flat().filter((item): item is string => typeof item === "string");
}
