import { formatTimeAgo } from "@langwatch/browser-host/format-time-ago";
import { Button, HStack, Input, Text, Textarea, VStack } from "@langwatch/design-system/primitives";
import {
  RESULT_FEEDBACK_CATEGORY_MAX_LENGTH,
  RESULT_FEEDBACK_CATEGORY_REASON,
  resultFeedbackCategorySchema,
} from "@langwatch/experiment-contract";
import { type KeyboardEvent, type MutableRefObject, type RefObject, useId, useState } from "react";
import { LuTag, LuThumbsDown, LuThumbsUp } from "react-icons/lu";

import {
  type FeedbackEntry,
  isPendingEntry,
  ownFeedbackOf,
} from "../../../model/result-feedback.ts";

/** The longest comment the server accepts. */
const COMMENT_MAX_LENGTH = 2000;

const NO_CATEGORIES: readonly string[] = [];

/** How many suggestions show under the category box. */
const SUGGESTIONS_SHOWN = 6;

/** The used categories that fit what is typed, without the one already typed in full. */
function suggestionsFor({
  categories,
  text,
}: {
  categories: readonly string[];
  text: string;
}): string[] {
  const typed = text.trim().toLowerCase();
  return categories
    .filter(
      (category) => category.toLowerCase().includes(typed) && category.toLowerCase() !== typed,
    )
    .slice(0, SUGGESTIONS_SHOWN);
}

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
    {entry.category && (
      <HStack gap={1} textStyle="caption" color="fg.muted" data-testid="feedback-entry-category">
        <LuTag aria-hidden />
        <Text>{entry.category}</Text>
      </HStack>
    )}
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
  categories = NO_CATEGORIES,
  commentRef,
  draftRef,
  categoryDraftRef,
  onSave,
  onRemove,
}: {
  entries: readonly FeedbackEntry[];
  /** Categories already used in the experiment, offered while typing one. */
  categories?: readonly string[];
  canEdit: boolean;
  commentRef?: RefObject<HTMLTextAreaElement | null>;
  /** Kept up to date with what is typed, so a dismissal can still save it. */
  draftRef?: MutableRefObject<string | null>;
  /** Kept up to date with the category typed, like the comment. */
  categoryDraftRef?: MutableRefObject<string | null>;
  /** Resolves once the save is settled; the box stays open, with its text, until then. */
  onSave: (input: {
    comment: string | undefined;
    category: string | undefined;
  }) => void | Promise<void>;
  onRemove: () => void;
}) {
  const own = ownFeedbackOf(entries);
  // Null until the person types, so a saved comment that arrives late is shown and kept.
  const [typed, setTyped] = useState<string | null>(null);
  const [typedCategory, setTypedCategory] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const categoryId = useId();
  const categoryText = typedCategory ?? own?.category ?? "";
  const isCategoryRefused = !resultFeedbackCategorySchema.validate(categoryText);
  const suggestions = suggestionsFor({ categories, text: categoryText });
  const colleagues = entries.filter((entry) => !entry.isOwn);
  const save = async () => {
    if (isCategoryRefused) return;
    setIsSaving(true);
    try {
      await onSave({ comment: typed ?? undefined, category: typedCategory ?? undefined });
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
          <HStack gap={1} textStyle="caption" color="fg.muted" asChild>
            <label htmlFor={categoryId}>
              <LuTag aria-hidden />
              <Text>Category</Text>
            </label>
          </HStack>
          <Input
            id={categoryId}
            size="sm"
            value={categoryText}
            maxLength={RESULT_FEEDBACK_CATEGORY_MAX_LENGTH}
            readOnly={isSaving}
            aria-invalid={isCategoryRefused}
            placeholder="Category (optional), such as wrong tone"
            aria-label="Category of this output"
            autoComplete="off"
            onChange={(event) => {
              setTypedCategory(event.target.value);
              if (categoryDraftRef) categoryDraftRef.current = event.target.value;
            }}
            onKeyDown={(event) => {
              // Enter that confirms an IME candidate is not a submit.
              if (event.key === "Enter" && !event.nativeEvent.isComposing && !isSaving) {
                event.preventDefault();
                void save();
              }
            }}
          />
          {isCategoryRefused && (
            <Text role="alert" textStyle="caption" color="fg.error">
              {RESULT_FEEDBACK_CATEGORY_REASON}
            </Text>
          )}
          {suggestions.length > 0 && (
            <HStack gap={1} flexWrap="wrap" data-testid="feedback-category-suggestions">
              {suggestions.map((category) => (
                <Button
                  key={category}
                  size="2xs"
                  variant="outline"
                  aria-label={`Use category ${category}`}
                  maxWidth="100%"
                  // The save in flight sent the old text, so a pick now would be lost.
                  disabled={isSaving}
                  onClick={() => {
                    setTypedCategory(category);
                    if (categoryDraftRef) categoryDraftRef.current = category;
                  }}
                >
                  <Text truncate>{category}</Text>
                </Button>
              ))}
            </HStack>
          )}
          <HStack justify="space-between">
            <Button
              size="xs"
              variant="ghost"
              disabled={!own || isPendingEntry(own)}
              onClick={onRemove}
            >
              Remove
            </Button>
            <Button
              size="xs"
              colorPalette="blue"
              disabled={isSaving || isCategoryRefused}
              onClick={() => void save()}
            >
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
