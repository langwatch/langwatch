import { Popover } from "@langwatch/design-system/popover";
import { Button, HStack, Text } from "@langwatch/design-system/primitives";
import { LuMessageSquare, LuThumbsDown, LuThumbsUp, LuUsers } from "react-icons/lu";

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
  const { up, down, hasComment } = summariseFeedback(entries);
  const counts = [up > 0 ? `${up} up` : "", down > 0 ? `${down} down` : ""].filter(Boolean);
  return `Feedback: ${counts.join(", ")}${hasComment ? ", with comments" : ""}`;
};

/** Thumb counts and a comment icon; beside the thumbs, which carry the counts, one icon. */
const MarkerFace = ({
  entries,
  isBesideThumbs,
}: {
  entries: readonly FeedbackEntry[];
  isBesideThumbs: boolean;
}) => {
  const { up, down, hasComment } = summariseFeedback(entries);
  if (isBesideThumbs) return hasComment ? <LuMessageSquare /> : <LuUsers />;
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
  mayRate,
  isBesideThumbs = false,
  onRate,
  onRemove,
  onOpenChange,
}: FeedbackActions & {
  targetId: string;
  entries: readonly FeedbackEntry[];
  mayRate: boolean;
  /** The thumbs are drawn next to it. */
  isBesideThumbs?: boolean;
}) {
  const own = ownFeedbackOf(entries);
  const {
    draftRef,
    dismiss: saveDraft,
    discard,
  } = useFeedbackDraft({
    own,
    verdictOf: () => own?.verdict,
    canSave: mayRate,
    onRate,
  });
  const isGone = isBesideThumbs
    ? entries.every((entry) => entry.isOwn && !entry.comment)
    : entries.length === 0;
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
          draftRef={draftRef}
          canEdit={mayRate && own !== undefined}
          onSave={async (comment) => {
            const isKept = own ? await onRate({ verdict: own.verdict, comment }) : true;
            if (isKept !== false) close();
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
