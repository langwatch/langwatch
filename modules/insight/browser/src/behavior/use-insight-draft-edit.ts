/**
 * The person's edit of a card's draft, open and saved, each held against the draft it began on.
 * A renewal that replaces or removes the draft closes the editor with it, so old words never
 * travel with a new draft and the hold on Langy's actions is exactly an editor on screen.
 */

import type { InsightDraft } from "@langwatch/insight-contract";
import { useState } from "react";

type HeldText = { of: string; text: string };

function draftIdentity(draft: InsightDraft): string {
  return JSON.stringify([draft.header, draft.body]);
}

export type InsightDraftEdit = {
  /** The body the card shows: the stored one, or the person's saved edit of it. */
  body: string;
  /** The saved edit to send with a click; undefined when the stored body stands. */
  editedDraft: string | undefined;
  /** The text in the open editor, or null when it is closed. */
  editing: string | null;
  start: () => void;
  change: (text: string) => void;
  save: () => void;
  cancel: () => void;
};

export function useInsightDraftEdit(draft: InsightDraft | null): InsightDraftEdit {
  const of = draft === null ? null : draftIdentity(draft);
  const [saved, setSaved] = useState<HeldText | null>(null);
  const [open, setOpen] = useState<HeldText | null>(null);
  const editedDraft = of !== null && saved?.of === of ? saved.text : undefined;
  const editing = of !== null && open?.of === of ? open.text : null;
  const body = editedDraft ?? draft?.body ?? "";

  return {
    body,
    editedDraft,
    editing,
    start: () => {
      if (of !== null) setOpen({ of, text: body });
    },
    change: (text) => {
      if (of !== null) setOpen({ of, text });
    },
    save: () => {
      if (draft === null || of === null || editing === null) return;
      const text = editing.trim();
      setSaved(text === draft.body ? null : { of, text });
      setOpen(null);
    },
    cancel: () => setOpen(null),
  };
}
