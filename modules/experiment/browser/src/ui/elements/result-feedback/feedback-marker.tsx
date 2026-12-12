import { Popover } from "@langwatch/design-system/popover";
import { Button, HStack, Text } from "@langwatch/design-system/primitives";
import { useRef } from "react";
import { LuMessageSquare, LuThumbsDown, LuThumbsUp } from "react-icons/lu";

import {
  type FeedbackActions,
  type FeedbackEntry,
  ownFeedbackOf,
  summariseFeedback,
} from "../../../model/result-feedback.ts";
import { FeedbackPanel } from "./feedback-panel.tsx";
import { FeedbackPopoverContent, useReportedOpen } from "./feedback-popover-shell.tsx";

/** How the marker reads aloud: "Feedback: 1 up, 2 down, with comments". */
const markerLabelOf = (entries: readonly FeedbackEntry[]): string => {
  const { up, down, hasComment } = summariseFeedback(entries);
  const counts = [up > 0 ? `${up} up` : "", down > 0 ? `${down} down` : ""].filter(Boolean);
  return `Feedback: ${counts.join(", ")}${hasComment ? ", with comments" : ""}`;
};

/**
 * What people said, beside the evaluator chips: thumb counts and a comment icon. It shows only
 * when the cell has feedback, and opens read-only when the reader may not rate.
 */
export function FeedbackMarker({
  targetId,
  entries,
  mayRate,
  onRate,
  onRemove,
  onOpenChange,
}: FeedbackActions & {
  targetId: string;
  entries: readonly FeedbackEntry[];
  mayRate: boolean;
}) {
  const draftRef = useRef<string | null>(null);
  const isGone = entries.length === 0;
  // A marker that empties while open closes with its last entry.
  const { isOpen: isShown, setOpen } = useReportedOpen({ onOpenChange, isHidden: isGone });
  if (isGone) return null;
  const { up, down, hasComment } = summariseFeedback(entries);
  const own = ownFeedbackOf(entries);
  // Dismissed with a typed comment: it is saved, never dropped.
  const close = () => {
    draftRef.current = null;
    setOpen(false);
  };
  const dismiss = () => {
    const draft = draftRef.current;
    draftRef.current = null;
    const isChanged = draft !== null && draft.trim() !== (own?.comment ?? "").trim();
    if (own && mayRate && isChanged) {
      void onRate({ verdict: own.verdict, comment: draft });
    }
    close();
  };

  return (
    <Popover.Root
      open={isShown}
      onOpenChange={({ open }) => {
        if (!open) return dismiss();
        draftRef.current = null;
        setOpen(true);
      }}
      positioning={{ placement: "bottom-start" }}
      lazyMount
      unmountOnExit
    >
      <Popover.Trigger asChild>
        <Button
          size="2xs"
          variant="ghost"
          alignSelf="flex-start"
          color="fg.muted"
          aria-label={markerLabelOf(entries)}
          onClick={(event) => event.stopPropagation()}
          data-feedback-control
          data-testid={`feedback-marker-${targetId}`}
        >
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
