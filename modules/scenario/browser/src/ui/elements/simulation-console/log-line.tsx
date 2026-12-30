import { Box, HStack, Text } from "@langwatch/design-system/primitives";
import type { ReactNode } from "react";

import { LOG_ROLES, type LogRole } from "../../../model/simulation-console/constants.ts";

/** Wide enough for the longest tag, so every entry starts in the same column. */
const TAG_COLUMN_WIDTH = "6ch";

/**
 * One entry of the results log: the role's tag in a gutter, then the entry. Continuation lines
 * hang under the entry, so the gutter reads as one column of who-said-what.
 * @see modules/scenario/specs/run-results-log.feature
 */
export function LogLine({ kind, children }: { kind: LogRole; children: ReactNode }) {
  const { tag, color } = LOG_ROLES[kind];
  return (
    <HStack align="start" gap={2} width="100%" data-log-role={kind}>
      <Text as="span" color={color} width={TAG_COLUMN_WIDTH} flexShrink={0}>
        {tag}
      </Text>
      <Box flex={1} minWidth={0}>
        {children}
      </Box>
    </HStack>
  );
}
