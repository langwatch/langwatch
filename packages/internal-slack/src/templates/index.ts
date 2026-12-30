import type { RegisteredNotice } from "../notice.ts";
import { accountPaymentFailedNotice } from "./account-payment-failed-notice.ts";
import { billingThresholdFailureNotice } from "./billing-threshold-failure-notice.ts";
import { CREDITS_PAYMENT_EVENTS, creditsPaymentNotice } from "./credits-payment-notice.ts";
import { duplicateActiveSubscriptionsNotice } from "./duplicate-active-subscriptions-notice.ts";
import { licensePurchaseNotice } from "./license-purchase-notice.ts";
import { planLimitReachedNotice, resourceLimitReachedNotice } from "./limit-notices.ts";
import { overseerAccessRequestedNotice } from "./overseer-access-requested-notice.ts";
import { piiChecksMaximumNotice } from "./pii-checks-maximum-notice.ts";
import { piiFinancingCapNotice } from "./pii-financing-cap-notice.ts";
import { piiNotChargeableNotice } from "./pii-not-chargeable-notice.ts";
import {
  scimSyncSummaryNotice,
  type ScimSyncSummaryNoticeProps,
} from "./scim-sync-summary-notice.ts";
import { selfHostedSignalNotice } from "./self-hosted-signal-notice.ts";
import {
  renderSignUpCardLine,
  signUpCardNotice,
  type SignUpCardNoticeProps,
} from "./sign-up-card-notice.ts";
import {
  signUpRefusalDigestNotice,
  type SignUpRefusalDigestNoticeProps,
} from "./sign-up-refusal-digest-notice.ts";
import {
  seatRequestedNotice,
  subscriptionActivatedNotice,
  subscriptionCancelledNotice,
  subscriptionProspectiveNotice,
} from "./subscription-notices.ts";
import { upgradeDiagnosticsNotice } from "./upgrade-diagnostics-notice.ts";

/** Every notice LangWatch posts to its own team, in the order the preview lists them. */
export const slackNotices: readonly RegisteredNotice[] = [
  signUpCardNotice,
  signUpRefusalDigestNotice,
  scimSyncSummaryNotice,
  overseerAccessRequestedNotice,
  subscriptionProspectiveNotice,
  subscriptionActivatedNotice,
  subscriptionCancelledNotice,
  seatRequestedNotice,
  licensePurchaseNotice,
  billingThresholdFailureNotice,
  accountPaymentFailedNotice,
  creditsPaymentNotice,
  duplicateActiveSubscriptionsNotice,
  planLimitReachedNotice,
  resourceLimitReachedNotice,
  piiChecksMaximumNotice,
  piiFinancingCapNotice,
  piiNotChargeableNotice,
  selfHostedSignalNotice,
  upgradeDiagnosticsNotice,
];

export type { ScimSyncSummaryNoticeProps, SignUpCardNoticeProps, SignUpRefusalDigestNoticeProps };

export {
  accountPaymentFailedNotice,
  billingThresholdFailureNotice,
  CREDITS_PAYMENT_EVENTS,
  creditsPaymentNotice,
  duplicateActiveSubscriptionsNotice,
  licensePurchaseNotice,
  overseerAccessRequestedNotice,
  piiChecksMaximumNotice,
  piiFinancingCapNotice,
  piiNotChargeableNotice,
  planLimitReachedNotice,
  resourceLimitReachedNotice,
  scimSyncSummaryNotice,
  seatRequestedNotice,
  selfHostedSignalNotice,
  renderSignUpCardLine,
  signUpCardNotice,
  signUpRefusalDigestNotice,
  subscriptionActivatedNotice,
  subscriptionCancelledNotice,
  subscriptionProspectiveNotice,
  upgradeDiagnosticsNotice,
};
