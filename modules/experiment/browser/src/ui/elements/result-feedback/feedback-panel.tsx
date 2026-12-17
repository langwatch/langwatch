import { formatTimeAgo } from "@langwatch/browser-host/format-time-ago";
import { Button, HStack, Text, Textarea, VStack } from "@langwatch/design-system/primitives";
import { type KeyboardEvent, type MutableRefObject, type RefObject, useState } from "react";
import { LuThumbsDown, LuThumbsUp } from "react-icons/lu";

import {
  type FeedbackEntry,
  isPendingEntry,
  ownFeedbackOf,
} from "../../../model/result-feedback.ts";

/** The longest comment the server accepts. */
const COMMENT_MAX_LENGTH = 2000;

/** What a person sees of an author: their name, or that the account is gone. */
const authorLabelOf = (entry: FeedbackEntry): string =>
  entry.author ? (entry.author.name ?? "Someone") : "Deleted user";

const VerdictIcon = ({ verdict }: { verdict: FeedbackEntry["verdict"] }) =>
  verdict === "up" ? (
    <LuThumbsUp aria-label="Thumbs up" />
  ) : (
    <LuThumbsDown aria-label="Thumbs down" />
  );

/** One colleague's verdict: who, when, and what they wrote. */
const ColleagueVerdict = ({ entry }: { entry: FeedbackEntry }) => (
  <VStack align="stretch" gap={0.5} data-testid={`feedback-entry-${entry.id}`}>
    <HStack gap={1.5} textStyle="caption" color="fg.muted">
      <VerdictIcon verdict={entry.verdict} />
      <Text fontWeight="medium" color="fg">
        {authorLabelOf(entry)}
      </Text>
      <Text>{formatTimeAgo(entry.updatedAt) ?? ""}</Text>
    </HStack>
    {entry.comment && (
      <Text textStyle="bodySm" whiteSpace="pre-wrap" wordBreak="break-word">
        {entry.comment}
      </Text>
    )}
  </VStack>
);

/** Keys typed here belong to the comment, not to the table behind it or to undo. */
const keepKeysHere = (event: KeyboardEvent) => {
  if (event.key !== "Escape") event.stopPropagation();
};

/**
 * The popover's body: the reader's own comment with Save and Remove, then what colleagues said.
 * Without `canEdit` it only reads.
 */
export function FeedbackPanel({
  entries,
  canEdit,
  commentRef,
  draftRef,
  onSave,
  onRemove,
}: {
  entries: readonly FeedbackEntry[];
  canEdit: boolean;
  commentRef?: RefObject<HTMLTextAreaElement | null>;
  /** Kept up to date with what is typed, so a dismissal can still save it. */
  draftRef?: MutableRefObject<string | null>;
  /** Resolves once the save is settled; the box stays open, with its text, until then. */
  onSave: (comment: string | undefined) => void | Promise<void>;
  onRemove: () => void;
}) {
  const own = ownFeedbackOf(entries);
  // Null until the person types, so a saved comment that arrives late is shown and kept.
  const [typed, setTyped] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const colleagues = entries.filter((entry) => !entry.isOwn);
  const save = async () => {
    setIsSaving(true);
    try {
      await onSave(typed ?? undefined);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <VStack align="stretch" gap={3} data-testid="feedback-panel" onKeyDown={keepKeysHere}>
      {canEdit && (
        <VStack align="stretch" gap={2}>
          {own && !isPendingEntry(own) && (
            <HStack gap={1.5} textStyle="caption" color="fg.muted" data-testid="feedback-own-label">
              <VerdictIcon verdict={own.verdict} />
              <Text fontWeight="medium" color="fg">
                You
              </Text>
              <Text>{formatTimeAgo(own.updatedAt) ?? ""}</Text>
            </HStack>
          )}
          <Textarea
            ref={commentRef}
            size="sm"
            rows={3}
            value={typed ?? own?.comment ?? ""}
            maxLength={COMMENT_MAX_LENGTH}
            // What was sent is what the server gets: typing more would close with the old text.
            readOnly={isSaving}
            placeholder="Add a comment (optional)"
            aria-label="Comment on this output"
            onChange={(event) => {
              setTyped(event.target.value);
              if (draftRef) draftRef.current = event.target.value;
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !isSaving) {
                event.preventDefault();
                void save();
              }
            }}
          />
          <HStack justify="space-between">
            <Button
              size="xs"
              variant="ghost"
              disabled={!own || isPendingEntry(own)}
              onClick={onRemove}
            >
              Remove
            </Button>
            <Button size="xs" colorPalette="blue" disabled={isSaving} onClick={() => void save()}>
              Save
            </Button>
          </HStack>
        </VStack>
      )}
      {colleagues.length > 0 && (
        <VStack align="stretch" gap={2}>
          {colleagues.map((entry) => (
            <ColleagueVerdict key={entry.id} entry={entry} />
          ))}
        </VStack>
      )}
      {!canEdit && own && <ColleagueVerdict entry={own} />}
    </VStack>
  );
}
