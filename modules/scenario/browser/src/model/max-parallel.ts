/**
 * The most runs a plan keeps in flight, as a person types it.
 * @see modules/suite/specs/suite-run-max-parallel.feature
 */
import { MAX_PARALLEL_RUNS } from "@langwatch/suite-contract";

export const MAX_PARALLEL_ERROR = `Enter a whole number from 1 to ${MAX_PARALLEL_RUNS}, or leave it empty`;

/** The run dialog's one-line help, the one place it names the limit. */
export const MAX_PARALLEL_HELP = `Up to ${MAX_PARALLEL_RUNS}; empty runs all at once.`;

/** The one input a stored limit reads as; no limit is an empty field. */
export function maxParallelInputOf(stored: number | null | undefined): string {
  return stored == null ? "" : String(stored);
}

/** Why the typed limit is refused. An empty field (no limit) or a whole number in range passes. */
export function maxParallelError(typed: string): string | null {
  const trimmed = typed.trim();
  if (trimmed === "") return null;
  const limit = Number(trimmed);
  return /^\d+$/.test(trimmed) && limit >= 1 && limit <= MAX_PARALLEL_RUNS
    ? null
    : MAX_PARALLEL_ERROR;
}

/** The limit a valid input sends; null for an empty one. Check `maxParallelError` first. */
export function maxParallelOf(typed: string): number | null {
  return typed.trim() === "" ? null : Number(typed);
}
