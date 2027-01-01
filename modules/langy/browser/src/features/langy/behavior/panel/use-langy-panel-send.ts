import { useUiAnalytics } from "@langwatch/browser-host/analytics";
import { generate } from "@langwatch/ksuid";
import {
  LANGY_CHOICE_SELECTION_PART_TYPE,
  type LangyAskSurface,
  type LangyChoiceSelection,
  langyChoiceSelectionPartSchema,
  langyQuestionAsked,
} from "@langwatch/langy-contract";
import type { UIMessage } from "ai";
import { type RefObject, useCallback, useRef } from "react";

import { useLangyStore } from "../../../../behavior/langy.store.ts";
import {
  imageFileParts,
  imagesAllowSend,
  type LangyDraftImage,
  useLangyComposerImages,
} from "../../../composer/behavior/langy-composer-images.store.ts";
import {
  type LangyQueuedMessage,
  useLangyMessageQueue,
} from "../../../composer/behavior/langy-message-queue.store.ts";
import { langyDraftToRestore } from "../../../composer/model/langy-draft-recovery.ts";
import { langyFollowUpOf } from "../../../composer/model/langy-follow-up.ts";
import { toEngineParts } from "../../model/langy-engine-parts.ts";
import { useLangyDevLog } from "../stores/langy-dev-log.ts";

/** How one send behaves beyond its text. */
export interface LangySendOptions {
  /**
   * Give the text back to the composer if the send fails. False for a message the panel sends on
   * the reader's behalf: they never wrote it, so they must not be left holding it.
   */
  keepOnFailure?: boolean;
  /** Where the member asked it; set only for a question they wrote, which is then counted once. */
  askedFrom?: LangyAskSurface;
  /** The queued messages this send is made of, with their images and the cards they answer. */
  queued?: readonly LangyQueuedMessage[];
  /** Leave the composer's draft alone: a queued follow-up is not what the person is typing. */
  keepDraft?: boolean;
}

/** What a send carries until its turn starts, so a refused send gives it back. */
export interface LangyUnsentMessage {
  /** The person's own words, or null when they wrote none of it. */
  words: string | null;
  /** The clicks on cards it carries, which no composer could hold. */
  clicks: readonly LangyQueuedMessage[];
}

/** Gives a refused send back; `willRetry` says the panel is about to send it again itself. */
export type LangyRestoreUnsent = (options?: { willRetry?: boolean }) => void;

export type LangyPanelSend = (text: string, options?: LangySendOptions) => Promise<void>;

/**
 * Give the user their words back when a send fails: in the composer, or held in the queue when
 * they have typed something new since. A send that never reached a turn id leaves nothing
 * running, so the composer goes back to Send along with the words.
 */
export function useLangyDraftRestore({
  lastSentRef,
}: {
  lastSentRef: RefObject<LangyUnsentMessage | null>;
}): LangyRestoreUnsent {
  const setDraft = useLangyStore((s) => s.setDraft);
  return useCallback(
    ({ willRetry = false } = {}) => {
      const { words: sentText, clicks } = lastSentRef.current ?? { words: null, clicks: [] };
      const text = langyDraftToRestore({
        sentText,
        draft: useLangyStore.getState().draft,
      });
      // A retry carries the clicks again: they come back only once it gives up.
      lastSentRef.current = willRetry && clicks.length > 0 ? { words: null, clicks } : null;
      if (!willRetry) holdClicks(clicks);
      if (text) setDraft(text);
      if (text) useLangyComposerImages.getState().restoreLastSent();
      if (!text && sentText) holdUnsent({ text: sentText });
      useLangyStore.getState().abandonSend();
    },
    [setDraft, lastSentRef],
  );
}

/** Clicks whose send was refused go back in their conversation's queue, held for Send now. */
export function holdClicks(clicks: readonly LangyQueuedMessage[]): void {
  const queue = useLangyMessageQueue.getState();
  for (const click of clicks) {
    queue.enqueue(click);
    queue.hold(click.conversationId);
  }
}

/**
 * The engine's retry sends the failed message again, clicks included, so the ones its failure
 * gave back leave the queue with it. They count as sent again, for a retry that fails too.
 */
export function useLangyRetryWithClicks({
  messages,
  lastSentRef,
  retryEngineTurn,
}: {
  messages: readonly UIMessage[];
  lastSentRef: RefObject<LangyUnsentMessage | null>;
  retryEngineTurn: () => void;
}): () => void {
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  return useCallback(() => {
    const clicks = takeResentClicks(messagesRef.current.findLast(({ role }) => role === "user"));
    if (clicks.length > 0) lastSentRef.current = { words: null, clicks };
    retryEngineTurn();
  }, [lastSentRef, retryEngineTurn]);
}

