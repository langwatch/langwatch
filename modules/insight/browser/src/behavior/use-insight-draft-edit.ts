/**
 * The person's edit of a card's draft, open and saved, both belonging to the draft on screen.
 * Any change of the draft, to another one or to none, drops both for good, so old words never
 * travel with a later draft and the hold on Langy's actions is exactly an editor on screen.
 */

import type { InsightDraft } from "@langwatch/insight-contract";
import { useState } from "react";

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
  const [heldFor, setHeldFor] = useState<string | null>(of);
  const [saved, setSaved] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  if (heldFor !== of) {
    setHeldFor(of);
    setSaved(null);
    setOpen(null);
  }
  const current = of !== null && heldFor === of;
  const editedDraft = current ? (saved ?? undefined) : undefined;
  const editing = current ? open : null;
  const body = editedDraft ?? draft?.body ?? "";

  return {
    body,
    editedDraft,
    editing,
    start: () => {
      if (current) setOpen(body);
    },
    change: (text) => {
      if (current) setOpen(text);
    },
    save: () => {
      if (draft === null || editing === null) return;
      const text = editing.trim();
      setSaved(text === draft.body ? null : text);
      setOpen(null);
    },
    cancel: () => setOpen(null),
  };
}
