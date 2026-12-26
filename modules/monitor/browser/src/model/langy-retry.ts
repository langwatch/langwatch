import { readHandledError } from "@langwatch/handled-error/read-handled-error";

/** Whether asking Langy again could work: a provider's refusal or an invalid answer says not. */
export function canAskAgain(error: unknown): boolean {
  return readHandledError(error)?.retryable ?? true;
}
