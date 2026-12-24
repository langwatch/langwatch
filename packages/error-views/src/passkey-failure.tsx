/** Why a passkey step did not go through: a cancelled prompt, or the server's refusal in words. */

import { Alert, Box, Button } from "@langwatch/design-system/primitives";

import { HandledErrorAlert } from "./views.tsx";

export function PasskeyFailure({
  failure,
  cancelled,
  onRetry,
  "data-testid": testId,
}: {
  failure: unknown;
  /** The operator closed the prompt or it timed out, so nothing reached the server. */
  cancelled: boolean;
  onRetry?: () => void;
  "data-testid"?: string;
}) {
  if (cancelled) {
    return (
      <Alert.Root status="info" data-testid={testId}>
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title>The passkey check did not finish</Alert.Title>
          <Alert.Description>It was cancelled or timed out, so nothing changed.</Alert.Description>
        </Alert.Content>
        {onRetry && (
          <Button size="xs" variant="outline" onClick={onRetry}>
            Try again
          </Button>
        )}
      </Alert.Root>
    );
  }
  return (
    <Box data-testid={testId}>
      <HandledErrorAlert error={failure} onRetry={onRetry} />
    </Box>
  );
}
