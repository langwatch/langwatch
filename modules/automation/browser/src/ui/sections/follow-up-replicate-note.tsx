/**
 * The line automation lends monitor's replicate prompt: which follow-up actions stay behind
 * because they use this project's Slack, datasets or queues.
 */

import { PORTABLE_FOLLOW_UP_ACTIONS, type TriggerAction } from "@langwatch/automation-contract";
import { Text } from "@langwatch/design-system/primitives";
import type { OnlineEvaluationReplicateNoteProps } from "@langwatch/monitor-client";

import { useFollowUpActions } from "../../behavior/use-follow-up-actions.ts";

const ONE_KEPT = "it uses this project's Slack, dataset or queue.";
const MANY_KEPT = "they use this project's Slack, datasets or queues.";

export function followUpReplicateWords(
  actions: readonly { action: TriggerAction }[],
): string | undefined {
  const total = actions.length;
  const kept = actions.filter((row) => !PORTABLE_FOLLOW_UP_ACTIONS.has(row.action)).length;
  if (kept === 0) return undefined;
  if (kept === total) {
    return total === 1
      ? `Its follow-up action is not copied: ${ONE_KEPT}`
      : `Its ${total} follow-up actions are not copied: ${MANY_KEPT}`;
  }
  return kept === 1
    ? `1 of its ${total} follow-up actions is not copied: ${ONE_KEPT}`
    : `${kept} of its ${total} follow-up actions are not copied: ${MANY_KEPT}`;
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
