import { Field, Input } from "@langwatch/design-system/primitives";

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
      <Field.Label>Call timeout (seconds)</Field.Label>
      <Input
        type="number"
        min={1}
        value={timeoutSeconds}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Default"
        data-testid="connector-timeout-input"
      />
      <Field.HelperText>How long the call block may take each turn.</Field.HelperText>
      {error && <Field.ErrorText>{error}</Field.ErrorText>}
    </Field.Root>
  );
}
