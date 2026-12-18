/** A Slack trigger's connection claim, moved across each trigger write. */
import type { Trigger } from "@langwatch/automation-contract";

import type { AutomationSlackConnectionService } from "../features/slack/services/automation-slack-connection.service.ts";

type SlackConnections = Pick<AutomationSlackConnectionService, "updateConnectionClaim">;

export class AutomationSlackClaimService {
  static create(slackConnections: SlackConnections): AutomationSlackClaimService {
    return new AutomationSlackClaimService(slackConnections);
  }

  private constructor(private readonly slackConnections: SlackConnections) {}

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
   * after the release takes the claim back, since the trigger still holds its connection.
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
      await this.move({ before: released, after: before });
      throw error;
    }
  }
}
