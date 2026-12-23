/** `projectId`, `projectIds`, `sourceProjectId`, `trace_project_id` and the like. */
const NAMES_PROJECTS = /project_?ids?$/i;

/**
 * The projects an audit row's details name, wherever in them they do: copying from a project, or a
 * setting scoped to one, is recorded under another project or none (ADR-272).
 */
export function projectIdsNamedIn(value: unknown): string[] {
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
