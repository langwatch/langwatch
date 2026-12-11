/**
 * Test-only doubles for a peer's suite. Application code reaches notification only through
 * `NotificationApi` and `NotificationService`.
 */
export {
  type NotificationsOverMemory,
  notificationsOverMemory,
} from "./support/notifications-over-memory.test-fakes.ts";
export {
  type DeliveredMail,
  notificationsOverResend,
} from "./support/notifications-over-resend.test-fakes.ts";
