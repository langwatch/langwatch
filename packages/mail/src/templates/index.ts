import { addressConfirmationEmailTemplate } from "./address-confirmation-email.tsx";
import { automationLimitEmailTemplate } from "./automation-limit-email.tsx";
import { automationQueryRefusedEmailTemplate } from "./automation-query-refused-email.tsx";
import { billingFixedEmailTemplate } from "./billing-fixed-email.tsx";
import { budgetIncreaseRequestEmailTemplate } from "./budget-increase-request-email.tsx";
import { cliSignInNoticeEmailTemplate } from "./cli-sign-in-notice-email.tsx";
import { connectedStatementEmailTemplate } from "./connected-statement-email.tsx";
import { creditPaymentFailedEmailTemplate } from "./credit-payment-failed-email.tsx";
import { creditsAutoTopUpEmailTemplate } from "./credits-auto-top-up-email.tsx";
import { creditsRanOutEmailTemplate } from "./credits-ran-out-email.tsx";
import { digestTracesWeekTemplate } from "./digest-traces-week.tsx";
import { digestWeekTemplate } from "./digest-week.tsx";
import { inviteEmailTemplate } from "./invite-email.tsx";
import { inviteReRequestEmailTemplate } from "./invite-re-request-email.tsx";
import {
  domainAutoJoinedTemplate,
  joinRequestApprovedTemplate,
  joinRequestArrivedTemplate,
  joinRequestExpiredTemplate,
  joinRequestRejectedTemplate,
  joinRequestReminderTemplate,
} from "./join-request-emails.tsx";
import { licenseEmailTemplate } from "./license-email.tsx";
import { modelShutdownEmailTemplate } from "./model-shutdown-email.tsx";
import { monitorAutoPausedEmailTemplate } from "./monitor-auto-paused-email.tsx";
import { monitorQueryRefusedEmailTemplate } from "./monitor-query-refused-email.tsx";
import { organizationMfaRequirementEmailTemplate } from "./organization-mfa-requirement-email.tsx";
import { paymentRecoveryEmailTemplate } from "./payment-recovery-email.tsx";
import { platformOperatorChangeEmailTemplate } from "./platform-operator-change-email.tsx";
import type { MailTemplate } from "./registry.ts";
import { resetPasswordEmailTemplate } from "./reset-password-email.tsx";
import {
  idpRefusedSignInTemplate,
  seatRequestAnsweredTemplate,
  seatRequestTemplate,
  teamAccessRequestTemplate,
} from "./seat-request-emails.tsx";
import { signUpAccountExistsEmailTemplate } from "./sign-up-account-exists-email.tsx";
import { signUpVerificationEmailTemplate } from "./sign-up-verification-email.tsx";
import {
  ssoDomainProofLapsedTemplate,
  ssoDomainProofWaveringTemplate,
} from "./sso-domain-proof-emails.tsx";
import { staffAccessNoticeEmailTemplate } from "./staff-access-notice-email.tsx";
import { traceErasureCompletedEmailTemplate } from "./trace-erasure-completed-email.tsx";
import { traceErasureFailedEmailTemplate } from "./trace-erasure-failed-email.tsx";
import { triggerDigestEmailTemplate } from "./trigger-digest-email.tsx";
import { upgradeAlertEmailTemplate } from "./upgrade-alert-email.tsx";
import { usageLimitEmailTemplate } from "./usage-limit-email.tsx";

/**
 * Discovery surface for all transactional messages (preview studio uses it). Ordered:
 * pre-account messages → admin messages → product usage messages.
 */
export const mailTemplates: readonly MailTemplate[] = [
  signUpVerificationEmailTemplate,
  signUpAccountExistsEmailTemplate,
  addressConfirmationEmailTemplate,
  resetPasswordEmailTemplate,
  cliSignInNoticeEmailTemplate,
  inviteEmailTemplate,
  inviteReRequestEmailTemplate,
  joinRequestArrivedTemplate,
  joinRequestReminderTemplate,
  joinRequestApprovedTemplate,
  joinRequestRejectedTemplate,
  joinRequestExpiredTemplate,
  domainAutoJoinedTemplate,
  seatRequestTemplate,
  seatRequestAnsweredTemplate,
  idpRefusedSignInTemplate,
  teamAccessRequestTemplate,
  ssoDomainProofWaveringTemplate,
  ssoDomainProofLapsedTemplate,
  organizationMfaRequirementEmailTemplate,
  licenseEmailTemplate,
  upgradeAlertEmailTemplate,
  staffAccessNoticeEmailTemplate,
  platformOperatorChangeEmailTemplate,
  connectedStatementEmailTemplate,
  paymentRecoveryEmailTemplate,
  billingFixedEmailTemplate,
  creditsRanOutEmailTemplate,
  creditsAutoTopUpEmailTemplate,
  creditPaymentFailedEmailTemplate,
  budgetIncreaseRequestEmailTemplate,
  usageLimitEmailTemplate,
  automationLimitEmailTemplate,
  automationQueryRefusedEmailTemplate,
  modelShutdownEmailTemplate,
  monitorAutoPausedEmailTemplate,
  monitorQueryRefusedEmailTemplate,
  traceErasureCompletedEmailTemplate,
  traceErasureFailedEmailTemplate,
  triggerDigestEmailTemplate,
  digestWeekTemplate,
  digestTracesWeekTemplate,
];

export { defineTemplate, propsFormSchema, renderMailTemplate } from "./registry.ts";
export type { MailFixture, MailTemplate } from "./registry.ts";
