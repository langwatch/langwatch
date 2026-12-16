import type { SeatPayment } from "@langwatch/enterprise-billing-contract";
import {
  classifyMemberType,
  getRoleChangeType,
  isFullMember,
} from "@langwatch/entitlement-contract";
import type { OrganizationUserRole } from "@langwatch/organization-contract";

const ROLE_LABELS: Record<OrganizationUserRole, string> = {
  ADMIN: "Admin",
  MEMBER: "Member",
  EXTERNAL: "Lite Member",
  DEVELOPER: "Developer",
};

/** The role as the members page names it. */
export function roleLabel(role: OrganizationUserRole): string {
  return ROLE_LABELS[role];
}

/** A payment as a fact names it: the invoice or the checkout row, without its seat count. */
export type SeatPaymentRef =
  | Pick<Extract<SeatPayment, { kind: "invoice" }>, "kind" | "invoiceId">
  | Extract<SeatPayment, { kind: "checkout" }>;

/** The one key a payment is found by, whatever kind it is. */
export function paymentKey(payment: SeatPaymentRef): string {
  return payment.kind === "invoice"
    ? `invoice:${payment.invoiceId}`
    : `checkout:${payment.subscriptionId}`;
}

/** The member's drawer a seat checkout returns to; it resumes the change waiting there. */
export function seatRoleChangeReturnPath(userId: string): string {
  const user = encodeURIComponent(userId);
  return `/settings/directory?tab=people&drawer.open=person&drawer.userId=${user}`;
}

/**
 * What an active member's role change does to a full seat: onto one takes it, off one leaves its
 * hold. A Billing-only member held no seat, so moving off its role leaves none.
 */
export function roleChangeSeatMove({
  oldRole,
  oldPermissions,
  oldBillingOnly,
  role,
}: {
  oldRole: OrganizationUserRole;
  oldPermissions: string[] | undefined;
  oldBillingOnly: boolean;
  role: OrganizationUserRole;
}): "take" | "release" | "unchanged" {
  const change = getRoleChangeType({
    oldRole,
    oldPermissions,
    oldBillingOnly,
    newRole: role,
    newPermissions: undefined,
  });
  if (change === "lite-to-full") return "take";
  const wasBillingOnly =
    classifyMemberType(oldRole, oldPermissions, { billingOnly: oldBillingOnly }) === "BillingOnly";
  const leavesFullSeat =
    (change === "full-to-lite" && !wasBillingOnly) ||
    (change === "to-developer" && isFullMember(oldRole, oldPermissions));
  return leavesFullSeat ? "release" : "unchanged";
}
