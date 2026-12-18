import { Box, Button, HStack, Text, Textarea } from "@langwatch/design-system/primitives";
import { INSIGHT_DRAFT_MAX, type InsightDraft } from "@langwatch/insight-contract";
import { Pencil } from "lucide-react";
import { useEffect, useRef, useState } from "react";

/** Room on the right of the first line for the Edit button, so text never runs under it. */
const EDIT_ROOM = "72px";

/**
 * The text an action would send, for the person to read before they click: its header over the
 * body, kept as written. With `onEdit` an Edit button turns the body into a box; Save hands the
 * words back, Cancel drops them. The header is not editable. A long draft scrolls in the box.
 */
export function InsightDraftPreview({
  draft,
  body,
  onEdit,
  onEditingChange,
}: {
  draft: InsightDraft;
  /** The body the card shows: the stored one, or the person's edit of it. */
  body: string;
  onEdit?: (body: string) => void;
  onEditingChange?: (isEditing: boolean) => void;
}) {
  const [editing, setEditingText] = useState<string | null>(null);
  const setEditing = (text: string | null) => {
    setEditingText(text);
    onEditingChange?.(text !== null);
  };
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const isEditing = editing !== null;

  useEffect(() => {
    if (isEditing) editorRef.current?.focus();
  }, [isEditing]);

  const save = () => {
    if (editing === null || !onEdit) return;
    onEdit(editing.trim());
    setEditing(null);
  };

  return (
    <Box
      as="figure"
      aria-label="Draft"
      position="relative"
      marginTop={3}
      maxWidth="640px"
      borderWidth="1px"
      borderColor="border"
      borderRadius="lg"
      background="bg.subtle"
      overflow="hidden"
    >
      {onEdit && !isEditing && (
        <Button
          size="xs"
          variant="outline"
          background="bg.panel"
          position="absolute"
          top={1}
          right={1.5}
          onClick={() => setEditing(body)}
        >
          <Pencil size={13} aria-hidden />
          Edit
        </Button>
      )}
      {draft.header && (
        <Text
          as="figcaption"
          paddingLeft={3}
          paddingY={1.5}
          paddingRight={onEdit ? EDIT_ROOM : 3}
          borderBottomWidth="1px"
          borderColor="border.muted"
          textStyle="caption"
          color="fg.muted"
          whiteSpace="pre-wrap"
        >
          {draft.header}
        </Text>
      )}
      {isEditing ? (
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
            value={editing}
            onChange={(event) => setEditingText(event.target.value)}
          />
          <HStack gap={2} marginTop={2}>
            <Button size="xs" disabled={editing.trim() === ""} onClick={save}>
              Save
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setEditing(null)}>
              Cancel
            </Button>
          </HStack>
        </Box>
      ) : (
        <Text
          paddingLeft={3}
          paddingY={2.5}
          paddingRight={onEdit && !draft.header ? EDIT_ROOM : 3}
          maxHeight="220px"
          overflowY="auto"
          textStyle="bodySm"
          color="fg"
          whiteSpace="pre-wrap"
        >
          {body}
        </Text>
      )}
    </Box>
  );
}