/** Takes the message's own clicks out of its conversation's queue, and the hold with the last. */
function takeResentClicks(message: UIMessage | undefined): readonly LangyQueuedMessage[] {
  const cards = new Set(
    (message?.parts ?? []).flatMap((part) => {
      const selection = langyChoiceSelectionPartSchema.safeParse(part);
      return selection.success ? [selection.data.blockId] : [];
    }),
  );
  const conversationId = useLangyStore.getState().activeConversationId;
  const queue = useLangyMessageQueue.getState();
  const waiting = queue.messages.filter((each) => each.conversationId === conversationId);
  const clicks = waiting.filter(({ selection }) => selection && cards.has(selection.blockId));
  for (const { id } of clicks) queue.takeOne(id);
  if (clicks.length > 0 && clicks.length === waiting.length) queue.release(conversationId);
  return clicks;
}

/** The cards the queued messages answer, in the order they were clicked. */
function selectionsOf(queued: readonly LangyQueuedMessage[]): LangyChoiceSelection[] {
  return queued.flatMap(({ selection }) => selection ?? []);
}

/** The outbound lane's label for a send: its first 60 characters. */
function sendLabel(text: string): string {
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
}

/** An image still uploading, or one that failed, holds back the person's own send. */
function composerImagesHoldSend({ askedFrom }: Pick<LangySendOptions, "askedFrom">): boolean {
  if (askedFrom !== "composer") return false;
  return !imagesAllowSend(useLangyComposerImages.getState().images);
}

/**
 * What one send carries. A queued follow-up brings its own images; the person's own words carry
 * the composer's images, plus anything still queued in this conversation, ahead of them.
 */
function sendPartsFor({
  text,
  askedFrom,
  queued: given,
}: Pick<LangySendOptions, "askedFrom" | "queued"> & { text: string }) {
  if (given) {
    const { images } = langyFollowUpOf(given);
    useLangyComposerImages.getState().holdAsLastSent(images);
    return { text, images, ...splitQueued(given) };
  }
  if (askedFrom !== "composer") return { text, images: [], words: text, clicks: [] };
  const conversationId = useLangyStore.getState().activeConversationId;
  const queue = useLangyMessageQueue.getState();
  const queued = queue.takeAll(conversationId);
  queue.release(conversationId);
  const own = { text, images: useLangyComposerImages.getState().takeForSend() };
  if (queued.length === 0) return { ...own, words: text, clicks: [] };
  const followUp = langyFollowUpOf([...queued, own]);
  useLangyComposerImages.getState().holdAsLastSent(followUp.images);
  const { words, clicks } = splitQueued(queued);
  return { ...followUp, words: words ? `${words}\n\n${text}` : text, clicks };
}

/** Queued messages split into what the person wrote, null when nothing, and what they clicked. */
function splitQueued(queued: readonly LangyQueuedMessage[]): LangyUnsentMessage {
  const written = queued.filter(({ selection }) => !selection);
  return {
    words: langyFollowUpOf(written).text || null,
    clicks: queued.filter(({ selection }) => !!selection),
  };
}

/**
 * A failed send whose words can't go back in the composer waits in the queue for Send now, in
 * `conversationId` (the open conversation unless named), with `images` (the last send's unless
 * given).
 */
export function holdUnsent({
  text,
  conversationId = useLangyStore.getState().activeConversationId,
  images,
}: {
  text: string;
  conversationId?: string | null;
  images?: readonly LangyDraftImage[];
}): void {
  const queue = useLangyMessageQueue.getState();
  queue.enqueue({
    id: generate("langy").toString(),
    conversationId,
    text,
    images: images ?? useLangyComposerImages.getState().takeLastSent(),
  });
  queue.hold(conversationId);
}

/**
 * While a turn runs, the person's own message waits in the queue instead of being refused. One
 * sent while a stop settles waits for Send now, like everything queued before the stop.
 */
function queueWhileBusy({ text }: { text: string }): void {
  const { activeConversationId: conversationId, turnPhase } = useLangyStore.getState();
  const queue = useLangyMessageQueue.getState();
  queue.enqueue({
    id: generate("langy").toString(),
    conversationId,
    text,
    images: useLangyComposerImages.getState().takeForQueue(),
  });
  if (turnPhase === "stopping") queue.hold(conversationId);
  useLangyStore.getState().setDraft("");
}

