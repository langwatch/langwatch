/**
 * The row every card ends with, whatever Langy wrote above it: Comment, Postpone and Done. A
 * comment opens a box under the row and goes to Langy as the person; an archived card offers
 * Restore where Done was.
 */

import { Menu } from "@langwatch/design-system/menu";
import { Button, HStack, Textarea, VStack } from "@langwatch/design-system/primitives";
import {
  INSIGHT_COMMENT_MAX,
  INSIGHT_POSTPONE_DAYS,
  type InsightFolder,
  type PostponeInsightInput,
} from "@langwatch/insight-contract";
import { Check, ChevronDown, Clock3, MessageCircle, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

type PostponeDays = PostponeInsightInput["days"];

const POSTPONE_WORDS: Record<PostponeDays, string> = {
  1: "Until tomorrow",
  3: "For 3 days",
  7: "For a week",
};

const NO_LANGY_ACCESS = "You need access to Langy to do this";

export function InsightCardControls({
  folder,
  canComment,
  isCommenting,
  onComment,
  onPostpone,
  onDone,
  onRestore,
}: {
  folder: InsightFolder;
  /** False for a member who may read the insight but not talk to Langy. */
  canComment: boolean;
  isCommenting: boolean;
  /** Sends the text; `onSent` closes the box once Langy has it. */
  onComment: (input: { text: string; onSent: () => void }) => void;
  onPostpone: (days: PostponeDays) => void;
  onDone: () => void;
  onRestore: () => void;
}) {
  const [commentOpen, setCommentOpen] = useState(false);
  const [text, setText] = useState("");
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const archived = folder === "archived";
  const closeComment = () => {
    setCommentOpen(false);
    setText("");
  };

  useEffect(() => {
    if (commentOpen) commentRef.current?.focus();
  }, [commentOpen]);

  return (
    <VStack align="stretch" gap={0} marginTop={3}>
      <HStack gap={1} marginLeft={-1.5}>
        <Button
          size="xs"
          variant="ghost"
          color="fg.muted"
          aria-expanded={commentOpen}
          disabled={!canComment}
          title={canComment ? undefined : NO_LANGY_ACCESS}
          onClick={() => setCommentOpen((open) => !open)}
        >
          <MessageCircle size={13} aria-hidden />
          Comment
        </Button>
        {!archived && (
          <Menu.Root positioning={{ placement: "bottom-start", gutter: 4 }}>
            <Menu.Trigger asChild>
              <Button size="xs" variant="ghost" color="fg.muted">
                <Clock3 size={13} aria-hidden />
                Postpone
                <ChevronDown size={12} aria-hidden />
              </Button>
            </Menu.Trigger>
            <Menu.Content minWidth="160px">
              {INSIGHT_POSTPONE_DAYS.map((days) => (
                <Menu.Item key={days} value={String(days)} onClick={() => onPostpone(days)}>
                  {POSTPONE_WORDS[days]}
                </Menu.Item>
              ))}
            </Menu.Content>
          </Menu.Root>
        )}
        {archived ? (
          <Button size="xs" variant="ghost" color="fg.muted" onClick={onRestore}>
            <RotateCcw size={13} aria-hidden />
            Restore
          </Button>
        ) : (
          <Button size="xs" variant="ghost" color="fg.muted" onClick={onDone}>
            <Check size={13} aria-hidden />
            Done
          </Button>
        )}
      </HStack>

      {commentOpen && (
        <VStack align="stretch" gap={2} marginTop={2} maxWidth="640px">
          <Textarea
            aria-label="Comment to Langy"
            placeholder="Tell Langy what you think, or what to do next"
            size="sm"
            rows={3}
            ref={commentRef}
            maxLength={INSIGHT_COMMENT_MAX}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <HStack gap={2}>
            <Button
              size="xs"
              colorPalette="accent"
              disabled={text.trim() === ""}
              loading={isCommenting}
              onClick={() => onComment({ text, onSent: closeComment })}
            >
              Send to Langy
            </Button>
            <Button size="xs" variant="ghost" onClick={closeComment}>
              Cancel
            </Button>
          </HStack>
        </VStack>
      )}
    </VStack>
  );
}
