import {
  Button,
  Field,
  HStack,
  NativeSelect,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import {
  type GatewayGuardrailDirection,
  type GatewayGuardrailField,
  type GatewayGuardrailSource,
  gatewayGuardrailSourcesOf,
  type GatewayGuardrailVariables,
} from "@langwatch/gateway-contract";

const SOURCE_LABEL: Record<GatewayGuardrailSource, string> = {
  input: "Input: the request",
  output: "Output: the reply",
};

/** One row per variable of the evaluator: which part of the call it reads. */
export function GuardrailVariablesFields({
  fields,
  direction,
  variables,
  problems,
  onMap,
}: {
  fields: readonly GatewayGuardrailField[];
  direction: GatewayGuardrailDirection;
  variables: GatewayGuardrailVariables;
  /** What to change, by variable; empty until a save was tried. */
  problems: Readonly<Record<string, string>>;
  onMap: (choice: { name: string; source: GatewayGuardrailSource | null }) => void;
}) {
  const retired = Object.keys(variables).filter((name) => !fields.some((one) => one.name === name));
  const rows = new Set([...fields.map(({ name }) => name), ...retired]);
  const withoutRow = Object.entries(problems).filter(([name]) => !rows.has(name));

  return (
    <VStack align="stretch" gap={3}>
      <VStack align="stretch" gap={0}>
        <Text fontSize="sm" fontWeight="medium">
          Variables
        </Text>
        <Text fontSize="xs" color="fg.muted">
          What the evaluator reads of each call.
        </Text>
      </VStack>
      {withoutRow.map(([name, problem]) => (
        <Field.Root key={name} invalid>
          <Field.ErrorText>{problem}</Field.ErrorText>
        </Field.Root>
      ))}
      {fields.map(({ name, isOptional }) => (
        <Field.Root key={name} required={!isOptional} invalid={Object.hasOwn(problems, name)}>
          <Field.Label fontFamily="mono">{name}</Field.Label>
          <NativeSelect.Root size="sm">
            <NativeSelect.Field
              data-testid={`gateway-guardrail-variable-${name}`}
              value={Object.hasOwn(variables, name) ? variables[name] : ""}
              onChange={(event) =>
                onMap({
                  name,
                  source:
                    gatewayGuardrailSourcesOf(direction).find(
                      (source) => source === event.target.value,
                    ) ?? null,
                })
              }
            >
              <option value="">Nothing</option>
              {gatewayGuardrailSourcesOf(direction).map((source) => (
                <option key={source} value={source}>
                  {SOURCE_LABEL[source]}
                </option>
              ))}
            </NativeSelect.Field>
          </NativeSelect.Root>
          <Field.ErrorText>{Object.hasOwn(problems, name) ? problems[name] : null}</Field.ErrorText>
        </Field.Root>
      ))}
      {retired.map((name) => (
        <Field.Root key={name} invalid>
          <HStack width="full" justify="space-between">
            <Field.Label fontFamily="mono">{name}</Field.Label>
            <Button
              size="2xs"
              variant="outline"
              aria-label={`Remove ${name}`}
              onClick={() => onMap({ name, source: null })}
            >
              Remove
            </Button>
          </HStack>
          <Field.ErrorText>
            This version of the evaluator no longer has this variable.
          </Field.ErrorText>
        </Field.Root>
      ))}
    </VStack>
  );
}
