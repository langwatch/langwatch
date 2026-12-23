/** `--fail-on rude,unhelpful` as the answers that fail a judge; `none` clears them on an update. */
export const readFailOn = (value: string | undefined): string[] | null | undefined => {
  if (value === undefined) return undefined;
  if (value === "none") return null;
  return value
    .split(",")
    .map((answer) => answer.trim())
    .filter(Boolean);
};
