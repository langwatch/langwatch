/**
 * The line automation lends monitor's delete prompt: how many follow-up actions go with it.
 */

import { Text } from "@langwatch/design-system/primitives";
import type { OnlineEvaluationDeleteNoteProps } from "@langwatch/monitor-client";

import { useFollowUpActionCount } from "../../behavior/use-follow-up-actions.ts";

export function followUpDeleteWords(count: number): string | undefined {
  if (count === 0) return undefined;
  return count === 1
    ? "Its 1 follow-up action is deleted with it."
    : `Its ${count} follow-up actions are deleted with it.`;
}

export function FollowUpDeleteNote({ projectId, monitorId }: OnlineEvaluationDeleteNoteProps) {
  const count = useFollowUpActionCount({ projectId, monitorId });
  const words = count === undefined ? undefined : followUpDeleteWords(count);
  if (!words) return null;
  return (
    <Text textStyle="sm" color="fg.muted" data-testid="follow-up-delete-note">
      {words}
    </Text>
  );
}
