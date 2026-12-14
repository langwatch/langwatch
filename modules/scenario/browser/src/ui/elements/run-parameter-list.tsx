/**
 * Every parameter a run was given, one row each: plain values as text, objects and lists as JSON
 * that opens in place, secrets as a mask.
 * @see modules/scenario/specs/run-drawer-parameters.feature
 */

import { Text, VStack } from "@langwatch/design-system/primitives";
import { isJsonParameterValue, type ScenarioParameterValue } from "@langwatch/scenario-contract";

import { JsonValue } from "./json-value.tsx";
import { ParameterRow, SECRET_VALUE_MASK } from "./parameter-row.tsx";

/** Shows nothing for a run that recorded no parameters. */
export function RunParameterList({
  parameters,
  secretParameterNames,
}: {
  parameters: [string, ScenarioParameterValue][];
  secretParameterNames: string[];
}) {
  if (parameters.length + secretParameterNames.length === 0) return null;

  return (
    <VStack align="stretch" gap={1.5} data-testid="run-parameters">
      {parameters.map(([name, value]) =>
        isJsonParameterValue(value) ? (
          <ParameterRow key={name} name={name} source="json">
            <JsonValue name={name} value={value} />
          </ParameterRow>
        ) : (
          <ParameterRow key={name} name={name} source="value">
            <Text fontSize="xs" fontFamily="mono" wordBreak="break-word">
              {String(value)}
            </Text>
          </ParameterRow>
        ),
      )}
      {secretParameterNames.map((name) => (
        <ParameterRow key={name} name={name} source="secret">
          <Text fontSize="xs" fontFamily="mono" color="fg.subtle">
            {SECRET_VALUE_MASK}
          </Text>
        </ParameterRow>
      ))}
    </VStack>
  );
}
