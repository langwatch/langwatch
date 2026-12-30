import type { MonitorApi } from "@langwatch/monitor-contract";
import type { Instant } from "@langwatch/time";

import { isBatchAlertParams } from "../rules/batch-alert.rules.ts";
import {
  deriveFollowUpMonitorState,
  type FollowUpMonitorState,
} from "../rules/trigger-follow-up.rules.ts";

type FollowingTrigger = Readonly<{
  id: string;
  monitorId?: string | null;
  actionParams?: Record<string, unknown>;
}>;

/**
 * Reads where the online evaluations a project's triggers follow up on stand, with one monitor
 * read per call, so a trigger whose evaluation is gone or paused is skipped before the monitor
 * deleted fact is handled (spec: trigger-follow-up-lifecycle.feature).
 */
export class TriggerMonitorGateService {
  static create(deps: {
    monitors: Pick<MonitorApi, "getAllByIds">;
    now: () => Instant;
  }): TriggerMonitorGateService {
    return new TriggerMonitorGateService(deps);
  }

  private constructor(
    private readonly deps: Readonly<{
      monitors: Pick<MonitorApi, "getAllByIds">;
      now: () => Instant;
    }>,
  ) {}

  /** Each trigger's evaluation state, by trigger id; "none" for one that follows up on none. */
  async classify({
    projectId,
    triggers,
  }: {
    projectId: string;
    triggers: readonly FollowingTrigger[];
  }): Promise<Map<string, FollowUpMonitorState>> {
    const monitorIds = [
      ...new Set(triggers.flatMap(({ monitorId }) => (monitorId ? [monitorId] : []))),
    ];
    const monitors =
      monitorIds.length === 0
        ? []
        : await this.deps.monitors.getAllByIds({ monitorIds, projectId });
    const byId = new Map(monitors.map((monitor) => [monitor.id, monitor]));
    const now = this.deps.now();
    return new Map(
      triggers.map((trigger) => [
        trigger.id,
        trigger.monitorId
          ? deriveFollowUpMonitorState({
              monitor: byId.get(trigger.monitorId),
              now,
              capPauses: !isBatchAlertParams(trigger.actionParams),
            })
          : "none",
      ]),
    );
  }

  /** The triggers whose evaluation, if they follow up on one, still exists. */
  async findWithLiveSubject<T extends FollowingTrigger>({
    projectId,
    triggers,
  }: {
    projectId: string;
    triggers: readonly T[];
  }): Promise<T[]> {
    if (!triggers.some(({ monitorId }) => monitorId)) return [...triggers];
    const states = await this.classify({ projectId, triggers });
    return triggers.filter((trigger) => states.get(trigger.id) !== "missing");
  }
}
