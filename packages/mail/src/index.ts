/**
 * Transactional message templates moved from platform/app; notification sends them.
 * Messages carry built links, never base URLs.
 */
export {
  sendEmail,
  type EmailAttachment,
  type EmailContent,
  type MailSender,
} from "./email-sender.ts";
export { MailRender } from "./mail-render.ts";
export { withLinkMarker, type LinkMarker } from "./link-marker.ts";
export { mailTemplates } from "./templates/index.ts";
export { propsFormSchema, renderMailTemplate } from "./templates/registry.ts";
export type { MailFixture, MailTemplate } from "./templates/registry.ts";
export { expressive } from "./templates/email-layout.tsx";
export type { PlatformOperatorChangeEmailProps } from "./templates/platform-operator-change-email.tsx";
export type { UpgradeAlertEmailProps } from "./templates/upgrade-alert-email.tsx";
export type { ModelShutdownEmailProps } from "./templates/model-shutdown-email.tsx";
export type { MonitorAutoPausedEmailProps } from "./templates/monitor-auto-paused-email.tsx";
export type { MonitorQueryRefusedEmailProps } from "./templates/monitor-query-refused-email.tsx";
export type { StaffAccessNoticeEmailProps } from "./templates/staff-access-notice-email.tsx";
export type { TraceErasureCompletedEmailProps } from "./templates/trace-erasure-completed-email.tsx";
export type { TraceErasureFailedEmailProps } from "./templates/trace-erasure-failed-email.tsx";
export type {
  DigestWeekEvaluator,
  DigestWeekFoldedRow,
  DigestWeekProps,
  DigestWeekRow,
} from "./templates/digest-week.tsx";
export type { DigestTracesWeekProps } from "./templates/digest-traces-week.tsx";
export { ReactEmailMailRenderer } from "./adapters/react-email.render.adapter.ts";
export {
  renderTriggerDigestEmail,
  type TriggerDigestEntry,
  type TriggerDigestMail,
} from "./templates/trigger-digest-email.tsx";
export { sendBudgetIncreaseRequestEmail } from "./templates/budget-increase-request-email.tsx";
export type { SendBudgetIncreaseRequestEmailInput } from "./templates/budget-increase-request-email.tsx";
export { sendInviteEmail } from "./templates/invite-email.tsx";
export { sendInviteReRequestEmail } from "./templates/invite-re-request-email.tsx";
export {
  joinRequestExpiredSubject,
  joinRequestReminderSubject,
  renderJoinRequestExpiredEmail,
  renderJoinRequestReminderEmail,
  sendDomainAutoJoinedEmail,
  sendJoinRequestApprovedEmail,
  sendJoinRequestArrivedEmail,
  sendJoinRequestExpiredEmail,
  sendJoinRequestReminderEmail,
  sendJoinRequestRejectedEmail,
} from "./templates/join-request-emails.tsx";
export {
  automationLimitEmailSubject,
  renderAutomationLimitEmail,
  sendAutomationLimitEmail,
  type AutomationLimitKind,
} from "./templates/automation-limit-email.tsx";
export { sendAutomationQueryRefusedEmail } from "./templates/automation-query-refused-email.tsx";
export {
  sendConnectedStatementEmail,
  type ConnectedStatementEmailProps,
} from "./templates/connected-statement-email.tsx";
export {
  sendIdpRefusedSignInEmail,
  sendSeatRequestAnsweredEmail,
  sendSeatRequestEmail,
  sendTeamAccessRequestEmail,
  type SeatRequestAnsweredProps,
  type SeatRequestProps,
  type TeamAccessRequestProps,
} from "./templates/seat-request-emails.tsx";
export { sendLicenseEmail } from "./templates/license-email.tsx";
export { sendResetPasswordEmail } from "./templates/reset-password-email.tsx";
export {
  sendCliSignInNoticeEmail,
  type CliSignInNoticeEmailProps,
} from "./templates/cli-sign-in-notice-email.tsx";
export { sendSignUpVerificationEmail } from "./templates/sign-up-verification-email.tsx";
export { sendSignUpAccountExistsEmail } from "./templates/sign-up-account-exists-email.tsx";
export { sendAddressConfirmationEmail } from "./templates/address-confirmation-email.tsx";
export { sendOrganizationMfaRequirementEmail } from "./templates/organization-mfa-requirement-email.tsx";
export {
  sendSsoDomainProofLapsedEmail,
  sendSsoDomainProofWaveringEmail,
} from "./templates/sso-domain-proof-emails.tsx";
export { sendUsageLimitEmail } from "./templates/usage-limit-email.tsx";
export {
  sendPaymentRecoveryEmail,
  type PaymentRecoveryEmailProps,
} from "./templates/payment-recovery-email.tsx";
export {
  billingFixedEmailProps,
  sendBillingFixedEmail,
  type BillingFixedEmailProps,
} from "./templates/billing-fixed-email.tsx";
export {
  creditsAutoTopUpEmailProps,
  sendCreditsAutoTopUpEmail,
  type CreditsAutoTopUpEmailProps,
} from "./templates/credits-auto-top-up-email.tsx";
export {
  creditPaymentFailedEmailProps,
  sendCreditPaymentFailedEmail,
  type CreditPaymentFailedEmailProps,
} from "./templates/credit-payment-failed-email.tsx";
export {
  creditsRanOutEmailProps,
  sendCreditsRanOutEmail,
  type CreditsRanOutEmailProps,
} from "./templates/credits-ran-out-email.tsx";
