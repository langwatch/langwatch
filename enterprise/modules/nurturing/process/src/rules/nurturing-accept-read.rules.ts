// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/**
 * Runs a read an accepted sign-up needs, naming its step and the error's class if it fails. The
 * cause's message is dropped: a store's error can carry a query, an address or a person's data.
 */
export function readFor<Value>({
  step,
  read,
}: {
  step: string;
  read: () => Promise<Value>;
}): Promise<Value> {
  return read().catch((cause: unknown) => {
    const errorType = errorTypeOf(cause);
    throw Object.assign(new Error(`could not read ${step} (${errorType})`), { step, errorType });
  });
}

/** The error's class name, never its message: for a failed read, the class of what it hit. */
export function errorTypeOf(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  return "errorType" in error && typeof error.errorType === "string" ? error.errorType : error.name;
}

/** The step that failed: a named read, or else a send. */
export function failedStepOf(error: unknown): string {
  return error instanceof Error && "step" in error && typeof error.step === "string"
    ? error.step
    : "send";
}
