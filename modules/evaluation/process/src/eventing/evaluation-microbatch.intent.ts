import { createLogger } from "@langwatch/observability";

import { MICROBATCH_PROJECTS_PER_TICK } from "../rules/evaluation-microbatch.rules.ts";
import {
  EVALUATION_MICROBATCH_PROCESS_NAME,
  type RunOnlineEvaluationMicrobatchCommandData,
} from "./evaluation-microbatch.process.ts";

const logger = createLogger("langwatch:evaluation:microbatch-clock");

/** Dispatched outbox rows are bookkeeping once sent: a day of them is kept. */
const DISPATCHED_ROW_RETENTION_MS = 24 * 60 * 60 * 1000;

export type MicrobatchTickDeps = Readonly<{
  listQueuedProjects: (input: { limit: number }) => Promise<string[]>;
  /** Sends one project's run; the project and tick key it, so a resend runs once. */
  sendRun: (data: RunOnlineEvaluationMicrobatchCommandData) => Promise<void>;
}>;

/** One run per project with queued traces; a send that fails throws, so the outbox retries. */
export function runMicrobatchTick(
  deps: MicrobatchTickDeps,
): (payload: { scheduledFor: number }) => Promise<void> {
  return async ({ scheduledFor }): Promise<void> => {
    const projects = await deps.listQueuedProjects({ limit: MICROBATCH_PROJECTS_PER_TICK });
    const sent = await Promise.allSettled(
      projects.map((tenantId) => deps.sendRun({ tenantId, occurredAt: scheduledFor })),
    );
    const failed = sent.filter((outcome) => outcome.status === "rejected").length;
    if (failed > 0) {
      throw new Error(`The micro-batch tick could not send ${failed} of ${projects.length} runs`);
    }
    if (projects.length > 0) logger.debug({ projects: projects.length }, "Micro-batch tick sent");
  };
}

export function runMicrobatchPrune({
  deleteDispatchedBefore,
}: {
  deleteDispatchedBefore: (params: { processName: string; before: number }) => Promise<number>;
}): (payload: { scheduledFor: number }) => Promise<void> {
  return async ({ scheduledFor }): Promise<void> => {
    try {
      await deleteDispatchedBefore({
        processName: EVALUATION_MICROBATCH_PROCESS_NAME,
        before: scheduledFor - DISPATCHED_ROW_RETENTION_MS,
      });
    } catch (error) {
      logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        "The micro-batch clock's outbox retention failed",
      );
    }
  };
}
