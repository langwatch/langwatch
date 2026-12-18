/** A Slack trigger's connection claim, moved across each trigger write. */
import type { Trigger } from "@langwatch/automation-contract";

import type { AutomationSlackConnectionService } from "../features/slack/services/automation-slack-connection.service.ts";
import type { TriggerRepository } from "../repositories/trigger.repository.ts";

type SlackConnections = Pick<AutomationSlackConnectionService, "updateConnectionClaim">;
type StoredTriggers = Pick<TriggerRepository, "findById">;

export class AutomationSlackClaimService {
  static create(deps: {
    slackConnections: SlackConnections;
    triggers: StoredTriggers;
  }): AutomationSlackClaimService {
    return new AutomationSlackClaimService(deps.slackConnections, deps.triggers);
  }

  private constructor(
    private readonly slackConnections: SlackConnections,
    private readonly triggers: StoredTriggers,
  ) {}

  /** Moves a Slack trigger's connection claim across one write; a failed claim fails the save. */
  async move({
    before,
    after,
  }: {
    before: Trigger | undefined;
    after: Trigger | undefined;
  }): Promise<void> {
    const trigger = after ?? before;
    const live = (row: Trigger | undefined) =>
      row && !row.deleted && row.action === "SEND_SLACK_MESSAGE"
        ? { actionParams: row.actionParams, active: row.active }
        : undefined;
    if (!trigger || (!live(before) && !live(after))) return;
    await this.slackConnections.updateConnectionClaim({
      projectId: trigger.projectId,
      trigger: { id: trigger.id, name: trigger.name },
      before: live(before),
      after: live(after),
    });
  }

  /**
   * A pause or delete releases the Slack claim before its write lands, so a failed release
   * leaves the row live and a retry that looks for it releases once more. A write that fails
   * takes the claim back for the row as stored: still live, or already paused by a commit.
   */
  async releasingFirst({
    before,
    released,
    write,
  }: {
    before: Trigger;
    released: Trigger | undefined;
    write: () => Promise<Trigger>;
  }): Promise<Trigger> {
    await this.move({ before, after: released });
    try {
      return await write();
    } catch (error) {
      const stored = await this.triggers
        .findById({ triggerId: before.id, projectId: before.projectId })
        .catch(() => before);
      await this.move({ before: released, after: stored ?? undefined });
      throw error;
    }
  }
}
