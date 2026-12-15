/** Why the Results tab refuses to show, read from a handled error's wire code. */

/** Why the Results tab cannot show: the editor is off, or the evaluation is not the project's. */
export type ResultsRefusal = "not_enabled" | "not_found";

/** The wire message of a handled error is its code (#5984), so the code is read from it. */
export function refusalOf(error: unknown): ResultsRefusal | null {
  const message =
    error !== null && typeof error === "object" && "message" in error ? error.message : null;
  if (message === "online_evaluations_editor_not_enabled") return "not_enabled";
  if (message === "monitor_not_found") return "not_found";
  return null;
}
