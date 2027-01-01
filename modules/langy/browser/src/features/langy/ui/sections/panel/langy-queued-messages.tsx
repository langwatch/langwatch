import { Box, Button, HStack, IconButton, Text, VStack } from "@langwatch/design-system/primitives";
import { withImageChipsAsNames } from "@langwatch/langy-contract";
import { Pencil, X } from "lucide-react";
import { useEffect } from "react";

import { useLangyStore } from "../../../../../behavior/langy.store.ts";
import { LangyCopyButton } from "../../../../../ui/elements/langy-copy-button.tsx";
import { useLangyComposerImages } from "../../../../composer/behavior/langy-composer-images.store.ts";
import {
  discardQueuedMessage,
  type LangyQueuedMessage,
  useLangyMessageQueue,
} from "../../../../composer/behavior/langy-message-queue.store.ts";
import { langyDraftWithQueued } from "../../../../composer/model/langy-follow-up.ts";
import { LangyImageThumb } from "../../../../composer/ui/elements/langy-image-thumb.tsx";

/** Edit puts the message back in the composer, ahead of anything typed there, with its images. */
function editQueued(id: string): void {
  const message = useLangyMessageQueue.getState().takeOne(id);
  if (!message) return;
  const store = useLangyStore.getState();
  store.setDraft(langyDraftWithQueued({ queued: message.text, draft: store.draft }));
  useLangyComposerImages.getState().restore(message.images);
  store.requestComposerFocus();
}

function removeQueued(id: string): void {
  const message = useLangyMessageQueue.getState().takeOne(id);
  if (message) discardQueuedMessage(message);
}

/** Edit and Remove for a message still queued in the chat on screen. */
function QueuedActions({ message }: { message: LangyQueuedMessage }) {
  return (
    <>
      <Text textStyle="2xs" color="fg.subtle" fontWeight="medium" marginRight={1}>
        Queued
      </Text>
      {/* A click is an answer Langy already has, so there is nothing to edit or take back. */}
      {message.selection ? null : (
        <>
          <IconButton
            aria-label="Edit queued message"
            size="2xs"
            variant="ghost"
            color="fg.muted"
            onClick={() => editQueued(message.id)}
          >
            <Pencil size={12} />
          </IconButton>
          <IconButton
            aria-label="Remove queued message"
            size="2xs"
            variant="ghost"
            color="fg.muted"
            onClick={() => removeQueued(message.id)}
          >
            <X size={13} />
          </IconButton>
        </>
      )}
    </>
  );
}

/** A queued message; one from a chat left behind has no Edit, so it never becomes a draft here. */
function QueuedBubble({
  message,
  fromLeftChat = false,
}: {
  message: LangyQueuedMessage;
  fromLeftChat?: boolean;
}) {
  return (
    <VStack
      align="flex-end"
      gap={1}
      alignSelf="flex-end"
      maxWidth="85%"
      data-testid={fromLeftChat ? "langy-unsent-message" : "langy-queued-message"}
    >
      {/* As tall as the 2xs Edit and Remove, so a message turning not sent keeps its place. */}
      <HStack gap={0.5} minHeight={6}>
        {fromLeftChat ? (
          <Text textStyle="2xs" color="fg.subtle" fontWeight="medium">
            Not sent
          </Text>
        ) : (
          <QueuedActions message={message} />
        )}
      </HStack>
      {message.images.length > 0 ? (
        <HStack gap={2} flexWrap="wrap" justify="flex-end">
          {message.images.map((image) => (
            <LangyImageThumb
              key={image.key}
              name={image.fileName}
              src={image.previewUrl}
              status="ready"
            />
          ))}
        </HStack>
      ) : null}
      <Box
        paddingX={3}
        paddingY={2}
        background="langy.userBubbleBg"
        color="fg.muted"
        borderWidth="1px"
        borderStyle="dashed"
        borderColor="langy.userBubbleBorder"
        borderRadius="15px"
        borderBottomRightRadius="5px"
        textStyle="sm"
        lineHeight="1.5"
        whiteSpace="pre-wrap"
      >
        {withImageChipsAsNames(message.text)}
      </Box>
    </VStack>
  );
}

