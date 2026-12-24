// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/** Runs a read an accepted sign-up needs, naming its step on the error if it fails. */
export function readFor<Value>({
  step,
  read,
}: {
  step: string;
  read: () => Promise<Value>;
}): Promise<Value> {
  return read().catch((cause: unknown) => {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw Object.assign(new Error(`could not read ${step}: ${reason}`, { cause }), { step });
  });
}

/** The step that failed: a named read, or else a send. */
export function failedStepOf(error: unknown): string {
  return error instanceof Error && "step" in error && typeof error.step === "string"
    ? error.step
    : "send";
}
