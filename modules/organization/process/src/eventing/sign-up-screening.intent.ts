import type { ProcessStore } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import { SIGN_UP_ATTEMPT_SWEEP_PROCESS_NAME } from "./sign-up-screening.process.ts";

const logger = createLogger("langwatch:organization:sign-up-attempt-sweep");

/** One bookkeeping outbox row per tick, pruned like every other recurring process's. */
const SWEEP_ROW_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export type SignUpAttemptSweepDeps = Readonly<{
  /** Deletes the attempts past their retention; answers how many went. */
  sweep: () => Promise<number>;
  retention: Pick<ProcessStore, "deleteDispatchedBefore">;
  now?: () => number;
}>;

export function runSignUpAttemptSweep(deps: SignUpAttemptSweepDeps): () => Promise<void> {
  return async (): Promise<void> => {
    const startedAt = deps.now?.() ?? nowInstant().epochMilliseconds;
    const deleted = await deps.sweep();
    if (deleted > 0) logger.info({ deleted }, "Sign-up attempt sweep deleted expired attempts");
    try {
      await deps.retention.deleteDispatchedBefore({
        processName: SIGN_UP_ATTEMPT_SWEEP_PROCESS_NAME,
        before: startedAt - SWEEP_ROW_RETENTION_MS,
      });
    } catch (error) {
      logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        "Sign-up attempt sweep outbox retention failed",
      );
    }
  };
}
