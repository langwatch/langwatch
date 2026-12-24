import { createLogger } from "@langwatch/observability";

import { TRIGGER_MICROBATCH_PROJECTS_PER_TICK } from "../rules/automation-microbatch.rules.ts";
import {
  AUTOMATION_MICROBATCH_PROCESS_NAME,
  type RunTriggerMicrobatchCommandData,
} from "./automation-microbatch.process.ts";

const logger = createLogger("langwatch:automation:microbatch-clock");

/** Dispatched outbox rows are bookkeeping once sent: a day of them is kept. */
const DISPATCHED_ROW_RETENTION_MS = 24 * 60 * 60 * 1000;

export type TriggerMicrobatchTickDeps = Readonly<{
  listQueuedProjects: (input: { limit: number }) => Promise<string[]>;
  /** Sends one project's run; the project and tick key it, so a resend runs once. */
  sendRun: (data: RunTriggerMicrobatchCommandData) => Promise<void>;
}>;

/** One run per project with queued ids; a send that fails throws, so the outbox retries. */
export function runTriggerMicrobatchTick(
  deps: TriggerMicrobatchTickDeps,
): (payload: { scheduledFor: number }) => Promise<void> {
  return async ({ scheduledFor }): Promise<void> => {
    const projects = await deps.listQueuedProjects({ limit: TRIGGER_MICROBATCH_PROJECTS_PER_TICK });
    const sent = await Promise.allSettled(
      projects.map((tenantId) => deps.sendRun({ tenantId, occurredAt: scheduledFor })),
    );
    const failed = sent.filter((outcome) => outcome.status === "rejected").length;
    if (failed > 0) {
      throw new Error(
        `The trigger micro-batch tick could not send ${failed} of ${projects.length} runs`,
      );
    }
    if (projects.length > 0) {
      logger.debug({ projects: projects.length }, "Trigger micro-batch tick sent");
    }
  };
}

export function runTriggerMicrobatchPrune({
  deleteDispatchedBefore,
}: {
  deleteDispatchedBefore: (params: { processName: string; before: number }) => Promise<number>;
}): (payload: { scheduledFor: number }) => Promise<void> {
  return async ({ scheduledFor }): Promise<void> => {
    try {
      await deleteDispatchedBefore({
        processName: AUTOMATION_MICROBATCH_PROCESS_NAME,
        before: scheduledFor - DISPATCHED_ROW_RETENTION_MS,
      });
    } catch (error) {
      logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        "The trigger micro-batch clock's outbox retention failed",
      );
    }
  };
}