/** `/feedback` summons the rating card on the latest answer, when there is one. */
function pinFeedbackOn(messageId: string | undefined): void {
  if (messageId) useLangyStore.getState().pinFeedback(messageId);
}

/**
 * What one send does: nothing, queue the person's words behind the running turn (or, in a new
 * chat, behind the team answer), summon the rating card (`/feedback` is a client command), or
 * start a turn.
 */
function sendRouteOf({
  text,
  askedFrom,
  given,
  projectId,
  isBusy,
  holdsFirstMessage,
}: Pick<LangySendOptions, "askedFrom"> & {
  text: string;
  given: LangySendOptions["queued"];
  projectId: string | undefined;
  isBusy: boolean;
  holdsFirstMessage: boolean;
}): "ignore" | "queue" | "feedback" | "send" {
  if (!text.trim() || !projectId) return "ignore";
  if (!given && composerImagesHoldSend({ askedFrom })) return "ignore";
  const ownWords = askedFrom === "composer" && !given;
  const command = text.trim().toLowerCase() === "/feedback";
  const { turnPhase } = useLangyStore.getState();
  const turnRunning = isBusy || (ownWords && turnPhase !== "idle");
  const waitsForTeam = holdsFirstMessage && !command;
  if (!turnRunning && !waitsForTeam) return command ? "feedback" : "send";
  return ownWords && !command ? "queue" : "ignore";
}

/**
 * The panel's send, kept stable for the composer while its implementation reads this render's
 * context.
 */
export function useLangyPanelSend({
  projectId,
  isBusy,
  holdsFirstMessage,
  latestAssistantMessageId,
  lastSentRef,
  resetRecovery,
  sendMessage,
  restoreDraftOnFailure,
}: {
  projectId: string | undefined;
  isBusy: boolean;
  /** `LangyTeamPanel.holdsFirstMessage`: the person's words for a new chat wait in the queue. */
  holdsFirstMessage: boolean;
  latestAssistantMessageId: string | undefined;
  lastSentRef: RefObject<LangyUnsentMessage | null>;
  resetRecovery: () => void;
  sendMessage: (message: Pick<UIMessage, "role" | "parts">) => Promise<void>;
  restoreDraftOnFailure: () => void;
}): LangyPanelSend {
  const setDraft = useLangyStore((s) => s.setDraft);
  const analytics = useUiAnalytics();
  const implementationRef = useRef<LangyPanelSend>(async () => undefined);
  implementationRef.current = async (
    text: string,
    { keepOnFailure = true, askedFrom, queued: given, keepDraft }: LangySendOptions = {},
  ) => {
    const route = sendRouteOf({ text, askedFrom, given, projectId, isBusy, holdsFirstMessage });
    if (route === "ignore") return;
    if (route === "queue") return queueWhileBusy({ text });
    if (!keepDraft) setDraft("");
    if (route === "feedback") return pinFeedbackOn(latestAssistantMessageId);
    // This send replaces the retry a refused one was waiting on: its clicks go back first.
    holdClicks(lastSentRef.current?.clicks ?? []);
    const parts = sendPartsFor({ text, askedFrom, queued: given });
    if (askedFrom) analytics.track(langyQuestionAsked({ surface: askedFrom }));
    // A new question opens a new recovery chain: the attempt budget is per question.
    resetRecovery();
    // Remembered for restoreDraftOnFailure: `sendMessage` routes failures to useChat's `error`.
    lastSentRef.current = { words: keepOnFailure ? parts.words : null, clicks: parts.clicks };
    // The turn is in flight from HERE: Stop is available at once, and a click
    // before the turn is named is kept and dispatched as soon as it is.
    useLangyStore.getState().beginSend();
    try {
      useLangyDevLog.getState().recordOutbound("send", sendLabel(parts.text), {
        text: parts.text,
        conversationId: useLangyStore.getState().activeConversationId,
      });
      await sendMessage({
        role: "user",
        parts: toEngineParts([
          ...selectionsOf(parts.clicks).map((selection) => ({
            type: LANGY_CHOICE_SELECTION_PART_TYPE,
            ...selection,
          })),
          { type: "text", text: parts.text },
          ...imageFileParts(parts.images),
        ]),
      });
    } catch {
      restoreDraftOnFailure();
    }
  };
  return useCallback<LangyPanelSend>(
    (text, options) => implementationRef.current(text, options),
    [],
  );
}
