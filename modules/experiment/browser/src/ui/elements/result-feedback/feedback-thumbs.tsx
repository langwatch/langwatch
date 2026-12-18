import { Popover } from "@langwatch/design-system/popover";
import { Button, HStack, Text } from "@langwatch/design-system/primitives";
import { useRef } from "react";
import { LuThumbsDown, LuThumbsUp } from "react-icons/lu";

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
import { useFocusReturn } from "./use-focus-return.ts";

type Verdict = FeedbackEntry["verdict"];

export type FeedbackThumbsProps = FeedbackActions & {
  /** What this cell's id is called in test ids. */
  targetId: string;
  /** Every verdict on this cell. */
  entries: readonly FeedbackEntry[];
  /** Categories already used in the experiment, offered while typing one. */
  categories?: readonly string[];
};

const NO_COUNTS: Record<Verdict, number> = { up: 0, down: 0 };

/** Everyone's verdicts once a colleague has rated; one's own alone is already the lit thumb. */
const countsToShow = (entries: readonly FeedbackEntry[]): Record<Verdict, number> =>
  entries.some((entry) => !entry.isOwn) ? summariseFeedback(entries) : NO_COUNTS;

/**
 * The two thumbs beside a cell's evaluator chips, always in sight: a person's verdict next to the
 * evaluators'. A thumb saves at once and opens the comment popover; pressing the active thumb
 * opens it again and never deletes anything. Counts show once a colleague has rated too.
 */
export function FeedbackThumbs({
  targetId,
  entries,
  categories,
  onRate,
  onRemove,
  onOpenChange,
}: FeedbackThumbsProps) {
  const thumbs = useRef<Record<Verdict, HTMLButtonElement | null>>({ up: null, down: null });
  const commentRef = useRef<HTMLTextAreaElement | null>(null);
  // The thumb last pressed, for a save that lands before the saved verdict is listed.
  const pressed = useRef<Verdict>("up");
  // The verdict last sent while its write is open, since the list on screen lags behind it.
  const requested = useRef<Verdict | null>(null);
  // Counts presses, so only the newest write may clear `requested`.
  const writes = useRef(0);
  const own = ownFeedbackOf(entries);
  const counts = countsToShow(entries);
  /** What the person last chose, also while that choice is still being saved. */
  const chosenVerdict = () => requested.current ?? own?.verdict ?? pressed.current;
  const {
    draftRef,
    categoryDraftRef,
    takeDraft,
    takeCategory,
    dismiss: saveDraft,
    discard,
  } = useFeedbackDraft({
    own,
    verdictOf: chosenVerdict,
    canSave: true,
    onRate,
  });
  const { isOpen, setOpen } = useReportedOpen({ onOpenChange });
  const focus = useFocusReturn(() => thumbs.current[chosenVerdict()]);
  const close = () => {
    discard();
    setOpen(false);
    focus.restore();
  };
  // Dismissed by a click away or Escape: a typed comment is saved, never dropped.
  const dismiss = () => {
    saveDraft();
    close();
  };
  const press = (verdict: Verdict) => {
    pressed.current = verdict;
    // A very short click lands before the popover is dismissed, so a typed comment goes along.
    // Without one the comment is left out, and stays as the server has it.
    const comment = takeDraft();
    const category = takeCategory();
    // With no verdict on screen (removed, or another run's output) an open write is not this one.
    const current = own && (requested.current ?? own.verdict);
    if (current !== verdict || comment !== undefined || category !== undefined) {
      requested.current = verdict;
      writes.current += 1;
      const write = writes.current;
      void Promise.resolve(onRate({ verdict, comment, category })).finally(() => {
        if (writes.current === write) requested.current = null;
      });
    }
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
        size="2xs"
        variant="ghost"
        aria-pressed={isActive}
        aria-label={`${label}: rate this output`}
        title={isActive ? `${label}, your feedback` : `Rate this output: ${label.toLowerCase()}`}
        color={isActive ? "blue.fg" : "fg.muted"}
        bg={isActive ? "blue.subtle" : undefined}
        _hover={{ bg: "bg.emphasized" }}
        onClick={(event) => {
          event.stopPropagation();
          press(verdict);
        }}
        data-testid={`feedback-${verdict}-${targetId}`}
      >
        {verdict === "up" ? <LuThumbsUp /> : <LuThumbsDown />}
        {counts[verdict] > 0 && <Text textStyle="micro">{counts[verdict]}</Text>}
      </Button>
    );
  };

  return (
    <Popover.Root
      open={isOpen}
      onOpenChange={({ open }) => (open ? setOpen(true) : dismiss())}
      positioning={FEEDBACK_POSITIONING}
      onFocusOutside={focus.leftByFocus}
      lazyMount
      unmountOnExit
      initialFocusEl={() => commentRef.current}
    >
      <Popover.Anchor asChild>
        <HStack gap={0.5} data-feedback-control>
          {thumb("up")}
          {thumb("down")}
        </HStack>
      </Popover.Anchor>
      <FeedbackPopoverContent>
        <FeedbackPanel
          entries={entries}
          categories={categories}
          canEdit
          commentRef={commentRef}
          draftRef={draftRef}
          categoryDraftRef={categoryDraftRef}
          onSave={async ({ comment, category }) => {
            const isKept = await onRate({ verdict: chosenVerdict(), comment, category });
            if (isKept !== false) close();
          }}
          onRemove={() => {
            requested.current = null;
            if (own) onRemove(own);
            close();
          }}
        />
      </FeedbackPopoverContent>
    </Popover.Root>
  );
}
