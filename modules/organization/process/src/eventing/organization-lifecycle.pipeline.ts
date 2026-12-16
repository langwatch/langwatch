import {
  AUTHZ_MEMBER_OFFBOARDED_EVENT_TYPE,
  authzMemberOffboardedEventDataSchema,
} from "@langwatch/authz-contract";
import {
  CHECKOUT_CURRENCY_SELECTED_EVENT_TYPE,
  checkoutCurrencySelectedEventDataSchema,
  PLAN_LIMIT_ALERT_SENT_EVENT_TYPE,
  planLimitAlertSentEventDataSchema,
  PRICING_MODEL_CHANGED_EVENT_TYPE,
  pricingModelChangedEventDataSchema,
  SEAT_CHECKOUT_PAID_EVENT_TYPE,
  SEAT_CHECKOUTS_ABANDONED_EVENT_TYPE,
  seatCheckoutPaidEventDataSchema,
  seatCheckoutsAbandonedEventDataSchema,
  SEAT_INVOICE_PAID_EVENT_TYPE,
  type SeatCheckoutPaidEventData,
  seatInvoicePaidEventDataSchema,
  type SeatInvoicePaidEventData,
} from "@langwatch/enterprise-billing-contract";
import {
  CONNECT_SERVICE_SWITCHED_EVENT_TYPE,
  connectServiceSwitchedEventDataSchema,
  LICENSE_CLEARED_EVENT_TYPE,
  LICENSE_STORED_EVENT_TYPE,
  LICENSE_SYNC_FINISHED_EVENT_TYPE,
  licenseClearedEventDataSchema,
  licenseStoredEventDataSchema,
  licenseSyncFinishedEventDataSchema,
  SELF_HOSTED_CUSTOMER_LICENSED_EVENT_TYPE,
  selfHostedCustomerLicensedEventDataSchema,
} from "@langwatch/enterprise-licensing-contract";
import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
} from "@langwatch/eventing";
import {
  ORGANIZATION_AGGREGATE_TYPE,
  OrganizationNotFoundError,
} from "@langwatch/organization-contract";
import { Temporal } from "@langwatch/time";
import { USER_ERASED_EVENT_TYPE, userErasedEventDataSchema } from "@langwatch/user-contract";

import type { OrganizationModule } from "../app/organization.app.ts";
import type { OrganizationRepositories } from "../repositories/organization.repositories.ts";
import {
  RecordCreatedCommand,
  RecordIntegrationMethodChosenCommand,
  RecordInviteAcceptedCommand,
  RecordMembersInvitedCommand,
  RecordMemberDisabledCommand,
  RecordMemberEnabledCommand,
  RecordMemberRemovedCommand,
  RecordMemberListedCommand,
  RecordMemberDepartmentChangedCommand,
  RecordMemberRoleChangedCommand,
  RecordMemberAdmittedCommand,
  RecordPersonalWorkspaceProvisionedCommand,
  RecordPersonalTeamCreatedCommand,
  RecordPersonalWorkspaceArchivedCommand,
  RecordPersonalWorkspaceRevivedCommand,
  RecordPersonalWorkspaceFeaturesChangedCommand,
  RecordPresenceSettingChangedCommand,
  RecordSignedUpCommand,
  RecordTraceSharingDisabledCommand,
  RecordDocsPlaygroundSessionsDisabledCommand,
} from "./organization-lifecycle.commands.ts";
import {
  integrationMethodChosenEventSchema,
  inviteAcceptedEventSchema,
  membersInvitedEventSchema,
  ORGANIZATION_LIFECYCLE_PIPELINE_NAME,
  organizationCreatedEventSchema,
  organizationMemberDisabledEventSchema,
  organizationMemberEnabledEventSchema,
  organizationMemberRemovedEventSchema,
  organizationMemberListedEventSchema,
  organizationMemberDepartmentChangedEventSchema,
  organizationMemberRoleChangedEventSchema,
  organizationMemberAdmittedEventSchema,
  organizationPresenceSettingChangedEventSchema,
  organizationSignedUpEventSchema,
  organizationTraceSharingDisabledEventSchema,
  organizationDocsPlaygroundSessionsDisabledEventSchema,
  personalWorkspaceProvisionedEventSchema,
  personalTeamCreatedEventSchema,
  personalWorkspaceArchivedEventSchema,
  personalWorkspaceRevivedEventSchema,
  personalWorkspaceFeaturesChangedEventSchema,
} from "./organization-lifecycle.events.ts";

