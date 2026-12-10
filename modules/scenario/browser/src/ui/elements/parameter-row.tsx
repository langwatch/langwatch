import { Box, HStack, Text } from "@langwatch/design-system/primitives";
import type { ReactNode } from "react";

/**
 * What a secret parameter shows in place of a value. There is no value to
 * show: the run records the name and nothing else.
 */
const SECRET_VALUE_MASK = "••••••••";
export { SECRET_VALUE_MASK };

/** Where a run's value came from, as far as the run records it. */
export type ParameterSource = "value" | "fixture" | "secret";

const SOURCE_LABEL: Record<ParameterSource, string> = {
  value: "Value",
  fixture: "Fixture",
  secret: "Secret",
};

/** One name, what the run recorded for it, and where that came from. */
export function ParameterRow({
  name,
  source,
  children,
}: {
  name: string;
  source: ParameterSource;
  children: ReactNode;
}) {
  return (
    <HStack gap={3} align="start" data-testid={`run-parameter-${name}`}>
      <Text
        fontSize="xs"
        fontFamily="mono"
        color="fg.muted"
        width="160px"
        flexShrink={0}
        truncate
        title={name}
      >
        {name}
      </Text>
      <Box flex={1} minWidth={0}>
        {children}
      </Box>
      <Text fontSize="xs" color="fg.subtle" flexShrink={0}>
        {SOURCE_LABEL[source]}
      </Text>
    </HStack>
  );
}
