// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * The email verified sync's schedule: every 15 minutes a wake asks for one run, keyed by the
 * wake, so a redelivered wake asks once. The run reads the switch, so while off it sends nothing.
 * Spec: enterprise/modules/nurturing/specs/email-verified-sync.feature
 */
import type { IntentSpec, WakeHandler } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import { z } from "zod";

const nurturingLogger = createLogger("langwatch:nurturing");

export const EMAIL_VERIFIED_SYNC_PROCESS_NAME = "nurturingEmailVerifiedSync";

export const EMAIL_VERIFIED_SYNC_INTERVAL_MS = 15 * 60 * 1000;

/** Outbox rows are bookkeeping, one per run, pruned like every recurring process's. */
const SYNC_ROW_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export const emailVerifiedSyncSchema = z.object({ scheduledFor: z.number().int() });

export const emailVerifiedSyncStateSchema = z.object({ lastWakeAt: z.number().nullable() });
type EmailVerifiedSyncState = z.infer<typeof emailVerifiedSyncStateSchema>;

type EmailVerifiedSyncIntents = { sync: IntentSpec<typeof emailVerifiedSyncSchema> };

export const emailVerifiedSyncWake: WakeHandler<
  EmailVerifiedSyncState,
  EmailVerifiedSyncIntents
> = (_state, ctx) => ({
  state: { lastWakeAt: ctx.at },
  intents: [ctx.intent("sync", `sync:${ctx.at}`, { scheduledFor: ctx.at })],
});

export interface EmailVerifiedSyncRunDeps {
  readonly syncEmailVerified: (input: Readonly<{ now: number }>) => Promise<void>;
  readonly deleteDispatchedBefore: (params: {
    processName: string;
    before: number;
  }) => Promise<number>;
  readonly now: () => number;
}

/**
 * A run stopped for later or with the alarm resolves, so the outbox does not retry it and the
 * next 15-minute run resumes from the saved place. An unexpected failure throws and the outbox
 * retries it; the prune may wait for the next run.
 */
export function runEmailVerifiedSync(
  deps: EmailVerifiedSyncRunDeps,
): (sync: z.output<typeof emailVerifiedSyncSchema>) => Promise<void> {
  return async () => {
    const startedAt = deps.now();
    await deps.syncEmailVerified({ now: startedAt });
    await deps
      .deleteDispatchedBefore({
        processName: EMAIL_VERIFIED_SYNC_PROCESS_NAME,
        before: startedAt - SYNC_ROW_RETENTION_MS,
      })
      .catch((error: unknown) => {
        nurturingLogger.warn(
          { error },
          "the email verified sync's outbox rows could not be pruned",
        );
        return 0;
      });
  };
}
