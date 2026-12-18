/**
 * The row every card ends with, right-aligned as a feed card's: Comment and Postpone as icons
 * named by tooltips, then Done in words. A comment opens a box under the row and goes to Langy
 * as the person; an archived card offers Restore where Done was.
 */

import { Menu } from "@langwatch/design-system/menu";
import { Button, HStack, IconButton, VStack } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { TriggerAnchor } from "@langwatch/design-system/trigger-anchor";
import {
  INSIGHT_POSTPONE_DAYS,
  type InsightFolder,
  type PostponeInsightInput,
} from "@langwatch/insight-contract";
import { Check, Clock3, MessageCircle, RotateCcw } from "lucide-react";
import { type Ref, useState } from "react";

import { useInsightReturnFocus } from "../../behavior/use-insight-return-focus.ts";
import { InsightCommentComposer } from "./insight-comment-composer.tsx";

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
  const archived = folder === "archived";
  const comment = useInsightReturnFocus<HTMLButtonElement>({ open: commentOpen });
  const closeComment = () => {
    comment.returnFocus();
    setCommentOpen(false);
    setText("");
  };

  return (
    <VStack align="stretch" gap={0} marginTop={3}>
      <HStack gap={1} justify="flex-end" marginRight={-1.5}>
        <CommentButton
          ref={comment.targetRef}
          open={commentOpen}
          canComment={canComment}
          isSending={isCommenting}
          onToggle={() => setCommentOpen((open) => !open)}
        />
        {!archived && <PostponeMenu onPostpone={onPostpone} />}
        {archived ? <RestoreButton onRestore={onRestore} /> : <DoneButton onDone={onDone} />}
      </HStack>

      {commentOpen && (
        <InsightCommentComposer
          text={text}
          isSending={isCommenting}
          onChange={setText}
          onSend={() => onComment({ text, onSent: closeComment })}
          onCancel={closeComment}
        />
      )}
    </VStack>
  );
}

function CommentButton({
  ref,
  open,
  canComment,
  isSending,
  onToggle,
}: {
  ref: Ref<HTMLButtonElement>;
  open: boolean;
  canComment: boolean;
  /** An open box holds a comment Langy does not have yet; once closed, focus can come back here. */
  isSending: boolean;
  onToggle: () => void;
}) {
  return (
    <Tooltip content="Comment" disabled={!canComment}>
      <IconButton
        ref={ref}
        size="sm"
        variant="ghost"
        color="fg.muted"
        aria-label="Comment"
        aria-expanded={open}
        disabled={!canComment || (open && isSending)}
        title={canComment ? undefined : NO_LANGY_ACCESS}
        onClick={onToggle}
      >
        <MessageCircle size={17} aria-hidden />
      </IconButton>
    </Tooltip>
  );
}

function PostponeMenu({ onPostpone }: { onPostpone: (days: PostponeDays) => void }) {
  return (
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
  );
}

function RestoreButton({ onRestore }: { onRestore: () => void }) {
  return (
    <Button size="sm" variant="ghost" color="fg.muted" onClick={onRestore}>
      <RotateCcw size={17} aria-hidden />
      Restore
    </Button>
  );
}

function DoneButton({ onDone }: { onDone: () => void }) {
  return (
    <Button size="sm" variant="ghost" color="fg.muted" onClick={onDone}>
      <Check size={17} aria-hidden />
      Done
    </Button>
  );
}
