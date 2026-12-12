import { Popover } from "@langwatch/design-system/popover";
import { Button, HStack } from "@langwatch/design-system/primitives";
import { useRef, useState } from "react";
import { LuThumbsDown, LuThumbsUp } from "react-icons/lu";

import { type FeedbackEntry, ownFeedbackOf } from "../../../model/result-feedback.ts";
import { FeedbackPanel } from "./feedback-panel.tsx";
import { useReportClosed } from "./use-report-closed.ts";

type Verdict = FeedbackEntry["verdict"];

export type FeedbackThumbsProps = {
  /** What this cell's id is called in test ids. */
  targetId: string;
  /** Every verdict on this cell. */
  entries: readonly FeedbackEntry[];
  /** Resolving to false means the server refused, and the comment box stays open. */
  onRate: (input: { verdict: Verdict; comment: string | undefined }) => void | Promise<boolean>;
  onRemove: (entry: FeedbackEntry) => void;
  /** Tells the cell a popover is open, so Escape closes the popover and not the cell. */
  onOpenChange?: (isOpen: boolean) => void;
};

/**
 * The two thumbs in a cell's action bar. A thumb saves at once and opens the comment popover;
 * pressing the active thumb opens it again and never deletes anything.
 */
export function FeedbackThumbs({
  targetId,
  entries,
  onRate,
  onRemove,
  onOpenChange,
}: FeedbackThumbsProps) {
  const [isOpen, setIsOpen] = useState(false);
  const thumbs = useRef<Record<Verdict, HTMLButtonElement | null>>({ up: null, down: null });
  const commentRef = useRef<HTMLTextAreaElement | null>(null);
  // The thumb last pressed, for a save that lands before the saved verdict is listed.
  const pressed = useRef<Verdict>("up");
  const own = ownFeedbackOf(entries);
  useReportClosed({ isOpen, onOpenChange });

  const setOpen = (open: boolean) => {
    setIsOpen(open);
    onOpenChange?.(open);
  };
  const close = () => {
    setOpen(false);
    thumbs.current[own?.verdict ?? "up"]?.focus();
  };
  const press = (verdict: Verdict) => {
    pressed.current = verdict;
    if (own?.verdict !== verdict) onRate({ verdict, comment: own?.comment ?? undefined });
    setOpen(true);
  };

  const thumb = (verdict: Verdict) => {
    const isActive = own?.verdict === verdict;
    const label = verdict === "up" ? "Thumbs up" : "Thumbs down";
    return (
      <Button
        ref={(node) => {
          thumbs.current[verdict] = node;
        }}
        size="xs"
        variant="ghost"
        aria-pressed={isActive}
        aria-label={`${label}: rate this output`}
        title={isActive ? `${label}, your feedback` : `Rate this output: ${label.toLowerCase()}`}
        color={isActive ? "blue.fg" : undefined}
        _hover={{ bg: "bg.emphasized" }}
        onClick={(event) => {
          event.stopPropagation();
          press(verdict);
        }}
        data-testid={`feedback-${verdict}-${targetId}`}
      >
        {verdict === "up" ? <LuThumbsUp /> : <LuThumbsDown />}
      </Button>
    );
  };

  return (
    <Popover.Root
      open={isOpen}
      onOpenChange={({ open }) => (open ? setOpen(true) : close())}
      positioning={{ placement: "bottom-end" }}
      lazyMount
      unmountOnExit
      initialFocusEl={() => commentRef.current}
    >
      <Popover.Anchor asChild>
        <HStack gap={0.5}>
          {thumb("up")}
          {thumb("down")}
        </HStack>
      </Popover.Anchor>
      <Popover.Content width="360px" maxWidth="calc(100vw - 32px)">
        <Popover.Body maxHeight="min(60vh, 420px)" overflowY="auto">
          <FeedbackPanel
            entries={entries}
            canEdit
            commentRef={commentRef}
            onSave={async (comment) => {
              const isKept = await onRate({ verdict: own?.verdict ?? pressed.current, comment });
              if (isKept !== false) close();
            }}
            onRemove={() => {
              if (own) onRemove(own);
              close();
            }}
          />
        </Popover.Body>
      </Popover.Content>
    </Popover.Root>
  );
}
