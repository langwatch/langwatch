import { Alert, Button, HStack } from "@langwatch/design-system/primitives";

import { autoPausedWordsOf } from "../../model/auto-paused-words.ts";

/** Why an online evaluation turned itself off, with the buttons that fix it and turn it back on. */
export function AutoPausedNotice({
  reason,
  cause,
  canManage,
  onResume,
  onNavigate,
}: {
  reason: string;
  /** The stored cause; null for a pause that recorded only its reason. */
  cause: string | null | undefined;
  canManage: boolean;
  onResume: () => void;
  onNavigate: (to: string) => void;
}) {
  const { title, upgradeHref } = autoPausedWordsOf({ reason, cause });
  return (
    <Alert.Root status="warning" data-testid="monitor-auto-paused-notice">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>{title}</Alert.Title>
        <Alert.Description>
          {/[.!?]$/.test(reason) ? reason : `${reason}.`} Fix the cause, then save the evaluation or
          turn it back on here.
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
