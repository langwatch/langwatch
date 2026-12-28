import { Box, Button, Text } from "@langwatch/design-system/primitives";
import type { InsightDraft } from "@langwatch/insight-contract";
import { Pencil } from "lucide-react";
import type { Ref } from "react";

import type { InsightDraftEdit } from "../../behavior/use-insight-draft-edit.ts";
import { useInsightReturnFocus } from "../../behavior/use-insight-return-focus.ts";
import { InsightDraftEditor } from "./insight-draft-editor.tsx";

/** Room on the right of the first line for the Edit button, so text never runs under it. */
const EDIT_ROOM = "72px";

/**
 * The text an action would send, for the person to read before they click: its header over the
 * body, kept as written. With `edit` an Edit button turns the body into a box. The header is not
 * editable. A long draft scrolls in the box.
 */
export function InsightDraftPreview({
  draft,
  body,
  edit,
}: {
  draft: InsightDraft;
  /** The body the card shows: the stored one, or the person's edit of it. */
  body: string;
  /** The card's edit of this draft; without it the draft is read-only. */
  edit?: InsightDraftEdit;
}) {
  const editing = edit?.editing ?? null;
  const editButton = useInsightReturnFocus<HTMLButtonElement>({ open: editing !== null });
  const closeWith = (close: () => void) => () => {
    editButton.returnFocus();
    close();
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
      {edit && editing === null && <EditButton ref={editButton.targetRef} onClick={edit.start} />}
      {draft.header && <DraftHeader header={draft.header} editable={edit !== undefined} />}
      {edit && editing !== null ? (
        <InsightDraftEditor
          text={editing}
          onChange={edit.change}
          onSave={closeWith(edit.save)}
          onCancel={closeWith(edit.cancel)}
        />
      ) : (
        <Text
          paddingLeft={3}
          paddingY={2.5}
          paddingRight={edit && !draft.header ? EDIT_ROOM : 3}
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

function DraftHeader({ header, editable }: { header: string; editable: boolean }) {
  return (
    <Text
      as="figcaption"
      paddingLeft={3}
      paddingY={1.5}
      paddingRight={editable ? EDIT_ROOM : 3}
      borderBottomWidth="1px"
      borderColor="border.muted"
      textStyle="caption"
      color="fg.muted"
      whiteSpace="pre-wrap"
    >
      {header}
    </Text>
  );
}

function EditButton({ ref, onClick }: { ref: Ref<HTMLButtonElement>; onClick: () => void }) {
  return (
    <Button
      ref={ref}
      aria-label="Edit draft"
      size="xs"
      variant="outline"
      background="bg.panel"
      position="absolute"
      top={1}
      right={1.5}
      onClick={onClick}
    >
      <Pencil size={13} aria-hidden />
      Edit
    </Button>
  );
}
