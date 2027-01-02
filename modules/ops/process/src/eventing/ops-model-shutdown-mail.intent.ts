import { createLogger } from "@langwatch/observability";

const logger = createLogger("langwatch:ops:model-shutdown-mail");

export const MODEL_SHUTDOWN_MAIL_PROCESS_NAME = "modelShutdownMail";

/** One outbox row per daily run, pruned like every recurring process's. */
const RUN_ROW_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export interface ModelShutdownMailRunDeps {
  /** Emails the organizations a shutdown is due for today; it records each email first. */
  readonly sendMails: () => Promise<void>;
  readonly deleteDispatchedBefore: (params: {
    processName: string;
    before: number;
  }) => Promise<number>;
  readonly now: () => number;
}

/** A failed run is logged and waits for the next day: an email is due on several days. */
export function runModelShutdownMail(deps: ModelShutdownMailRunDeps): () => Promise<void> {
  return async (): Promise<void> => {
    const startedAt = deps.now();
    try {
      await deps.sendMails();
    } catch (error) {
      logger.warn({ error }, "model shutdown mail run failed (will retry on the next day)");
    }

    try {
      await deps.deleteDispatchedBefore({
        processName: MODEL_SHUTDOWN_MAIL_PROCESS_NAME,
        before: startedAt - RUN_ROW_RETENTION_MS,
      });
    } catch (error) {
      logger.warn({ error }, "model shutdown mail outbox retention failed");
    }
  };
}
