/** One labelled row of the level settings: the label in a fixed column, the control beside it. */
import { Box, Grid, Text } from "@langwatch/design-system/primitives";
import type { ReactNode } from "react";

export function SettingRow({
  label,
  children,
  "data-testid": testId,
}: {
  label: ReactNode;
  children: ReactNode;
  "data-testid"?: string;
}) {
  return (
    <Grid
      templateColumns="84px minmax(0, 1fr)"
      columnGap={3}
      alignItems="center"
      data-testid={testId}
    >
      <Text textStyle="xs" color="fg.muted">
        {label}
      </Text>
      <Box minWidth={0}>{children}</Box>
    </Grid>
  );
}
