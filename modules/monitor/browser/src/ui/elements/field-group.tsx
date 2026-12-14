/**
 * A labelled group of several controls (a list of questions, reasons or answers). A field would
 * name every control inside after its one label; a group keeps each control's own name and
 * describes the set with its error or helper text.
 */
import { Box, Text } from "@langwatch/design-system/primitives";
import { useId, type ReactNode } from "react";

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
      <Text as="legend" textStyle="sm" fontWeight="medium" marginBottom={1.5}>
        {label}
      </Text>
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
  );
}
