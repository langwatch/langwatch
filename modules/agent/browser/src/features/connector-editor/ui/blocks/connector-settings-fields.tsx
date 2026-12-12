import { DEFAULT_CALL_TIMEOUT_MS } from "@langwatch/agent-contract";
import { Field, HStack, Input, Text } from "@langwatch/design-system/primitives";

/** The call block's budget per message, in seconds; empty keeps the platform default. */
export function ConnectorTimeoutField({
  timeoutSeconds,
  error,
  onChange,
}: {
  timeoutSeconds: string;
  error: string | undefined;
  onChange: (timeoutSeconds: string) => void;
}) {
  return (
    <Field.Root invalid={Boolean(error)}>
      <Field.Label>Call timeout</Field.Label>
      <HStack gap={2}>
        <Input
          type="number"
          min={1}
          width="120px"
          value={timeoutSeconds}
          onChange={(event) => onChange(event.target.value)}
          placeholder={String(DEFAULT_CALL_TIMEOUT_MS / 1000)}
          data-testid="connector-timeout-input"
        />
        <Text as="span" fontSize="sm" color="fg.muted">
          seconds per message
        </Text>
      </HStack>
      {error ? (
        <Field.ErrorText>{error}</Field.ErrorText>
      ) : (
        <Field.HelperText>
          Empty uses the default, {DEFAULT_CALL_TIMEOUT_MS / 1000} seconds.
        </Field.HelperText>
      )}
    </Field.Root>
  );
}
