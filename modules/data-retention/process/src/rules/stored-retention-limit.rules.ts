/** A statement stopped at its time (159, 160 when estimated) or memory (241) limit. */
const OVER_LIMIT_CODES: ReadonlySet<string> = new Set(["159", "160", "241"]);
const OVER_LIMIT_MESSAGE = /TIMEOUT_EXCEEDED|TOO_SLOW|MEMORY_LIMIT_EXCEEDED/;

/** Whether ClickHouse stopped a read at a limit, so that one of fewer rows may answer. */
export function isReadOverLimit(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = "code" in error ? String(error.code) : "";
  return OVER_LIMIT_CODES.has(code) || OVER_LIMIT_MESSAGE.test(error.message);
}
