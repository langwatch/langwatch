/**
 * One row of the online evaluation editor: a small label on the left, its controls on the right.
 * RowField wires the label to one control; EditorRow labels a set of controls.
 */
import { Box, Field, Text, VStack } from "@langwatch/design-system/primitives";
import type { ReactNode } from "react";

/** The label column, shared by every row so the controls line up. */
export const ROW_COLUMNS = { base: "minmax(0, 1fr)", sm: "84px minmax(0, 1fr)" } as const;

const LABEL_STYLE = {
  textStyle: "xs",
  color: "fg.muted",
  fontWeight: "normal",
  paddingTop: 1.5,
  marginBottom: 0,
  lineHeight: "1.4",
} as const;

export function RowField({
  label,
  invalid,
  children,
  testId,
}: {
  label: ReactNode;
  invalid?: boolean;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <Field.Root
      invalid={invalid}
      display="grid"
      gridTemplateColumns={ROW_COLUMNS}
      columnGap={3}
      rowGap={1}
      alignItems="start"
      data-testid={testId}
    >
      <Field.Label {...LABEL_STYLE}>{label}</Field.Label>
      <VStack align="stretch" gap={1} minWidth={0}>
        {children}
      </VStack>
    </Field.Root>
  );
}

export function EditorRow({
  label,
  children,
  testId,
  helper,
}: {
  label: ReactNode;
  children: ReactNode;
  testId?: string;
  helper?: string;
}) {
  return (
    <Box
      display="grid"
      gridTemplateColumns={ROW_COLUMNS}
      columnGap={3}
      rowGap={1}
      alignItems="start"
      data-testid={testId}
    >
      <Text {...LABEL_STYLE}>{label}</Text>
      <VStack align="stretch" gap={1} minWidth={0}>
        <Box minHeight="32px" display="flex" alignItems="center" flexWrap="wrap" gap={2}>
          {children}
        </Box>
        {helper && (
          <Text textStyle="xs" color="fg.muted">
            {helper}
          </Text>
        )}
      </VStack>
    </Box>
  );
}
