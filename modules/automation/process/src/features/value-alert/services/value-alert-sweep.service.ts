import {
  isBatchAlertRule,
  parseValueAlertRule,
  type GraphTriggerSweepCandidate,
} from "@langwatch/automation-contract";
import { Temporal, type Instant } from "@langwatch/time";

import type { TriggerRepository } from "../../../repositories/trigger.repository.ts";
import type { ValueAlertIncidentRepository } from "../../../repositories/value-alert-incident.repository.ts";
import { isValueAlertDue, isValueQueryTrigger } from "../../../rules/value-alert.rules.ts";
import type { AutomationLogger } from "../../../services/automation.service.ts";
import type { TriggerLatestEvaluationService } from "../../../services/trigger-latest-evaluation.service.ts";
import type { TriggerQueryFlag } from "../../../services/trigger-query-flag.service.ts";

export type ValueAlertSweepDeps = Readonly<{
  incidents: Pick<ValueAlertIncidentRepository, "findProjectsWithValueAlerts">;
  triggers: Pick<TriggerRepository, "findActiveForProject">;
  latestEvaluations: Pick<TriggerLatestEvaluationService, "findByTriggerId">;
  flag: TriggerQueryFlag;
  logger: AutomationLogger;
}>;

/**
 * Which alerts on a query's value the graph alert sweep checks now: those of projects with the
 * editor flag on, each due every twelfth of its window and at most once a minute.
 */
export class ValueAlertSweepService {
  static create(deps: ValueAlertSweepDeps): ValueAlertSweepService {
    return new ValueAlertSweepService(deps);
  }

  private constructor(private readonly deps: ValueAlertSweepDeps) {}

  async decide({ now }: { now: Instant }): Promise<GraphTriggerSweepCandidate[]> {
    const projectIds = await this.deps.incidents.findProjectsWithValueAlerts();
    const candidates: GraphTriggerSweepCandidate[] = [];
    for (const projectId of projectIds) {
      try {
        candidates.push(...(await this.dueInProject({ projectId, now })));
      } catch (error) {
        this.deps.logger.error(
          { projectId, error: error instanceof Error ? error.message : String(error) },
          "value alert sweep: project failed, continuing with the other projects",
        );
      }
    }
    return candidates;
  }

  private async dueInProject({
    projectId,
    now,
  }: {
    projectId: string;
    now: Instant;
  }): Promise<GraphTriggerSweepCandidate[]> {
    if (!(await this.deps.flag.isOn(projectId))) return [];
    const triggers = await this.deps.triggers.findActiveForProject(projectId);
    const due: GraphTriggerSweepCandidate[] = [];
    for (const trigger of triggers) {
      if (!isValueQueryTrigger(trigger)) continue;
      const rule = parseValueAlertRule(trigger.actionParams);
      if (!rule || isBatchAlertRule(rule)) continue;
      const [latest] = await this.deps.latestEvaluations.findByTriggerId({
        projectId,
        triggerId: trigger.id,
      });
      const lastCheckedAt = latest
        ? Temporal.Instant.fromEpochMilliseconds(latest.evaluatedAt.getTime())
        : null;
      if (isValueAlertDue({ lastCheckedAt, now, timePeriod: rule.timePeriod })) {
        due.push({ triggerId: trigger.id, projectId, reason: "scheduled-check" });
      }
    }
    return due;
  }
}
