/** `--fail-on rude,unhelpful` as the answers that fail a judge. */
export const readFailOn = (value: string): string[] =>
  value
    .split(",")
    .map((answer) => answer.trim())
    .filter(Boolean);

/** The same on an update, where `none` clears the saved answers. */
export const readFailOnUpdate = (value: string): string[] | null =>
  value === "none" ? null : readFailOn(value);
