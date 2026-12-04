/**
 * Test-only doubles for a peer's suite. Application code reaches the notification module only
 * through `NotificationService`.
 */
export {
  type NotificationsOverMemory,
  notificationsOverMemory,
} from "./support/notifications-over-memory.test-fakes.ts";
