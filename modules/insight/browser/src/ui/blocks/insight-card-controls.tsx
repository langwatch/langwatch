/**
 * The row every card ends with, right-aligned as a feed card's: Comment and Postpone as icons,
 * then Done. A comment opens a box under the row and goes to Langy as the person; an archived
 * card offers Restore where Done was.
 */

import { Menu } from "@langwatch/design-system/menu";
import { Button, HStack, IconButton, Textarea, VStack } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { TriggerAnchor } from "@langwatch/design-system/trigger-anchor";
import {
  INSIGHT_COMMENT_MAX,
  INSIGHT_POSTPONE_DAYS,
  type InsightFolder,
  type PostponeInsightInput,
} from "@langwatch/insight-contract";
import { Check, Clock3, MessageCircle, RotateCcw } from "lucide-react";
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
      <HStack gap={1} justify="flex-end" marginRight={-1.5}>
        <Tooltip content="Comment" disabled={!canComment}>
          <IconButton
            size="sm"
            variant="ghost"
            color="fg.muted"
            aria-label="Comment"
            aria-expanded={commentOpen}
            disabled={!canComment}
            title={canComment ? undefined : NO_LANGY_ACCESS}
            onClick={() => setCommentOpen((open) => !open)}
          >
            <MessageCircle size={17} aria-hidden />
          </IconButton>
        </Tooltip>
        {!archived && (
          <Menu.Root positioning={{ placement: "bottom-end", gutter: 4 }}>
            {/* TriggerAnchor gives Tooltip and Menu.Trigger a node each: both clone their `id`. */}
            <Tooltip content="Postpone">
              <TriggerAnchor>
                <Menu.Trigger asChild>
                  <IconButton size="sm" variant="ghost" color="fg.muted" aria-label="Postpone">
                    <Clock3 size={17} aria-hidden />
                  </IconButton>
                </Menu.Trigger>
              </TriggerAnchor>
            </Tooltip>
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
          <Tooltip content="Restore">
            <Button
              size="sm"
              variant="ghost"
              color="fg.muted"
              aria-label="Restore"
              onClick={onRestore}
            >
              <RotateCcw size={16} aria-hidden />
              Restore
            </Button>
          </Tooltip>
        ) : (
          <Tooltip content="Done">
            <Button size="sm" variant="ghost" color="fg.muted" aria-label="Done" onClick={onDone}>
              <Check size={17} aria-hidden />
              Done
            </Button>
          </Tooltip>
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
