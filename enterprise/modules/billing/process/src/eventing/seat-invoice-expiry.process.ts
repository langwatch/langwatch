// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { IntentSpec, WakeHandler } from "@langwatch/eventing";
import { z } from "zod";

export const SEAT_INVOICE_EXPIRY_PIPELINE_NAME = "billing_seat_invoice_expiry";
export const SEAT_INVOICE_EXPIRY_PROCESS_NAME = "seatInvoiceExpiry";

/** Every 15 minutes: a lapsed seat invoice stays payable at most that long past its lifetime. */
export const SEAT_INVOICE_EXPIRY_INTERVAL_MS = 15 * 60 * 1000;

export const seatInvoiceExpirySchema = z.object({ scheduledFor: z.number().int() });

export const seatInvoiceExpiryStateSchema = z.object({ lastPassAt: z.number().nullable() });
type SeatInvoiceExpiryState = z.infer<typeof seatInvoiceExpiryStateSchema>;

export const SEAT_INVOICE_EXPIRY_INITIAL_STATE: SeatInvoiceExpiryState = { lastPassAt: null };

type SeatInvoiceExpiryIntents = { expire: IntentSpec<typeof seatInvoiceExpirySchema> };

/** Pure and synchronous: the voiding itself is an intent, run behind the outbox lease. */
export const seatInvoiceExpiryWake: WakeHandler<
  SeatInvoiceExpiryState,
  SeatInvoiceExpiryIntents
> = (_state, ctx) => ({
  state: { lastPassAt: ctx.at },
  intents: [ctx.intent("expire", `expire:${ctx.at}`, { scheduledFor: ctx.at })],
});
