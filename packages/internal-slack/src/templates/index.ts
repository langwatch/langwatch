import type { RegisteredNotice } from "../notice.ts";
import { accountPaymentFailedNotice } from "./account-payment-failed-notice.ts";
import { billingThresholdFailureNotice } from "./billing-threshold-failure-notice.ts";
import { blockedSignUpNotice, type BlockedSignUpNoticeProps } from "./blocked-sign-up-notice.ts";
import { duplicateActiveSubscriptionsNotice } from "./duplicate-active-subscriptions-notice.ts";
import { licensePurchaseNotice } from "./license-purchase-notice.ts";
import { planLimitReachedNotice, resourceLimitReachedNotice } from "./limit-notices.ts";
import {
  newOrganizationNotice,
  type NewOrganizationNoticeProps,
} from "./new-organization-notice.ts";
import { newUserNotice, type NewUserNoticeProps } from "./new-user-notice.ts";
import {
  scimSyncSummaryNotice,
  type ScimSyncSummaryNoticeProps,
} from "./scim-sync-summary-notice.ts";
import { selfHostedSignalNotice } from "./self-hosted-signal-notice.ts";
import {
  seatRequestedNotice,
  subscriptionActivatedNotice,
  subscriptionCancelledNotice,
  subscriptionProspectiveNotice,
} from "./subscription-notices.ts";
import { upgradeDiagnosticsNotice } from "./upgrade-diagnostics-notice.ts";

/** Every notice LangWatch posts to its own team, in the order the preview lists them. */
export const slackNotices: readonly RegisteredNotice[] = [
  newOrganizationNotice,
  newUserNotice,
  blockedSignUpNotice,
  scimSyncSummaryNotice,
  subscriptionProspectiveNotice,
  subscriptionActivatedNotice,
  subscriptionCancelledNotice,
  seatRequestedNotice,
  licensePurchaseNotice,
  billingThresholdFailureNotice,
  accountPaymentFailedNotice,
  duplicateActiveSubscriptionsNotice,
  planLimitReachedNotice,
  resourceLimitReachedNotice,
  selfHostedSignalNotice,
  upgradeDiagnosticsNotice,
];

export type {
  BlockedSignUpNoticeProps,
  NewOrganizationNoticeProps,
  NewUserNoticeProps,
  ScimSyncSummaryNoticeProps,
};

export {
  accountPaymentFailedNotice,
  billingThresholdFailureNotice,
  blockedSignUpNotice,
  duplicateActiveSubscriptionsNotice,
  licensePurchaseNotice,
  newOrganizationNotice,
  newUserNotice,
  planLimitReachedNotice,
  resourceLimitReachedNotice,
  scimSyncSummaryNotice,
  seatRequestedNotice,
  selfHostedSignalNotice,
  subscriptionActivatedNotice,
  subscriptionCancelledNotice,
  subscriptionProspectiveNotice,
  upgradeDiagnosticsNotice,
};
