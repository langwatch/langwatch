/** Switching automations on and off, with the calendar entry a report keeps on the scheduler. */
import {
  findReportFromTriggerRow,
  ReportScheduleMissingError,
  type AutomationApiToggleTriggerInput,
  type Trigger,
} from "@langwatch/automation-contract";

import type { CheckedTriggerQuery } from "../repositories/trigger.repository.ts";
import type { AutomationRulesService } from "./automation-rules.service.ts";
import type { AutomationService } from "./automation.service.ts";

interface AutomationActivationCollaborators {
  automation: Pick<
    AutomationService,
    "update" | "syncReportSchedule" | "removeReportSchedule" | "getAllForProject"
  >;
  rules: Pick<AutomationRulesService, "getById">;
}

export class AutomationActivationService {
  static create(collaborators: AutomationActivationCollaborators): AutomationActivationService {
    return new AutomationActivationService(collaborators);
  }

  private constructor(private readonly collaborators: AutomationActivationCollaborators) {}

  /**
   * Pausing and resuming. A report's schedule does not live on `Trigger.active`
   * - it lives on the scheduler - so flipping the flag alone left the calendar
   * entry claiming its slot every cadence for a report that delivers nothing.
   */
  async setActive(
    input: AutomationApiToggleTriggerInput,
    checked?: CheckedTriggerQuery,
  ): Promise<Trigger> {
    const existing = await this.collaborators.rules.getById({
      triggerId: input.triggerId,
      projectId: input.projectId,
    });

    const isReport = existing.triggerKind === "REPORT";
    const report = isReport ? findReportFromTriggerRow(existing.actionParams) : null;

    if (isReport && input.active && !report) throw new ReportScheduleMissingError();

    const trigger = await this.collaborators.automation.update(
      {
        id: input.triggerId,
        projectId: input.projectId,
        active: input.active,
        // Resuming clears the platform's pause record. Leaving it behind would
        // make a running automation keep claiming it was paused for runaway
        // volume, and the next genuine pause would be indistinguishable from it.
        ...(input.active ? { pausedReason: null, pausedAt: null } : {}),
      },
      checked,
    );

    if (isReport) {
      if (input.active && report) {
        await this.collaborators.automation.syncReportSchedule({
          projectId: input.projectId,
          triggerId: input.triggerId,
          cron: report.schedule.cron,
          timezone: report.schedule.timezone,
        });
      } else {
        await this.collaborators.automation.removeReportSchedule({
          projectId: input.projectId,
          triggerId: input.triggerId,
        });
      }
    }

    return trigger;
  }

  /** Suspension (ADR-209): each active trigger of the projects, paused as `setActive` pauses. */
  async deactivateProjects({
    projectIds,
  }: {
    projectIds: readonly string[];
  }): Promise<{ deactivated: number }> {
    let deactivated = 0;
    for (const projectId of projectIds) {
      const triggers = await this.collaborators.automation.getAllForProject({ projectId });
      for (const trigger of triggers) {
        if (trigger.active) {
          await this.setActive({ projectId, triggerId: trigger.id, active: false });
          deactivated += 1;
        } else if (trigger.triggerKind === "REPORT") {
          // Finishes a pause whose calendar entry was not retired; a no-op otherwise.
          await this.collaborators.automation.removeReportSchedule({
            projectId,
            triggerId: trigger.id,
          });
        }
      }
    }
    return { deactivated };
  }
}
