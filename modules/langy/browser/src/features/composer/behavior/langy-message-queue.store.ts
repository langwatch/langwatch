/**
 * Messages the person sent while Langy was working, held per conversation until the turn ends.
 * Held queues (after a failed or stopped turn) wait for Send now instead of going on their own.
 * Spec: modules/langy/specs/langy-queue-while-busy.feature
 */
import { defineSlice } from "@langwatch/browser-host/global-store";

import { useLangyStore } from "../../../behavior/langy.store.ts";
import type { LangyDraftImage } from "./langy-composer-images.store.ts";

export type LangyQueuedMessage = Readonly<{
  id: string;
  /** The conversation it was sent in; null while that conversation has no id yet. */
  conversationId: string | null;
  text: string;
  images: readonly LangyDraftImage[];
}>;

/** The key a conversation's hold is kept under: a conversation with no id yet is "". */
const holdKey = (conversationId: string | null) => conversationId ?? "";

/**
 * Where the new chat's queue waits once a page starts its own chat over a first send still
 * waiting for its id: those words belong to that send's conversation (ADR-232, decision 10).
 */
const LEFT_FIRST_SEND = "first-send-left";

interface LangyMessageQueueState {
  messages: readonly LangyQueuedMessage[];
  held: Readonly<Record<string, true>>;
  enqueue: (message: LangyQueuedMessage) => void;
  /** Takes one message out of the queue, as Edit and Remove do. */
  takeOne: (id: string) => LangyQueuedMessage | undefined;
  /** Takes every message of a conversation out of the queue, in order, to send them. */
  takeAll: (conversationId: string | null) => readonly LangyQueuedMessage[];
  hold: (conversationId: string | null) => void;
  release: (conversationId: string | null) => void;
  /** The conversation that had no id got one: its queued messages and hold follow it. */
  adopt: (conversationId: string) => void;
  /** The first send a page left got its id: its queue goes with it, held for Send now. */
  adoptLeftFirstSend: (conversationId: string) => void;
  /** Everything queued belonged to the scope being left: drop it and its holds. */
  clear: () => void;
}

function revoke(images: readonly LangyDraftImage[]) {
  for (const image of images) {
    if (image.previewUrl && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(image.previewUrl);
    }
  }
}

/** One conversation's queue and hold move to another; `hold` holds it there either way. */
function withMoved({
  state,
  from,
  to,
  hold,
}: {
  state: LangyMessageQueueState;
  from: string | null;
  to: string | null;
  hold: boolean;
}): Partial<LangyMessageQueueState> {
  if (!state.messages.some((queued) => queued.conversationId === from)) return {};
  const { [holdKey(from)]: wasHeld, ...held } = state.held;
  return {
    messages: state.messages.map((queued) =>
      queued.conversationId === from ? { ...queued, conversationId: to } : queued,
    ),
    held: wasHeld || hold ? { ...held, [holdKey(to)]: true } : held,
  };
}

function clearQueue({
  state,
  set,
}: {
  state: LangyMessageQueueState;
  set: (patch: Partial<LangyMessageQueueState>) => void;
}) {
  if (state.messages.length === 0 && Object.keys(state.held).length === 0) return;
  for (const message of state.messages) revoke(message.images);
  set({ messages: [], held: {} });
}

export const useLangyMessageQueue = defineSlice<LangyMessageQueueState>({
  name: "langy:message-queue",
  create: (set, get) => ({
    messages: [],
    held: {},
    enqueue: (message) => set((s) => ({ messages: [...s.messages, message] })),
    takeOne: (id) => {
      const message = get().messages.find((queued) => queued.id === id);
      if (!message) return undefined;
      set((s) => ({ messages: s.messages.filter((queued) => queued.id !== id) }));
      return message;
    },
    takeAll: (conversationId) => {
      const taken = get().messages.filter((queued) => queued.conversationId === conversationId);
      if (taken.length === 0) return taken;
      set((s) => ({
        messages: s.messages.filter((queued) => queued.conversationId !== conversationId),
      }));
      return taken;
    },
    hold: (conversationId) =>
      set((s) => ({ held: { ...s.held, [holdKey(conversationId)]: true } })),
    release: (conversationId) =>
      set((s) => {
        const { [holdKey(conversationId)]: _released, ...held } = s.held;
        return { held };
      }),
    adopt: (conversationId) =>
      set((s) => withMoved({ state: s, from: null, to: conversationId, hold: false })),
    adoptLeftFirstSend: (conversationId) =>
      set((s) => withMoved({ state: s, from: LEFT_FIRST_SEND, to: conversationId, hold: true })),
    clear: () => clearQueue({ state: get(), set }),
  }),
});

/**
 * The queue belongs to the panel's scope. A new chat's message has no conversation id yet, so
 * kept across a project switch it would start a chat in the next project instead.
 * Spec: specs/langy/team-conversation.feature
 */
useLangyStore.subscribe((state, previous) => {
  if (state.activeConversationScope !== previous.activeConversationScope) {
    useLangyMessageQueue.getState().clear();
    return;
  }
  const left = state.awaitingFirstSend?.leftForPage === true;
  const wasLeft = previous.awaitingFirstSend?.leftForPage === true;
  if (left === wasLeft) return;
  // A page's new chat leaves the queued words with the first send; one that fails hands them
  // back to the new chat, held, beside its own words (a landed send adopted them already).
  const [from, to] = left ? [null, LEFT_FIRST_SEND] : [LEFT_FIRST_SEND, null];
  useLangyMessageQueue.setState((s) => withMoved({ state: s, from, to, hold: !left }));
});

/** Drops a removed message's image previews, which nothing else holds. */
export function discardQueuedMessage(message: LangyQueuedMessage): void {
  revoke(message.images);
}

/** Whether any message waits in the queue for the new chat, the one with no id yet. */
export function selectHasQueuedForNewChat(
  state: Pick<LangyMessageQueueState, "messages">,
): boolean {
  return state.messages.some(({ conversationId }) => conversationId === null);
}

/** Whether the conversation's queue waits for Send now. */
export function isQueueHeld({
  held,
  conversationId,
}: {
  held: Readonly<Record<string, true>>;
  conversationId: string | null;
}): boolean {
  return held[holdKey(conversationId)] === true;
}