/** A click was recorded as it was made, so it is never called unsent. */
function unsentNotice(queued: readonly LangyQueuedMessage[]): string {
  if (queued.some((message) => message.selection)) {
    return "The last turn didn't finish. Your answer is saved, so tell Langy if you changed your mind.";
  }
  return `The last turn didn't finish, so ${queued.length === 1 ? "this wasn't" : "these weren't"} sent.`;
}

/**
 * Words of a chat left before its first message failed: shown once wherever the person is, to copy
 * out, never sent or edited into this chat. Spec: specs/langy/team-conversation.feature
 */
function LangyUnsentFromLeftChat() {
  const unsent = useLangyMessageQueue((s) => s.unsent);
  // The panel stays mounted when closed, so only an open panel puts the notice on screen.
  const isOpen = useLangyStore((s) => s.isOpen);
  // Only words whose notice was on screen may go when the chat is left; a Stop shows none.
  useEffect(() => {
    if (isOpen && unsent.length > 0) useLangyMessageQueue.getState().markUnsentShown();
  }, [isOpen, unsent]);
  if (unsent.length === 0) return null;
  const one = unsent.length === 1;
  return (
    <VStack align="stretch" gap={2.5}>
      {unsent.map((message) => (
        <QueuedBubble key={message.id} message={message} fromLeftChat />
      ))}
      <HStack alignSelf="flex-end" gap={2}>
        <Text as="output" textStyle="xs" color="fg.muted">
          {one
            ? "This wasn't sent: you left its chat before it went out."
            : "These weren't sent: you left their chat before they went out."}
        </Text>
        <LangyCopyButton
          value={unsent.map((message) => withImageChipsAsNames(message.text)).join("\n\n")}
          label={one ? "The unsent message" : "The unsent messages"}
        />
        <IconButton
          aria-label={one ? "Dismiss the unsent message" : "Dismiss the unsent messages"}
          size="xs"
          variant="ghost"
          onClick={() => useLangyMessageQueue.getState().dismissUnsent()}
        >
          <X size={12} />
        </IconButton>
      </HStack>
    </VStack>
  );
}

/**
 * The messages sent while Langy works, at the end of the thread until the turn ends. After a
 * failed or stopped turn they wait for Send now, and can be copied out as they read.
 * Spec: specs/langy-queue-while-busy.feature
 */
export function LangyQueuedMessages({
  live = true,
  paused,
  canSendNow = true,
  onSendNow,
}: {
  /** Off while the scrubber shows the past, where nothing is queued. */
  live?: boolean;
  paused: boolean;
  /** Off while a new chat's first message waits to learn whether it starts as team. */
  canSendNow?: boolean;
  onSendNow: () => void;
}) {
  const conversationId = useLangyStore((s) => s.activeConversationId);
  const all = useLangyMessageQueue((s) => s.messages);
  const queued = all.filter((message) => message.conversationId === conversationId);
  const isOpen = useLangyStore((s) => s.isOpen);
  const noticeShown = isOpen && live && paused && queued.length > 0;
  // The held queue's notice counts as shown once on screen, so leaving its chat may drop it.
  useEffect(() => {
    if (noticeShown) useLangyMessageQueue.getState().markQueuedShown(conversationId);
  }, [noticeShown, conversationId, all]);
  if (!live) return null;
  if (queued.length === 0) return <LangyUnsentFromLeftChat />;
  return (
    <VStack align="stretch" gap={2.5}>
      <LangyUnsentFromLeftChat />
      {queued.map((message) => (
        <QueuedBubble key={message.id} message={message} />
      ))}
      {paused ? (
        <HStack alignSelf="flex-end" gap={2}>
          <Text textStyle="xs" color="fg.muted">
            {unsentNotice(queued)}
          </Text>
          <LangyCopyButton
            value={queued.map((message) => withImageChipsAsNames(message.text)).join("\n\n")}
            label={queued.length === 1 ? "The queued message" : "The queued messages"}
          />
          <Button size="xs" colorPalette="orange" disabled={!canSendNow} onClick={onSendNow}>
            Send now
          </Button>
        </HStack>
      ) : null}
    </VStack>
  );
}
