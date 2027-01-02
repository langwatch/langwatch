/**
 * One row of the online evaluation editor: a small label on the left, its controls on the right.
 * RowField wires the label to one control; EditorRow labels a set of controls.
 */
import { Box, Field, Text, VStack } from "@langwatch/design-system/primitives";
import type { ReactNode } from "react";

/** The label sits beside its controls where they get 260px, and above them in a narrower form. */
export const ROW_LAYOUT = {
  display: "flex",
  flexDirection: "row",
  flexWrap: "wrap",
  columnGap: 3,
  rowGap: 1,
  alignItems: "flex-start",
} as const;

/** The label's width, shared by every row so the controls line up. */
export const ROW_LABEL_FLEX = "0 0 84px";

export const ROW_CONTROLS = { flex: "1 1 260px", minWidth: 0 } as const;

const LABEL_STYLE = {
  flex: ROW_LABEL_FLEX,
  textStyle: "xs",
  color: "fg.muted",
  fontWeight: "normal",
  paddingTop: 1.5,
  marginBottom: 0,
  lineHeight: "1.4",
} as const;

export function RowField({
  label,
  labelAction,
  invalid,
  children,
  testId,
}: {
  label: ReactNode;
  /** A small control under the label, which may wait for the pointer (`_groupHover`). */
  labelAction?: ReactNode;
  invalid?: boolean;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <Field.Root invalid={invalid} {...ROW_LAYOUT} data-testid={testId}>
      {labelAction ? (
        <Box className="group" flex={ROW_LABEL_FLEX}>
          <Field.Label {...LABEL_STYLE}>{label}</Field.Label>
          {labelAction}
        </Box>
      ) : (
        <Field.Label {...LABEL_STYLE}>{label}</Field.Label>
      )}
      <VStack align="stretch" gap={1} {...ROW_CONTROLS}>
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
    <Box {...ROW_LAYOUT} data-testid={testId}>
      <Text {...LABEL_STYLE}>{label}</Text>
      <VStack align="stretch" gap={1} {...ROW_CONTROLS}>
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
