/** What an error says, for the text of one that tells an operator what to do about it. */
export const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
