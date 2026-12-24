/** Where this browser stands on telling its operator about their agents' requests. */

export type NotificationState = "reading" | "unsupported" | "blocked" | "off" | "failed" | "on";

/**
 * `on` only once the server took this browser on this page load: a choice made elsewhere, or a
 * permission alone, says nothing about a push reaching here.
 */
export function notificationStateOf({
  isSupported,
  permission,
  choice,
  isReading,
  isStored,
}: {
  isSupported: boolean;
  permission: "granted" | "denied" | "default" | "unsupported";
  choice: "enabled" | "declined" | null;
  isReading: boolean;
  /** Whether the server took this browser since the page opened; null while that is not known. */
  isStored: boolean | null;
}): NotificationState {
  if (!isSupported || permission === "unsupported") return "unsupported";
  if (permission === "denied") return "blocked";
  if (isReading) return "reading";
  if (permission === "granted" && isStored === false) return "failed";
  if (permission !== "granted" || choice !== "enabled") return "off";
  return isStored === null ? "reading" : "on";
}
