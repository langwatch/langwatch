/**
 * Test-only doubles for a peer's suite. Application code reaches notification only through
 * `NotificationApi`.
 */
export {
  type DeliveredMail,
  notificationsOverResend,
} from "./support/notifications-over-resend.test-fakes.ts";
