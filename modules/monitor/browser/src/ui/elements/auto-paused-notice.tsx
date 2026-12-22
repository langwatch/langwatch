import { Alert, Button } from "@langwatch/design-system/primitives";

/** Why an online evaluation turned itself off, with the button that turns it back on. */
export function AutoPausedNotice({
  reason,
  canManage,
  onResume,
}: {
  reason: string;
  canManage: boolean;
  onResume: () => void;
}) {
  return (
    <Alert.Root status="warning" data-testid="monitor-auto-paused-notice">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>This online evaluation paused itself</Alert.Title>
        <Alert.Description>
          {/[.!?]$/.test(reason) ? reason : `${reason}.`} Fix the cause, then save the evaluation or
          turn it back on here.
        </Alert.Description>
      </Alert.Content>
      {canManage && (
        <Button size="sm" variant="outline" onClick={onResume}>
          Turn back on
        </Button>
      )}
    </Alert.Root>
  );
}
