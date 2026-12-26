import { Box, Textarea } from "@langwatch/design-system/primitives";
import { useEffect, useRef, useState } from "react";

/** A table cell: its text on two lines, and the whole of it as a field once pressed. */
export function EditableCell({
  label,
  shown,
  text,
  onChange,
  testId,
}: {
  label: string;
  /** What the closed cell shows, such as a transcript read as turns. */
  shown: string;
  /** What the field edits. */
  text: string;
  onChange: (text: string) => void;
  testId: string;
}) {
  const [isEditing, setIsEditing] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const cell = useRef<HTMLDivElement>(null);
  // Set by Escape alone: leaving with Tab or a click has already moved the focus.
  const isLeftByKey = useRef(false);
  useEffect(() => {
    if (isEditing) {
      field.current?.focus();
      field.current?.setSelectionRange(field.current.value.length, field.current.value.length);
    } else if (isLeftByKey.current) {
      isLeftByKey.current = false;
      cell.current?.focus();
    }
  }, [isEditing]);
  if (isEditing) {
    return (
      <Textarea
        ref={field}
        size="sm"
        autoresize
        rows={2}
        maxHeight="240px"
        aria-label={label}
        value={text}
        onChange={(event) => onChange(event.target.value)}
        onBlur={() => setIsEditing(false)}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
          isLeftByKey.current = true;
          setIsEditing(false);
        }}
        data-testid={testId}
      />
    );
  }
  return (
    <Box
      ref={cell}
      as="button"
      width="full"
      minHeight="40px"
      textAlign="start"
      textStyle="sm"
      lineHeight="20px"
      lineClamp={2}
      whiteSpace="pre-wrap"
      wordBreak="break-word"
      cursor="text"
      borderRadius="sm"
      _focusVisible={{ outline: "2px solid", outlineColor: "orange.focusRing" }}
      aria-label={`Edit ${label}`}
      onClick={() => setIsEditing(true)}
      data-testid={testId}
    >
      {shown}
    </Box>
  );
}
