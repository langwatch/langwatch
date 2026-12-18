import { Box, Button, HStack, Textarea } from "@langwatch/design-system/primitives";
import { INSIGHT_DRAFT_MAX } from "@langwatch/insight-contract";
import { useEffect, useRef } from "react";

/** The draft's body as a box: Save hands the words back, Cancel drops them. It opens focused. */
export function InsightDraftEditor({
  text,
  onChange,
  onSave,
  onCancel,
}: {
  text: string;
  onChange: (text: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const editorRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    editorRef.current?.focus();
  }, []);

  return (
    <Box paddingX={3} paddingY={2.5}>
      <Textarea
        ref={editorRef}
        aria-label="Draft text"
        size="sm"
        autoresize
        minHeight="96px"
        maxHeight="320px"
        background="bg.panel"
        maxLength={INSIGHT_DRAFT_MAX}
        value={text}
        onChange={(event) => onChange(event.target.value)}
      />
      <HStack gap={2} marginTop={2}>
        <Button size="xs" disabled={text.trim() === ""} onClick={onSave}>
          Save
        </Button>
        <Button size="xs" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </HStack>
    </Box>
  );
}
