// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { createLogger } from "@langwatch/observability";

import { BILLING_FIXED_NOTICE_PROCESS_NAME } from "./billing-fixed-notice.process.ts";

const logger = createLogger("langwatch:billing:billing-fixed-notice");

/** One bookkeeping outbox row per tick, pruned like every other recurring process's. */
const NOTICE_ROW_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export interface BillingFixedNoticeDeps {
  /** Emails each waiting admin whose organization is no longer blocked. */
  notice: () => Promise<{ sent: number; waiting: number }>;
  /** Voids each open seat invoice past its lifetime, so a late payment buys no seat. */
  voidLapsedSeatInvoices: () => Promise<{ voided: number; failed: number }>;
  deleteDispatchedBefore: (params: { processName: string; before: number }) => Promise<number>;
  now?: () => number;
}

export function runBillingFixedNotice(deps: BillingFixedNoticeDeps): () => Promise<void> {
  return async (): Promise<void> => {
    const startedAt = (deps.now ?? Date.now)();
    // First: a retry after a failed void must not email an admin twice.
    const { voided, failed } = await deps.voidLapsedSeatInvoices();
    if (voided + failed > 0) logger.info({ voided, failed }, "Lapsed seat invoices voided");
    const { sent, waiting } = await deps.notice();
    if (sent > 0) logger.info({ sent, waiting }, "Billing-fixed emails sent");

    try {
      await deps.deleteDispatchedBefore({
        processName: BILLING_FIXED_NOTICE_PROCESS_NAME,
        before: startedAt - NOTICE_ROW_RETENTION_MS,
      });
    } catch (error) {
      logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        "Billing-fixed notice outbox retention failed",
      );
    }
  };
}
