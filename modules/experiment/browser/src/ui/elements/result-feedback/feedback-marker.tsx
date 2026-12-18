import { Popover } from "@langwatch/design-system/popover";
import { Button, HStack, Text } from "@langwatch/design-system/primitives";
import { useState } from "react";
import { LuMessageSquare, LuTag, LuThumbsDown, LuThumbsUp, LuUsers } from "react-icons/lu";

import {
  type FeedbackActions,
  type FeedbackEntry,
  ownFeedbackOf,
  summariseFeedback,
} from "../../../model/result-feedback.ts";
import { FeedbackPanel } from "./feedback-panel.tsx";
import {
  FEEDBACK_POSITIONING,
  FeedbackPopoverContent,
  useReportedOpen,
} from "./feedback-popover-shell.tsx";
import { useFeedbackDraft } from "./use-feedback-draft.ts";

/** How the marker reads aloud: "Feedback: 1 up, 2 down, with comments". */
const markerLabelOf = (entries: readonly FeedbackEntry[]): string => {
  const { up, down, hasComment, categories } = summariseFeedback(entries);
  const counts = [up > 0 ? `${up} up` : "", down > 0 ? `${down} down` : ""].filter(Boolean);
  const named = categories.length > 0 ? `, category ${categories.join(", ")}` : "";
  return `Feedback: ${counts.join(", ")}${hasComment ? ", with comments" : ""}${named}`;
};

/** The category as a short tag; with several, how many there are. */
const CategoryTag = ({ categories }: { categories: readonly string[] }) => (
  <HStack gap={0.5} maxWidth="96px" data-testid="feedback-marker-category">
    <LuTag aria-hidden />
    <Text textStyle="micro" truncate>
      {categories.length === 1 ? categories[0] : categories.length}
    </Text>
  </HStack>
);

/** Thumb counts and a comment icon; beside the thumbs, which carry the counts, one icon. */
const MarkerFace = ({
  entries,
  isBesideThumbs,
}: {
  entries: readonly FeedbackEntry[];
  isBesideThumbs: boolean;
}) => {
  const { up, down, hasComment, categories } = summariseFeedback(entries);
  if (isBesideThumbs) {
    const hasCategory = categories.length > 0;
    const Fallback = hasComment ? LuMessageSquare : LuUsers;
    return (
      <HStack gap={1}>
        {hasCategory ? <CategoryTag categories={categories} /> : <Fallback />}
        {hasCategory && hasComment && <LuMessageSquare />}
      </HStack>
    );
  }
  return (
    <HStack gap={1}>
      {up > 0 && (
        <HStack gap={0.5}>
          <LuThumbsUp />
          <Text textStyle="micro">{up}</Text>
        </HStack>
      )}
      {down > 0 && (
        <HStack gap={0.5}>
          <LuThumbsDown />
          <Text textStyle="micro">{down}</Text>
        </HStack>
      )}
      {categories.length > 0 && <CategoryTag categories={categories} />}
      {hasComment && <LuMessageSquare />}
    </HStack>
  );
};

/**
 * What people said, beside the evaluator chips. It shows only when there is something to read,
 * and opens read-only when the reader may not rate. Beside the thumbs, the reader's own verdict
 * without a comment is already said by the lit thumb, so the marker stays away.
 */
export function FeedbackMarker({
  targetId,
  entries,
  categories,
  mayRate,
  isBesideThumbs = false,
  onRate,
  onRemove,
  onOpenChange,
}: FeedbackActions & {
  targetId: string;
  entries: readonly FeedbackEntry[];
  /** Categories already used in the experiment, offered while typing one. */
  categories?: readonly string[];
  mayRate: boolean;
  /** The thumbs are drawn next to it. */
  isBesideThumbs?: boolean;
}) {
  const own = ownFeedbackOf(entries);
  const {
    draftRef,
    categoryDraftRef,
    dismiss: saveDraft,
    discard,
  } = useFeedbackDraft({
    own,
    verdictOf: () => own?.verdict,
    canSave: mayRate,
    onRate,
  });
  // A save in flight keeps its editor, so a refused clear is not typed again from nothing.
  const [isSettling, setIsSettling] = useState(false);
  const isEmpty = isBesideThumbs
    ? entries.every((entry) => entry.isOwn && !entry.comment && !entry.category)
    : entries.length === 0;
  const isGone = isEmpty && !isSettling;
  // A marker that empties while open closes with its last entry.
  const { isOpen: isShown, setOpen } = useReportedOpen({ onOpenChange, isHidden: isGone });
  if (isGone) return null;
  const close = () => {
    discard();
    setOpen(false);
  };
  const dismiss = () => {
    saveDraft();
    close();
  };

  return (
    <Popover.Root
      open={isShown}
      onOpenChange={({ open }) => {
        if (!open) return dismiss();
        discard();
        setOpen(true);
      }}
      positioning={FEEDBACK_POSITIONING}
      lazyMount
      unmountOnExit
    >
      <Popover.Trigger asChild>
        <Button
          size="2xs"
          variant="ghost"
          color="fg.muted"
          aria-label={markerLabelOf(entries)}
          title="See who rated and what they wrote"
          onClick={(event) => event.stopPropagation()}
          data-feedback-control
          data-testid={`feedback-marker-${targetId}`}
        >
          <MarkerFace entries={entries} isBesideThumbs={isBesideThumbs} />
        </Button>
      </Popover.Trigger>
      <FeedbackPopoverContent>
        <FeedbackPanel
          entries={entries}
          categories={categories}
          draftRef={draftRef}
          categoryDraftRef={categoryDraftRef}
          canEdit={mayRate && own !== undefined}
          onSave={async ({ comment, category }) => {
            setIsSettling(true);
            try {
              const isKept = own ? await onRate({ verdict: own.verdict, comment, category }) : true;
              if (isKept !== false) close();
            } finally {
              setIsSettling(false);
            }
          }}
          onRemove={() => {
            if (own) onRemove(own);
            close();
          }}
        />
      </FeedbackPopoverContent>
    </Popover.Root>
  );
}
