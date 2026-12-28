/** Whether the project has no evaluation at the address, read from a handled error's wire code. */
export function isMonitorNotFound(error: unknown): boolean {
  // The wire message of a handled error is its code (#5984).
  return (
    error !== null &&
    typeof error === "object" &&
    "message" in error &&
    error.message === "monitor_not_found"
  );
}
