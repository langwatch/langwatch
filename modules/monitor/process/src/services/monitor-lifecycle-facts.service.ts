import type { EventingCommandSender } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type {
  RecordMonitorDeletedCommandData,
  RecordMonitorReplicatedCommandData,
} from "../eventing/monitor-lifecycle.commands.ts";

const logger = createLogger("langwatch:monitor:lifecycle-facts");

/** monitor_lifecycle's senders, bound once the pipeline registers in this process. */
export type MonitorLifecycleSenders = Readonly<{
  recordMonitorDeleted: Pick<EventingCommandSender<RecordMonitorDeletedCommandData>, "send">;
  recordMonitorReplicated: Pick<EventingCommandSender<RecordMonitorReplicatedCommandData>, "send">;
}>;

/** Records monitor's lifecycle facts on its own pipeline; automation reacts to each. */
export class MonitorLifecycleFactsService {
  #senders: MonitorLifecycleSenders | undefined;

  static create(): MonitorLifecycleFactsService {
    return new MonitorLifecycleFactsService();
  }

  private constructor() {}

  connect(senders: MonitorLifecycleSenders): void {
    this.#senders = senders;
  }

  /**
   * Records that a monitor was deleted, once its row is gone. Never throws: the delete already
   * happened. A lost fact is logged at error level with its ids; until it is resent, peers
   * skip whatever follows up on a monitor they cannot find.
   */
  async recordMonitorDeleted(input: { projectId: string; monitorId: string }): Promise<void> {
    const ids = {
      tenantId: input.projectId,
      projectId: input.projectId,
      monitorId: input.monitorId,
    };
    const senders = this.#senders;
    if (!senders) {
      logger.error(
        ids,
        "monitor deleted fact was not recorded: monitor_lifecycle is not registered in this process",
      );
      return;
    }
    try {
      await senders.recordMonitorDeleted.send({
        ...ids,
        occurredAt: nowInstant().epochMilliseconds,
      });
    } catch (error) {
      logger.error({ error, ...ids }, "monitor deleted fact was not recorded");
    }
  }

  /**
   * Records that a monitor was made as a copy, once the copy's row exists. Never throws: the
   * copy already happened. A lost fact is logged at error level with its ids; the copy then
   * has no follow-up actions until the fact is resent.
   */
  async recordMonitorReplicated(input: {
    projectId: string;
    monitorId: string;
    sourceProjectId: string;
    sourceMonitorId: string;
    actorId: string | null;
  }): Promise<void> {
    const ids = { tenantId: input.projectId, ...input };
    const senders = this.#senders;
    if (!senders) {
      logger.error(
        ids,
        "monitor replicated fact was not recorded: monitor_lifecycle is not registered in this process",
      );
      return;
    }
    try {
      await senders.recordMonitorReplicated.send({
        ...ids,
        occurredAt: nowInstant().epochMilliseconds,
      });
    } catch (error) {
      logger.error({ error, ...ids }, "monitor replicated fact was not recorded");
    }
  }
}
