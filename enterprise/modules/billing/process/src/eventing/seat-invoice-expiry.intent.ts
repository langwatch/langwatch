// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { createLogger } from "@langwatch/observability";

import type { SeatInvoiceExpiryOutcome } from "../services/seat-invoice-expiry.service.ts";
import { SEAT_INVOICE_EXPIRY_PROCESS_NAME } from "./seat-invoice-expiry.process.ts";

const logger = createLogger("langwatch:billing:seat-invoice-expiry");

/** One bookkeeping outbox row per tick, pruned like every other recurring process's. */
const EXPIRY_ROW_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export interface SeatInvoiceExpiryDeps {
  /** Voids every lapsed seat invoice; each refusal is counted and retried next pass. */
  expire: () => Promise<SeatInvoiceExpiryOutcome>;
  deleteDispatchedBefore: (params: { processName: string; before: number }) => Promise<number>;
  now?: () => number;
}

export function runSeatInvoiceExpiry(deps: SeatInvoiceExpiryDeps): () => Promise<void> {
  return async (): Promise<void> => {
    const startedAt = (deps.now ?? Date.now)();
    const { voided, failed } = await deps.expire();
    if (voided > 0 || failed > 0) {
      logger.info({ voided, failed }, "Seat invoice expiry pass finished");
    }

    try {
      await deps.deleteDispatchedBefore({
        processName: SEAT_INVOICE_EXPIRY_PROCESS_NAME,
        before: startedAt - EXPIRY_ROW_RETENTION_MS,
      });
    } catch (error) {
      logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        "Seat invoice expiry outbox retention failed",
      );
    }
  };
}
