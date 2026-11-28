// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * The seat invoice expiry every 15 minutes (specs/licensing/role-change-seat.feature): a seat
 * invoice left unpaid past its lifetime is voided, whether or not anyone still waits on it.
 */
import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";

import type { BillingModule } from "../app/billing.app.ts";
import type { BillingRepositories } from "../repositories/billing.repositories.ts";
import { runSeatInvoiceExpiry, type SeatInvoiceExpiryDeps } from "./seat-invoice-expiry.intent.ts";
import {
  SEAT_INVOICE_EXPIRY_INITIAL_STATE,
  SEAT_INVOICE_EXPIRY_INTERVAL_MS,
  SEAT_INVOICE_EXPIRY_PIPELINE_NAME,
  SEAT_INVOICE_EXPIRY_PROCESS_NAME,
  seatInvoiceExpirySchema,
  seatInvoiceExpiryStateSchema,
  seatInvoiceExpiryWake,
} from "./seat-invoice-expiry.process.ts";

export const seatInvoiceExpiryEventing = defineEventingModule({
  pipeline: SEAT_INVOICE_EXPIRY_PIPELINE_NAME,
  build: ({ app, processStore }: EventingSetup<BillingRepositories, BillingModule>) =>
    buildSeatInvoiceExpiryPipeline({
      expire: () => app.voidLapsedSeatInvoices(),
      deleteDispatchedBefore: (params) => processStore.deleteDispatchedBefore(params),
    }),
});

/** A scheduled sweep, no events: an invoice lapses by the clock, not by a fact. */
export function buildSeatInvoiceExpiryPipeline(
  deps: SeatInvoiceExpiryDeps,
): StaticPipelineDefinition<never> {
  return definePipeline({
    name: SEAT_INVOICE_EXPIRY_PIPELINE_NAME,
    // `global`: the sweep spans every customer at the provider by design and appends nothing.
    aggregate: defineAggregate({ type: "global" }),
  })
    .withEvents([])
    .withProcessManager(SEAT_INVOICE_EXPIRY_PROCESS_NAME, (pm) =>
      pm
        .state(seatInvoiceExpiryStateSchema, SEAT_INVOICE_EXPIRY_INITIAL_STATE)
        .schedule({ everyMs: SEAT_INVOICE_EXPIRY_INTERVAL_MS })
        .onWake(seatInvoiceExpiryWake)
        .intent("expire", seatInvoiceExpirySchema, runSeatInvoiceExpiry(deps))
        // One pass at a time: a pass voids invoices at the payment provider.
        .outbox({ maxAttempts: 3, concurrency: 1, batchSize: 1, leaseDurationMs: 5 * 60 * 1000 }),
    )
    .build();
}
