/**
 * The server's SLOW_QUERY note for one run: what it cost, the heavy part and the fixes, in the
 * words every surface (editor, Langy, REST, CLI) reads. Null when the run earned none.
 */

const SLOW_QUERY_CODE = "SLOW_QUERY";

export function slowQueryNoteOf(diagnostics: readonly Record<string, unknown>[]): string | null {
  const note = diagnostics.find((diagnostic) => diagnostic.code === SLOW_QUERY_CODE);
  return typeof note?.message === "string" ? note.message : null;
}