/** Where billing's organisation-row facts land: organization's own writers (R42). */
export type BillingFactsApplier = Pick<
  OrganizationModule,
  | "updateSentPlanLimitAlert"
  | "updateCurrency"
  | "updatePricingModel"
  | "approvePaymentPendingInvites"
  | "cancelPaymentPendingInvites"
  | "applySeatPaymentPaid"
  | "approvePaidSeatRequest"
  | "failSeatPaymentsAbandoned"
>;

/** Where licensing's facts land: organization creates and writes the rows (C3c, R42). */
export type LicensingFactsApplier = Pick<
  OrganizationModule,
  | "createSelfHostedCustomer"
  | "switchConnectService"
  | "updateConnectSyncOutcome"
  | "setLicense"
  | "clearLicense"
>;

/** Where authz's offboarding and user's erasure land: organization records the removals (§9). */
export type MemberFactsApplier = Pick<
  OrganizationModule,
  "recordMemberOffboarded" | "recordMemberErased"
>;

/** An organisation gone before its fact arrived has no row to apply it to. */
async function onLiveOrganization(apply: () => Promise<void>): Promise<void> {
  try {
    await apply();
  } catch (error) {
    if (!(error instanceof OrganizationNotFoundError)) throw error;
  }
}

/** A paid seat invoice as organization reads it: the invoice, its seats and the purpose it kept. */
function paidInvoice({ organizationId, invoiceId, seats, purpose }: SeatInvoicePaidEventData) {
  return {
    organizationId,
    payment: { kind: "invoice", invoiceId } as const,
    ...(seats === undefined ? {} : { seats }),
    ...(purpose ? { purpose } : {}),
  };
}

/** A paid seat checkout as organization reads it: the checkout and the purpose it kept. */
function paidCheckout({ organizationId, subscriptionId, purpose }: SeatCheckoutPaidEventData) {
  return {
    organizationId,
    payment: { kind: "checkout", subscriptionId } as const,
    ...(purpose ? { purpose } : {}),
  };
}

function lifecycleCommands() {
  return definePipeline({
    name: ORGANIZATION_LIFECYCLE_PIPELINE_NAME,
    aggregate: defineAggregate({ type: ORGANIZATION_AGGREGATE_TYPE }),
  })
    .withEvents([
      organizationSignedUpEventSchema,
      membersInvitedEventSchema,
      inviteAcceptedEventSchema,
      integrationMethodChosenEventSchema,
      personalWorkspaceProvisionedEventSchema,
      personalTeamCreatedEventSchema,
      personalWorkspaceArchivedEventSchema,
      personalWorkspaceRevivedEventSchema,
      personalWorkspaceFeaturesChangedEventSchema,
      organizationPresenceSettingChangedEventSchema,
      organizationTraceSharingDisabledEventSchema,
      organizationDocsPlaygroundSessionsDisabledEventSchema,
      organizationMemberDisabledEventSchema,
      organizationMemberEnabledEventSchema,
      organizationMemberRemovedEventSchema,
      organizationMemberDepartmentChangedEventSchema,
      organizationMemberRoleChangedEventSchema,
      organizationMemberAdmittedEventSchema,
      organizationCreatedEventSchema,
      organizationMemberListedEventSchema,
    ])
    .withCommand("recordSignedUp", RecordSignedUpCommand)
    .withCommand("recordMembersInvited", RecordMembersInvitedCommand)
    .withCommand("recordInviteAccepted", RecordInviteAcceptedCommand)
    .withCommand("recordIntegrationMethodChosen", RecordIntegrationMethodChosenCommand)
    .withCommand("recordPersonalWorkspaceProvisioned", RecordPersonalWorkspaceProvisionedCommand)
    .withCommand("recordPersonalTeamCreated", RecordPersonalTeamCreatedCommand)
    .withCommand("recordPersonalWorkspaceArchived", RecordPersonalWorkspaceArchivedCommand)
    .withCommand("recordPersonalWorkspaceRevived", RecordPersonalWorkspaceRevivedCommand)
    .withCommand(
      "recordPersonalWorkspaceFeaturesChanged",
      RecordPersonalWorkspaceFeaturesChangedCommand,
    )
    .withCommand("recordPresenceSettingChanged", RecordPresenceSettingChangedCommand)
    .withCommand("recordTraceSharingDisabled", RecordTraceSharingDisabledCommand)
    .withCommand(
      "recordDocsPlaygroundSessionsDisabled",
      RecordDocsPlaygroundSessionsDisabledCommand,
    )
    .withCommand("recordMemberDisabled", RecordMemberDisabledCommand)
    .withCommand("recordMemberEnabled", RecordMemberEnabledCommand)
    .withCommand("recordMemberRemoved", RecordMemberRemovedCommand)
    .withCommand("recordMemberDepartmentChanged", RecordMemberDepartmentChangedCommand)
    .withCommand("recordMemberRoleChanged", RecordMemberRoleChangedCommand)
    .withCommand("recordMemberAdmitted", RecordMemberAdmittedCommand)
    .withCommand("recordCreated", RecordCreatedCommand)
    .withCommand("recordMemberListed", RecordMemberListedCommand);
}

