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
  useEffect(() => {
    if (!isEditing) return;
    field.current?.focus();
    field.current?.setSelectionRange(field.current.value.length, field.current.value.length);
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
          if (event.key === "Escape") setIsEditing(false);
        }}
        data-testid={testId}
      />
    );
  }
  return (
    <Box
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
