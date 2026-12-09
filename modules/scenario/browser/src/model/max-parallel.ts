/**
 * The most runs a plan keeps in flight, as a person types it.
 * @see modules/suite/specs/suite-run-max-parallel.feature
 */

/** Blank, or anything but a whole number of at least one, means no limit. */
export function maxParallelOf(typed: string): number | null {
  const value = Number(typed);
  return typed.trim() !== "" && Number.isInteger(value) && value >= 1 ? value : null;
}