export type OrganizationLifecycleDefinition = ReturnType<
  ReturnType<typeof lifecycleCommands>["build"]
>;

/**
 * organization_lifecycle records; peers (nurturing, governance) react from their own side (§9).
 * It applies billing's and licensing's writes to organisation rows from their facts (R42, C3c).
 */
export function buildOrganizationLifecyclePipeline({
  billingFacts,
  licensingFacts,
  memberFacts,
}: {
  billingFacts: BillingFactsApplier;
  licensingFacts: LicensingFactsApplier;
  memberFacts: MemberFactsApplier;
}): OrganizationLifecycleDefinition {
  return lifecycleCommands()
    .withPeerSubscriber("organizationLicensingSelfHostedCustomerLicensed", {
      eventType: SELF_HOSTED_CUSTOMER_LICENSED_EVENT_TYPE,
      data: selfHostedCustomerLicensedEventDataSchema,
      handle: ({ organizationId, name }) =>
        licensingFacts.createSelfHostedCustomer({ organizationId, name }),
    })
    .withPeerSubscriber("organizationLicensingConnectServiceSwitched", {
      eventType: CONNECT_SERVICE_SWITCHED_EVENT_TYPE,
      data: connectServiceSwitchedEventDataSchema,
      handle: ({ organizationId, service, enabled }) =>
        onLiveOrganization(() =>
          licensingFacts.switchConnectService({ organizationId, service, enabled }),
        ),
    })
    .withPeerSubscriber("organizationLicensingLicenseSyncFinished", {
      eventType: LICENSE_SYNC_FINISHED_EVENT_TYPE,
      data: licenseSyncFinishedEventDataSchema,
      handle: ({ organizationId, occurredAt, error }) =>
        onLiveOrganization(() =>
          licensingFacts.updateConnectSyncOutcome({
            organizationId,
            at: Temporal.Instant.fromEpochMilliseconds(occurredAt),
            error,
          }),
        ),
    })
    .withPeerSubscriber("organizationLicensingLicenseStored", {
      eventType: LICENSE_STORED_EVENT_TYPE,
      data: licenseStoredEventDataSchema,
      handle: ({ organizationId, licenseKeyFingerprint, expiresAt, validatedAt }) =>
        onLiveOrganization(() =>
          licensingFacts.setLicense({
            organizationId,
            licenseKeyFingerprint,
            expiresAt: Temporal.Instant.fromEpochMilliseconds(expiresAt),
            validatedAt:
              validatedAt === null ? null : Temporal.Instant.fromEpochMilliseconds(validatedAt),
          }),
        ),
    })
    .withPeerSubscriber("organizationLicensingLicenseCleared", {
      eventType: LICENSE_CLEARED_EVENT_TYPE,
      data: licenseClearedEventDataSchema,
      handle: ({ organizationId }) =>
        onLiveOrganization(() => licensingFacts.clearLicense({ organizationId })),
    })
    .withPeerSubscriber("organizationBillingPlanLimitAlertSent", {
      eventType: PLAN_LIMIT_ALERT_SENT_EVENT_TYPE,
      data: planLimitAlertSentEventDataSchema,
      handle: ({ organizationId, sentAt }) =>
        onLiveOrganization(() =>
          billingFacts.updateSentPlanLimitAlert({
            organizationId,
            sentAt: Temporal.Instant.fromEpochMilliseconds(sentAt),
          }),
        ),
    })
    .withPeerSubscriber("organizationBillingCurrencySelected", {
      eventType: CHECKOUT_CURRENCY_SELECTED_EVENT_TYPE,
      data: checkoutCurrencySelectedEventDataSchema,
      handle: ({ organizationId, currency }) =>
        onLiveOrganization(() => billingFacts.updateCurrency({ organizationId, currency })),
    })
    .withPeerSubscriber("organizationBillingPricingModelChanged", {
      eventType: PRICING_MODEL_CHANGED_EVENT_TYPE,
      data: pricingModelChangedEventDataSchema,
      handle: ({ organizationId, pricingModel }) =>
        onLiveOrganization(() => billingFacts.updatePricingModel({ organizationId, pricingModel })),
    })
    .withPeerSubscriber("organizationBillingSeatCheckoutPaid", {
      eventType: SEAT_CHECKOUT_PAID_EVENT_TYPE,
      data: seatCheckoutPaidEventDataSchema,
      handle: ({ organizationId, subscriptionId }) =>
        billingFacts.approvePaymentPendingInvites({ organizationId, subscriptionId }),
    })
    .withPeerSubscriber("organizationBillingSeatCheckoutPaidRoleChange", {
      eventType: SEAT_CHECKOUT_PAID_EVENT_TYPE,
      data: seatCheckoutPaidEventDataSchema,
      handle: (fact) => billingFacts.applySeatPaymentPaid(paidCheckout(fact)),
    })
    .withPeerSubscriber("organizationBillingSeatInvoicePaid", {
      eventType: SEAT_INVOICE_PAID_EVENT_TYPE,
      data: seatInvoicePaidEventDataSchema,
      handle: (fact) => billingFacts.applySeatPaymentPaid(paidInvoice(fact)),
    })
    .withPeerSubscriber("organizationBillingSeatInvoicePaidApproval", {
      eventType: SEAT_INVOICE_PAID_EVENT_TYPE,
      data: seatInvoicePaidEventDataSchema,
      handle: (fact) => billingFacts.approvePaidSeatRequest(paidInvoice(fact)),
    })
    .withPeerSubscriber("organizationBillingSeatCheckoutPaidApproval", {
      eventType: SEAT_CHECKOUT_PAID_EVENT_TYPE,
      data: seatCheckoutPaidEventDataSchema,
      handle: (fact) => billingFacts.approvePaidSeatRequest(paidCheckout(fact)),
    })
    .withPeerSubscriber("organizationBillingSeatCheckoutsAbandoned", {
      eventType: SEAT_CHECKOUTS_ABANDONED_EVENT_TYPE,
      data: seatCheckoutsAbandonedEventDataSchema,
      handle: ({ organizationId, subscriptionIds }) =>
        billingFacts.cancelPaymentPendingInvites({ organizationId, subscriptionIds }),
    })
    .withPeerSubscriber("organizationBillingSeatCheckoutsAbandonedRoleChange", {
      eventType: SEAT_CHECKOUTS_ABANDONED_EVENT_TYPE,
      data: seatCheckoutsAbandonedEventDataSchema,
      handle: ({ organizationId, subscriptionIds }) =>
        billingFacts.failSeatPaymentsAbandoned({ organizationId, subscriptionIds }),
    })
    .withPeerSubscriber("organizationAuthzMemberOffboarded", {
      eventType: AUTHZ_MEMBER_OFFBOARDED_EVENT_TYPE,
      data: authzMemberOffboardedEventDataSchema,
      handle: ({ organizationId, userId, offboardedByUserId, occurredAt, heldFullSeat }) =>
        onLiveOrganization(() =>
          memberFacts.recordMemberOffboarded({
            organizationId,
            userId,
            offboardedByUserId,
            occurredAt,
            heldFullSeat,
          }),
        ),
    })
    .withPeerSubscriber("organizationUserErased", {
      eventType: USER_ERASED_EVENT_TYPE,
      data: userErasedEventDataSchema,
      handle: async ({ userId, organizationIds, fullSeatOrganizationIds, occurredAt }) => {
        for (const organizationId of organizationIds ?? []) {
          // Facts from before the seat type was read carry no list and count as full seats.
          const heldFullSeat = fullSeatOrganizationIds?.includes(organizationId);
          await onLiveOrganization(() =>
            memberFacts.recordMemberErased({ organizationId, userId, occurredAt, heldFullSeat }),
          );
        }
      },
    })
    .build();
}

export const organizationLifecycleEventing = defineEventingModule({
  pipeline: ORGANIZATION_LIFECYCLE_PIPELINE_NAME,
  build: ({ app }: EventingSetup<OrganizationRepositories, OrganizationModule>) =>
    app.lifecyclePipeline(),
  connect: ({ app, commands }) => {
    app.connectLifecycle(commands);
    app.connectMemberListing(commands);
  },
});
