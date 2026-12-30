const isMessage = (warning: unknown): warning is { message: string } =>
  typeof (warning as { message?: unknown } | null)?.message === "string";

/**
 * Prints what a save warned about its model, such as that its provider shuts it down soon. It goes
 * to stderr, so it never mixes with what a script reads.
 */
export const printModelWarnings = (answer: unknown): void => {
  const warnings = (answer as { warnings?: unknown } | null)?.warnings;
  if (!Array.isArray(warnings)) return;
  for (const { message } of warnings.filter(isMessage)) {
    process.stderr.write(`Warning: ${message}\n`);
  }
};
