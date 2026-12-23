/**
 * The line automation lends monitor's replicate prompt: which follow-up actions stay behind
 * because they use this project's Slack, datasets or queues.
 */

import { PORTABLE_FOLLOW_UP_ACTIONS, type TriggerAction } from "@langwatch/automation-contract";
import { Text } from "@langwatch/design-system/primitives";
import type { OnlineEvaluationReplicateNoteProps } from "@langwatch/monitor-client";

import { useFollowUpActions } from "../../behavior/use-follow-up-actions.ts";

/** Names the actions bound to this project; the target project may still refuse others. */
export function followUpReplicateWords(
  actions: readonly { action: TriggerAction }[],
): string | undefined {
  const kept = actions.filter((row) => !PORTABLE_FOLLOW_UP_ACTIONS.has(row.action)).length;
  if (kept === 0) return undefined;
  return kept === 1
    ? "1 follow-up action uses this project's Slack, dataset or queue, so it stays here."
    : `${kept} follow-up actions use this project's Slack, datasets or queues, so they stay here.`;
}

export function FollowUpReplicateNote({
  projectId,
  monitorId,
}: OnlineEvaluationReplicateNoteProps) {
  const actions = useFollowUpActions({ projectId, monitorId });
  const words = actions.data ? followUpReplicateWords(actions.data) : undefined;
  if (!words) return null;
  return (
    <Text textStyle="sm" color="fg.muted" data-testid="follow-up-replicate-note">
      {words}
    </Text>
  );
}
