/**
 * What the agent's code declares for each parameter, under the line that overrides them.
 * @see specs/features/agent-testing/run-dialog.feature
 */

import { displayTypedValue } from "@langwatch/design-system/json-value-text";
import { chakra, Text } from "@langwatch/design-system/primitives";

import type { DeclaredParameter } from "../../../../behavior/suites/use-run-suite.ts";

const TYPE_WORDS: Record<NonNullable<DeclaredParameter["type"]>, string> = {
  string: "text",
  number: "number",
  boolean: "true or false",
};

/** `free or gold`, `a, b or c`: the options as a person reads them. */
function optionsText(definition: DeclaredParameter): string | undefined {
  const options = (definition.options ?? []).map((option) =>
    displayTypedValue({ value: option, type: definition.type }),
  );
  if (options.length === 0) return undefined;
  if (options.length === 1) return options[0];
  return `${options.slice(0, -1).join(", ")} or ${options.at(-1)}`;
}

/** One parameter's shape: its options or type, its default and whether a run must set it. */
export function parameterShapeText(definition: DeclaredParameter): string {
  const shape = optionsText(definition) ?? (definition.type && TYPE_WORDS[definition.type]);
  const defaultText =
    definition.defaultValue === undefined
      ? undefined
      : `default ${displayTypedValue({ value: definition.defaultValue, type: definition.type })}`;
  const required = definition.required === true ? "required" : undefined;
  return [shape, defaultText, required].filter(Boolean).join(", ");
}

/** Lists the agent's own plain parameters; renders nothing for an agent that declares none. */
export function ParameterSchemaHint({
  definitions,
}: {
  definitions: readonly DeclaredParameter[];
}) {
  const shown = definitions.filter(
    (definition) => definition.source === "agent" && definition.secret !== true,
  );
  if (shown.length === 0) return null;

  return (
    <chakra.ul
      listStyleType="none"
      display="flex"
      flexWrap="wrap"
      columnGap={4}
      rowGap={0.5}
      marginTop={2.5}
      aria-label="Parameters the agent declares"
      data-testid="run-dialog-parameter-schema"
    >
      {shown.map((definition) => (
        <chakra.li
          key={definition.name}
          display="flex"
          gap={1.5}
          data-testid={`run-dialog-parameter-schema-${definition.name}`}
        >
          <Text as="span" textStyle="caption" fontFamily="mono" color="fg">
            {definition.name}
          </Text>
          <Text as="span" textStyle="caption" color="fg.muted">
            {parameterShapeText(definition)}
          </Text>
        </chakra.li>
      ))}
    </chakra.ul>
  );
}
