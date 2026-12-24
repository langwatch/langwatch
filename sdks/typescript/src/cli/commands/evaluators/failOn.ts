import { commandValidationError, reportCommandError } from "../../utils/errorOutput";

const answersOf = (value: string, hint: string): string[] => {
  const answers = value
    .split(",")
    .map((answer) => answer.trim())
    .filter(Boolean);
  if (answers.length > 0) return answers;
  reportCommandError({
    error: commandValidationError(`--fail-on names no answer: ${hint}`, { fields: ["failOn"] }),
  });
  process.exit(1);
};

/** `--fail-on rude,unhelpful` as the answers that fail a judge; an empty list is refused. */
export const readFailOn = (value: string): string[] =>
  answersOf(value, "pass at least one, such as --fail-on rude, or leave it out");

/** The same on an update, where `none` clears the saved answers. */
export const readFailOnUpdate = (value: string): string[] | null =>
  value === "none"
    ? null
    : answersOf(value, "pass at least one, such as --fail-on rude, or none to clear them");
