// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/**
 * A seat bought mid-period is billed on an invoice of its own, outside the subscription's
 * cycle, so an unpaid one never takes the period's metered usage with it. Its metadata names
 * the subscription whose seat line it raises once paid, and to how many seats.
 */

import {
  type SeatPurchasePurpose,
  seatPurchasePurposeSchema,
} from "@langwatch/enterprise-billing-contract";

export const SEAT_INVOICE_SUBSCRIPTION_KEY = "langwatch_seat_subscription";
export const SEAT_INVOICE_SEATS_KEY = "langwatch_seats";

/** How long an unpaid seat invoice stays payable before billing voids it, as Stripe held updates. */
export const SEAT_INVOICE_LIFETIME_SECONDS = 23 * 60 * 60;

/** Prefixes the buyer's purpose fields on a seat invoice or checkout, beside billing's own keys. */
export const SEAT_PURPOSE_KEY_PREFIX = "langwatch_for_";

/** `for`: the buyer's purpose, handed back on the paid fact. */
export type SeatInvoicePurpose = Readonly<{
  subscriptionId: string;
  seats: number;
  for?: SeatPurchasePurpose;
}>;

export function seatInvoiceMetadata(purpose: SeatInvoicePurpose): Record<string, string> {
  return {
    [SEAT_INVOICE_SUBSCRIPTION_KEY]: purpose.subscriptionId,
    [SEAT_INVOICE_SEATS_KEY]: String(purpose.seats),
    ...seatPurposeMetadata(purpose.for),
  };
}

/** The buyer's purpose as Stripe metadata, each field under the purpose prefix. */
export function seatPurposeMetadata(
  purpose: SeatPurchasePurpose | undefined,
): Record<string, string> {
  if (!purpose) return {};
  return Object.fromEntries(
    Object.entries(purpose).map(([key, value]) => [`${SEAT_PURPOSE_KEY_PREFIX}${key}`, value]),
  );
}

/** What a payment's metadata says of the buyer's purpose: the one it kept, or that it kept none. */
export type SeatPurposeRead =
  | Readonly<{ kept: true; purpose: SeatPurchasePurpose }>
  | Readonly<{ kept: false }>;

export function readSeatPurpose(
  metadata: Readonly<Record<string, string | undefined>> | null | undefined,
): SeatPurposeRead {
  const fields = Object.entries(metadata ?? {}).flatMap(([key, value]) =>
    key.startsWith(SEAT_PURPOSE_KEY_PREFIX) && value !== undefined
      ? [[key.slice(SEAT_PURPOSE_KEY_PREFIX.length), value] as const]
      : [],
  );
  if (fields.length === 0) return { kept: false };
  const parsed = seatPurchasePurposeSchema.safeParse(Object.fromEntries(fields));
  return parsed.success ? { kept: true, purpose: parsed.data } : { kept: false };
}

/** The purpose as a paid fact's optional field: present only when the payment kept one. */
export function purposeField(read: SeatPurposeRead): { purpose?: SeatPurchasePurpose } {
  return read.kept ? { purpose: read.purpose } : {};
}

/** What an invoice's metadata says: the seat purchase it bills, or that it bills none. */
export type SeatInvoiceRead =
  | Readonly<{ seatInvoice: true; purpose: SeatInvoicePurpose }>
  | Readonly<{ seatInvoice: false }>;

export function readSeatInvoice(
  metadata: Readonly<Record<string, string | undefined>> | null | undefined,
): SeatInvoiceRead {
  const subscriptionId = metadata?.[SEAT_INVOICE_SUBSCRIPTION_KEY];
  const seats = Number(metadata?.[SEAT_INVOICE_SEATS_KEY]);
  if (!subscriptionId || !Number.isInteger(seats) || seats <= 0) return { seatInvoice: false };
  return { seatInvoice: true, purpose: { subscriptionId, seats } };
}

/** Whether an open seat invoice created at `created` (epoch seconds) is past its lifetime. */
export function isStaleSeatInvoice({ created, now }: { created: number; now: number }): boolean {
  return now - created >= SEAT_INVOICE_LIFETIME_SECONDS;
}
