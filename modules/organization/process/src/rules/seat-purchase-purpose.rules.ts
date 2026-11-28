import type { SeatPayment, SeatPurchasePurpose } from "@langwatch/enterprise-billing-contract";
import { OrganizationUserRole } from "@langwatch/organization-contract";
import { z } from "zod";

import type { SeatPaymentRef } from "./seat-role-change.rules.ts";

/**
 * What a seat purchase keeps on its Stripe payment, so billing's paid fact alone completes the
 * change it was bought for after every record organization kept has expired
 * (modules/organization/specs/seat-requests.feature, specs/licensing/role-change-seat.feature).
 */

/** The administrator a paid change is made in the name of. */
export type SeatPurposeActor = Readonly<{ id: string; name: string | null; email: string | null }>;

/** An approval with a seat: the opening it approves and the administrator who approved it. */
export type SeatApprovalPurpose = Readonly<{
  seatRequestId: string;
  openedAt: number;
  approvedBy: SeatPurposeActor;
}>;

/** A role change waiting on a seat: the change, the member, the role and the version it read. */
export type SeatRoleChangePurpose = Readonly<{
  changeId: string;
  userId: string;
  role: OrganizationUserRole;
  roleVersion?: number;
  requestedBy: SeatPurposeActor;
}>;

/** What a paid fact's purpose names: the change of this kind, or nothing of it. */
export type PurposeRead<T> = Readonly<{ named: true; value: T }> | Readonly<{ named: false }>;

const NOTHING = { named: false } as const;

/** Stripe keeps 500 characters a value; a longer name or address is cut, never refused. */
const MAX_VALUE = 500;

const epochSchema = z.coerce.number().int().nonnegative();
const roleSchema = z.enum(
  Object.values(OrganizationUserRole) as [OrganizationUserRole, ...OrganizationUserRole[]],
);
const actorSchema = z.object({
  by: z.string().min(1),
  by_name: z.string().optional(),
  by_email: z.string().optional(),
});
const approvalSchema = z.object({
  ...actorSchema.shape,
  for: z.literal("seat_request"),
  request: z.string().min(1),
  opened: epochSchema,
});
const roleChangeSchema = z.object({
  ...actorSchema.shape,
  for: z.literal("role_change"),
  change: z.string().min(1),
  member: z.string().min(1),
  role: roleSchema,
  version: epochSchema.optional(),
});

function actorFields(actor: SeatPurposeActor): Record<string, string> {
  return {
    by: actor.id,
    ...(actor.name ? { by_name: actor.name.slice(0, MAX_VALUE) } : {}),
    ...(actor.email ? { by_email: actor.email.slice(0, MAX_VALUE) } : {}),
  };
}

function actorOf(fields: z.infer<typeof actorSchema>): SeatPurposeActor {
  return { id: fields.by, name: fields.by_name ?? null, email: fields.by_email ?? null };
}

export function seatApprovalPurpose(purpose: SeatApprovalPurpose): SeatPurchasePurpose {
  return {
    for: "seat_request",
    request: purpose.seatRequestId,
    opened: String(purpose.openedAt),
    ...actorFields(purpose.approvedBy),
  };
}

export function readSeatApprovalPurpose(
  purpose: SeatPurchasePurpose | undefined,
): PurposeRead<SeatApprovalPurpose> {
  const parsed = approvalSchema.safeParse(purpose ?? {});
  if (!parsed.success) return NOTHING;
  const { request, opened } = parsed.data;
  return {
    named: true,
    value: { seatRequestId: request, openedAt: opened, approvedBy: actorOf(parsed.data) },
  };
}

export function seatRoleChangePurpose(purpose: SeatRoleChangePurpose): SeatPurchasePurpose {
  return {
    for: "role_change",
    change: purpose.changeId,
    member: purpose.userId,
    role: purpose.role,
    ...(purpose.roleVersion === undefined ? {} : { version: String(purpose.roleVersion) }),
    ...actorFields(purpose.requestedBy),
  };
}

export function readSeatRoleChangePurpose(
  purpose: SeatPurchasePurpose | undefined,
): PurposeRead<SeatRoleChangePurpose> {
  const parsed = roleChangeSchema.safeParse(purpose ?? {});
  if (!parsed.success) return NOTHING;
  const { change, member, role, version } = parsed.data;
  return {
    named: true,
    value: {
      changeId: change,
      userId: member,
      role,
      ...(version === undefined ? {} : { roleVersion: version }),
      requestedBy: actorOf(parsed.data),
    },
  };
}

/** The paid payment a fact names in full: a checkout as it is, an invoice with its seats. */
export function paidSeatPayment({
  payment,
  seats,
}: {
  payment: SeatPaymentRef;
  seats: number | undefined;
}): PurposeRead<SeatPayment> {
  if (payment.kind === "checkout") return { named: true, value: payment };
  if (seats === undefined) return NOTHING;
  return { named: true, value: { kind: "invoice", invoiceId: payment.invoiceId, seats } };
}
