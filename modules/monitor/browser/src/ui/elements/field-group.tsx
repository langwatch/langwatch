/**
 * A labelled group of several controls (a list of questions, reasons or answers), laid out as an
 * editor row. A field would name every control inside after its one label; a group keeps each
 * control's own name and describes the set with its error or helper text.
 */
import { Box, Text, VisuallyHidden } from "@langwatch/design-system/primitives";
import { useId, type ReactNode } from "react";

import { ROW_CONTROLS, ROW_LABEL_FLEX, ROW_LAYOUT } from "./editor-row.tsx";

export function FieldGroup({
  label,
  error,
  helper,
  children,
}: {
  label: string;
  error?: string | undefined;
  helper?: ReactNode;
  children: ReactNode;
}) {
  const noteId = useId();
  const hasNote = !!error || !!helper;
  return (
    <Box
      as="fieldset"
      border="none"
      padding={0}
      margin={0}
      minWidth={0}
      width="full"
      aria-invalid={error ? true : undefined}
      data-invalid={error ? "" : undefined}
      aria-describedby={hasNote ? noteId : undefined}
    >
      <VisuallyHidden as="legend">{label}</VisuallyHidden>
      <Box {...ROW_LAYOUT}>
        <Text
          flex={ROW_LABEL_FLEX}
          textStyle="xs"
          color="fg.muted"
          paddingTop={1.5}
          lineHeight="1.4"
          aria-hidden
        >
          {label}
        </Text>
        <Box {...ROW_CONTROLS}>
          {children}
          {error && (
            <Text id={noteId} textStyle="xs" color="fg.error" marginTop={1.5}>
              {error}
            </Text>
          )}
          {!error && helper && (
            <Text id={noteId} textStyle="xs" color="fg.muted" marginTop={1.5}>
              {helper}
            </Text>
          )}
        </Box>
      </Box>
    </Box>
  );
}
