import { Alert, Button, HStack } from "@langwatch/design-system/primitives";

import { type AutoPausedPlan, autoPausedWordsOf } from "../../model/auto-paused-words.ts";

/** Why an online evaluation turned itself off, with the buttons that fix it and turn it back on. */
export function AutoPausedNotice({
  reason: storedReason,
  cause,
  plan,
  stoppedAt,
  canManage,
  onResume,
  onNavigate,
}: {
  reason: string;
  /** The stored cause; null for a pause that recorded only its reason. */
  cause: string | null | undefined;
  /** The organization's plan, which words a pause stored with the free words. */
  plan: AutoPausedPlan;
  /** From when nothing was judged, as the page writes a time. */
  stoppedAt?: string;
  canManage: boolean;
  onResume: () => void;
  onNavigate: (to: string) => void;
}) {
  const { title, reason, upgradeHref, fix } = autoPausedWordsOf({
    reason: storedReason,
    cause,
    plan,
    ...(stoppedAt ? { stoppedAt } : {}),
  });
  return (
    <Alert.Root status="warning" data-testid="monitor-auto-paused-notice">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>{title}</Alert.Title>
        <Alert.Description>
          {/[.!?]$/.test(reason) ? reason : `${reason}.`}{" "}
          {fix ?? "Fix the cause, then save the evaluation or turn it back on here."}
        </Alert.Description>
      </Alert.Content>
      <HStack gap={2}>
        {upgradeHref && (
          <Button size="sm" colorPalette="orange" onClick={() => onNavigate(upgradeHref)}>
            Upgrade plan
          </Button>
        )}
        {canManage && (
          <Button size="sm" variant="outline" onClick={onResume}>
            Turn back on
          </Button>
        )}
      </HStack>
    </Alert.Root>
  );
}
