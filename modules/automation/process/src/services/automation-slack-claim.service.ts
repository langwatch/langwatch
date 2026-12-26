/** A Slack trigger's connection claim, moved across each trigger write. */
import type { Trigger } from "@langwatch/automation-contract";

import {
  type AutomationSlackConnectionService,
  claimedConnectionIds,
} from "../features/slack/services/automation-slack-connection.service.ts";
import type { TriggerRepository } from "../repositories/trigger.repository.ts";

type SlackConnections = Pick<AutomationSlackConnectionService, "updateConnectionClaim">;
type StoredTriggers = Pick<TriggerRepository, "findById">;

/** How many saves in a row a claim follows before it is left to the claim reconciliation. */
const FOLLOW_PASSES = 3;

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
   * A pause or delete releases the Slack claim before its write lands, so a failed release leaves
   * the row live and a retry releases once more. The claim then follows the row as stored: taken
   * back when the write failed, and released again when another writer took it back meanwhile.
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
    let written: Trigger;
    try {
      written = await write();
    } catch (error) {
      await this.followStored({ before, known: before });
      throw error;
    }
    // The write stands and its claim was released before it: this only undoes another writer's.
    await this.followStored({ before, known: written }).catch(() => {});
    return written;
  }

  /**
   * Makes the claim that of the stored row, and reads the row once more: a save that lands between
   * the read and the claim is followed too, so whoever writes last has the claim that fits its row.
   * `known`: the row as last known, which stands in for one that cannot be read.
   */
  private async followStored(input: { before: Trigger; known: Trigger }): Promise<void> {
    const { before } = input;
    if (before.action !== "SEND_SLACK_MESSAGE") return;
    const { id: triggerId, projectId } = before;
    const readOr = (known: Trigger | null) =>
      this.triggers.findById({ triggerId, projectId }).catch(() => known);
    let claimed: Trigger = { ...before, active: true, deleted: false };
    let stored = await readOr(input.known);
    for (let pass = 0; pass < FOLLOW_PASSES; pass++) {
      await this.move({ before: claimed, after: stored ?? undefined });
      await this.releaseMoved({ claimed, off: stored ?? input.known, readOr });
      const latest = await readOr(stored);
      if (isSameClaim(stored, latest)) return;
      if (stored !== null && isClaiming(stored)) claimed = stored;
      stored = latest;
    }
  }

  /**
   * Releases the connection of a row that is off, when a save moved it there before the pause. The
   * row is read once more right before: one switched on again on that connection keeps its claim.
   */
  private async releaseMoved({
    claimed,
    off,
    readOr,
  }: {
    claimed: Trigger;
    off: Trigger;
    readOr: (known: Trigger) => Promise<Trigger | null>;
  }): Promise<void> {
    const wasOn: Trigger = { ...off, active: true, deleted: false };
    if (isClaiming(off) || isSameClaim(claimed, wasOn)) return;
    if (isSameClaim(await readOr(off), wasOn)) return;
    await this.move({ before: wasOn, after: off });
  }
}

/** Whether the row holds a claim: a Slack automation that is on. */
function isClaiming(row: Trigger | null): boolean {
  return row !== null && row.active && !row.deleted && row.action === "SEND_SLACK_MESSAGE";
}

/** Whether both rows hold the same Slack connection, or both none. */
function isSameClaim(one: Trigger | null, other: Trigger | null): boolean {
  const [held, otherHeld] = [one, other].map((row) =>
    row !== null && isClaiming(row) ? claimedConnectionIds(row) : [],
  );
  return JSON.stringify(held) === JSON.stringify(otherHeld);
}
