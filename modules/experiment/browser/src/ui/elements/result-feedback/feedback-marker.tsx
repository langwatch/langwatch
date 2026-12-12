import { Popover } from "@langwatch/design-system/popover";
import { Button, HStack, Text } from "@langwatch/design-system/primitives";
import { useEffect, useState } from "react";
import { LuMessageSquare, LuThumbsDown, LuThumbsUp } from "react-icons/lu";

import {
  type FeedbackEntry,
  ownFeedbackOf,
  summariseFeedback,
} from "../../../model/result-feedback.ts";
import { FeedbackPanel } from "./feedback-panel.tsx";
import { useReportClosed } from "./use-report-closed.ts";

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
}: {
  targetId: string;
  entries: readonly FeedbackEntry[];
  mayRate: boolean;
  onRate: (input: {
    verdict: FeedbackEntry["verdict"];
    comment: string | undefined;
  }) => void | Promise<boolean>;
  onRemove: (entry: FeedbackEntry) => void;
  onOpenChange?: (isOpen: boolean) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const isGone = entries.length === 0;
  // A marker that empties while open closes with its last entry.
  const isShown = isOpen && !isGone;
  useReportClosed({ isOpen: isShown, onOpenChange });
  useEffect(() => {
    if (isGone) setIsOpen(false);
  }, [isGone]);
  if (isGone) return null;
  const { up, down, hasComment } = summariseFeedback(entries);
  const own = ownFeedbackOf(entries);
  const setOpen = (open: boolean) => {
    setIsOpen(open);
    onOpenChange?.(open);
  };

  return (
    <Popover.Root
      open={isShown}
      onOpenChange={({ open }) => setOpen(open)}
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
      <Popover.Content width="360px" maxWidth="calc(100vw - 32px)">
        <Popover.Body maxHeight="min(60vh, 420px)" overflowY="auto">
          <FeedbackPanel
            entries={entries}
            canEdit={mayRate && own !== undefined}
            onSave={async (comment) => {
              const isKept = own ? await onRate({ verdict: own.verdict, comment }) : true;
              if (isKept !== false) setOpen(false);
            }}
            onRemove={() => {
              if (own) onRemove(own);
              setOpen(false);
            }}
          />
        </Popover.Body>
      </Popover.Content>
    </Popover.Root>
  );
}
