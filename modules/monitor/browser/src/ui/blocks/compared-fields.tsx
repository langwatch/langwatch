/** The two fields Exact match compares, each picked as a variable's field is in Variables. */
import { Box, Button, HStack, Text } from "@langwatch/design-system/primitives";
import {
  type AvailableSource,
  VariableMappingInput,
} from "@langwatch/design-system/variable-mapping";
import {
  EXACT_CHECK_VARIABLES,
  type EditorLevel,
  type QueryParts,
} from "@langwatch/monitor-contract/draft";
import { ScrollText } from "lucide-react";

import {
  expressionOfMapping,
  variableMappingOf,
  withVariableReading,
} from "../../model/online-evaluation-variable-mapping.ts";
import { EditorRow } from "../elements/editor-row.tsx";

const [LEFT = "output", RIGHT = "expected_output"] = EXACT_CHECK_VARIABLES.exact_match;

export function ComparedFields({
  parts,
  level,
  sources,
  disabled,
  closed,
  onChange,
}: {
  parts: QueryParts;
  level: EditorLevel;
  sources: AvailableSource[];
  /** Whether the query says more than its parts hold, so a pick here would lose some of it. */
  disabled: boolean;
  /** Why both fields are off, and what opens the query they are written in. */
  closed: Readonly<{ why: string; onOpenQuery: () => void }> | undefined;
  onChange: (parts: QueryParts) => void;
}) {
  const fieldOf = (name: string) => {
    const variable = parts.variables.find((one) => one.name === name);
    return (
      <Box flex="1 1 160px" minWidth={0} data-testid={`compared-${name}`}>
        <VariableMappingInput
          {...(variable ? { mapping: variableMappingOf({ variable, level }) } : {})}
          onMappingChange={(mapping) => {
            const expression = expressionOfMapping({ mapping, level });
            onChange(
              expression === undefined
                ? { ...parts, variables: parts.variables.filter((one) => one !== variable) }
                : withVariableReading({ parts, name, expression }),
            );
          }}
          availableSources={sources}
          placeholder="Pick a field"
          disabled={disabled}
          isMissing={!variable}
          optionalHighlighting
          inputTestId={`compared-${name}-input`}
          renderSourceIcon={() => <ScrollText size={12} />}
        />
      </Box>
    );
  };
  return (
    <EditorRow label="Compare">
      <HStack gap={2} width="full" flexWrap="wrap">
        {fieldOf(LEFT)}
        <Text textStyle="xs" color="fg.muted" flexShrink={0}>
          with
        </Text>
        {fieldOf(RIGHT)}
      </HStack>
      {closed && (
        <HStack gap={2} flexWrap="wrap" data-testid="compared-closed">
          <Text textStyle="xs" color="fg.muted">
            {closed.why}
          </Text>
          <Button size="xs" variant="outline" flexShrink={0} onClick={closed.onOpenQuery}>
            Open Query
          </Button>
        </HStack>
      )}
    </EditorRow>
  );
}
