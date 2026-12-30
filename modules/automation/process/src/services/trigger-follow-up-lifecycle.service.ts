import type { TriggerRepository } from "../repositories/trigger.repository.ts";
import type { AutomationFollowUpActionsService } from "./automation-follow-up-actions.service.ts";
import type { AutomationService } from "./automation.service.ts";

type TriggerFollowUpLifecycleDeps = Readonly<{
  triggers: Pick<TriggerRepository, "findByMonitorId">;
  automation: Pick<AutomationService, "softDeleteById">;
  copies: Pick<AutomationFollowUpActionsService, "copyFollowUpActions">;
}>;

/**
 * The follow-up actions of one online evaluation: counted for its delete prompt, deleted with
 * it and copied onto its replica once monitor records the fact (trigger-follow-up-lifecycle).
 */
export class TriggerFollowUpLifecycleService {
  static create(deps: TriggerFollowUpLifecycleDeps): TriggerFollowUpLifecycleService {
    return new TriggerFollowUpLifecycleService(deps);
  }

  private constructor(private readonly deps: TriggerFollowUpLifecycleDeps) {}

  async count(input: { projectId: string; monitorId: string }): Promise<number> {
    return (await this.deps.triggers.findByMonitorId(input)).length;
  }

  /**
   * Soft-deletes each trigger still following up on the evaluation, releasing Slack claims as a
   * delete by hand does. A redelivery finds none left, so it writes nothing.
   */
  async deleteForMonitor(input: { projectId: string; monitorId: string }): Promise<void> {
    const triggers = await this.deps.triggers.findByMonitorId(input);
    for (const trigger of triggers) {
      await this.deps.automation.softDeleteById({
        projectId: input.projectId,
        triggerId: trigger.id,
      });
    }
  }

  /**
   * Copies the source evaluation's follow-up actions onto its replica. A replica made with no
   * actor is written as the target project's service actor. The copy skips what the target
   * already holds, so a redelivered fact writes nothing new.
   */
  async copyForReplica(input: {
    projectId: string;
    monitorId: string;
    sourceProjectId: string;
    sourceMonitorId: string;
    actorId: string | null;
  }): Promise<{ copied: number; skipped: number }> {
    return this.deps.copies.copyFollowUpActions({
      ...input,
      actorId: input.actorId ?? `svc_${input.projectId}`,
    });
  }
}
