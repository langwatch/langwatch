/**
 * A draft's revision as Langy holds it between two calls: which opening of the page it was read
 * from, and how many edits that draft had. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature
 */

/** The revision of a draft, named so that another opening of the page never matches it. */
export function revisionTextOf({
  opening,
  revision,
}: {
  /** What tells this opening of the page from every other one. */
  opening: string;
  revision: number;
}): string {
  return `${opening}.${revision}`;
}

export type RevisionReading =
  | Readonly<{ kind: "this_opening"; revision: number }>
  | Readonly<{ kind: "other_opening" }>;

/** The edit this text names, if it was read from this opening of the page. */
export function readRevisionText({
  text,
  opening,
}: {
  text: string;
  opening: string;
}): RevisionReading {
  const start = `${opening}.`;
  const count = text.startsWith(start) ? text.slice(start.length) : "";
  if (!/^\d+$/.test(count)) return { kind: "other_opening" };
  return { kind: "this_opening", revision: Number(count) };
}
