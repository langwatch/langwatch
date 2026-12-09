/**
 * The most runs a plan keeps in flight, as a person types it.
 * @see modules/suite/specs/suite-run-max-parallel.feature
 */

export const MAX_PARALLEL_ERROR = "Enter a whole number of 1 or more, or leave it empty";

/** The one input a stored limit reads as; no limit is an empty field. */
export function maxParallelInputOf(stored: number | null | undefined): string {
  return stored == null ? "" : String(stored);
}

/** Why the typed limit is refused. An empty field (no limit) or a whole number of 1+ passes. */
export function maxParallelError(typed: string): string | null {
  const trimmed = typed.trim();
  if (trimmed === "") return null;
  return /^\d+$/.test(trimmed) && Number(trimmed) >= 1 ? null : MAX_PARALLEL_ERROR;
}

/** The limit a valid input sends; null for an empty one. Check `maxParallelError` first. */
export function maxParallelOf(typed: string): number | null {
  return typed.trim() === "" ? null : Number(typed);
}
