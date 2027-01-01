/**
 * Messages the person sent while Langy was working, held per conversation until the turn ends.
 * Held queues (after a failed or stopped turn) wait for Send now instead of going on their own.
 * Spec: modules/langy/specs/langy-queue-while-busy.feature
 */
import { defineSlice } from "@langwatch/browser-host/global-store";
import type { LangyChoiceSelection } from "@langwatch/langy-contract";

import {
  hasLeftChat,
  isSamePersonAndOrganization,
  type LangyScope,
  shownFirstSendId,
  useLangyStore,
} from "../../../behavior/langy.store.ts";
import type { LangyDraftImage } from "./langy-composer-images.store.ts";

export type LangyQueuedMessage = Readonly<{
  id: string;
  /** The conversation it was sent in; null while that conversation has no id yet. */
  conversationId: string | null;
  text: string;
  images: readonly LangyDraftImage[];
  /** Its not-sent notice was on screen: only then may a leave drop it. */
  shownAsUnsent?: boolean;
  /** The card this answers, for a click made while the turn ran; the person typed nothing. */
  selection?: LangyChoiceSelection;
}>;

/** The key a conversation's hold is kept under: a conversation with no id yet is "". */
const holdKey = (conversationId: string | null) => conversationId ?? "";

/** Where a left new chat's words wait while its first send, `id`, waits for its ids. */
export const firstSendKey = (id: number) => `first-send:${id}`;

interface LangyMessageQueueState {
  messages: readonly LangyQueuedMessage[];
  held: Readonly<Record<string, true>>;
  /**
   * The words of new chats the panel left while their first send waited for its ids, each under
   * that send's `firstSendKey`: they belong to it alone, never to the chat on screen (ADR-232).
   */
  behindLeftFirstSend: readonly LangyQueuedMessage[];
  /** Words of a chat left before its first send failed: shown once as not sent, never sent. */
  unsent: readonly LangyQueuedMessage[];
  enqueue: (message: LangyQueuedMessage) => void;
  /** Takes one message out of the queue, as Edit and Remove do. */
  takeOne: (id: string) => LangyQueuedMessage | undefined;
  /** Takes every message of a conversation out of the queue, in order, to send them. */
  takeAll: (conversationId: string | null) => readonly LangyQueuedMessage[];
  hold: (conversationId: string | null) => void;
  release: (conversationId: string | null) => void;
  /** The conversation that had no id got one: its queued messages and hold follow it. */
  adopt: (conversationId: string) => void;
  /** The panel left the new chat on screen: its queue, and its hold, wait with its first send. */
  setAsideNewChat: (firstSendId: number) => void;
  /** The panel left a new chat no send will ever name: its words show once as not sent. */
  showNewChatUnsent: () => void;
  /** A conversation was deleted: its queued words show once as not sent, never sent. */
  showChatUnsent: (conversationId: string) => void;
  /** The panel moved to another project of the same person: every kept word shows as not sent. */
  showAllUnsent: () => void;
  /** The not-sent notice is on screen: its words may go once their chat is left. */
  markUnsentShown: () => void;
  /** A held queue's not-sent notice is on screen: its words may go once their chat is left. */
  markQueuedShown: (conversationId: string | null) => void;
  /** A left first send got its ids: its own words go with it, held for Send now. */
  adoptLeftFirstSend: (args: { firstSendId: number; conversationId: string }) => void;
  /** A first send failed after its chat was left: it and its set-aside words show as not sent. */
  showUnsent: (args: { firstSendId: number; text: string | null }) => void;
  /** The person dismissed the not-sent words: they go. */
  dismissUnsent: () => void;
  /** Their chat was left: the not-sent words already shown go, the rest wait to be shown. */
  dismissShownUnsent: () => void;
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

function withAdopted({
  state,
  conversationId,
}: {
  state: LangyMessageQueueState;
  conversationId: string;
}): Partial<LangyMessageQueueState> {
  if (!state.messages.some((queued) => queued.conversationId === null)) return {};
  const { [holdKey(null)]: wasHeld, ...held } = state.held;
  return {
    messages: state.messages.map((queued) =>
      queued.conversationId === null ? { ...queued, conversationId } : queued,
    ),
    held: wasHeld ? { ...held, [conversationId]: true } : held,
  };
}

function withSetAside({
  state,
  firstSendId,
}: {
  state: LangyMessageQueueState;
  firstSendId: number;
}): Partial<LangyMessageQueueState> {
  const newChat = state.messages.filter((queued) => queued.conversationId === null);
  if (newChat.length === 0) return {};
  const { [holdKey(null)]: _setAside, ...held } = state.held;
  const conversationId = firstSendKey(firstSendId);
  return {
    messages: state.messages.filter((queued) => queued.conversationId !== null),
    held,
    behindLeftFirstSend: [
      ...state.behindLeftFirstSend,
      ...newChat.map((queued) => ({ ...queued, conversationId })),
    ],
  };
}

/**
 * Words never shown as not sent, to show once; those already shown go with their image
 * previews.
 */
function notYetShown(messages: readonly LangyQueuedMessage[]): LangyQueuedMessage[] {
  for (const message of messages) if (message.shownAsUnsent) discardQueuedMessage(message);
  return messages.filter((queued) => !queued.shownAsUnsent);
}

/**
 * A chat's words, and its hold, out of its queue and shown once as not sent: a Stop is no
 * notice.
 */
function withChatUnsent({
  state,
  conversationId,
}: {
  state: LangyMessageQueueState;
  conversationId: string | null;
}): Partial<LangyMessageQueueState> {
  const own = state.messages.filter((queued) => queued.conversationId === conversationId);
  const { [holdKey(conversationId)]: _held, ...held } = state.held;
  if (own.length === 0) return isQueueHeld({ held: state.held, conversationId }) ? { held } : {};
  return {
    messages: state.messages.filter((queued) => queued.conversationId !== conversationId),
    held,
    unsent: [...state.unsent, ...notYetShown(own)],
  };
}

/** Every word still kept, queued or set aside, shown once as not sent; nothing waits any more. */
function withAllUnsent(state: LangyMessageQueueState): Partial<LangyMessageQueueState> {
  const kept = [...state.messages, ...state.behindLeftFirstSend];
  if (kept.length === 0 && Object.keys(state.held).length === 0) return {};
  return {
    messages: [],
    held: {},
    behindLeftFirstSend: [],
    unsent: [...state.unsent, ...notYetShown(kept)],
  };
}

function withUnsentMarkedShown(state: LangyMessageQueueState): Partial<LangyMessageQueueState> {
  if (state.unsent.every((queued) => queued.shownAsUnsent)) return {};
  return { unsent: state.unsent.map((queued) => ({ ...queued, shownAsUnsent: true })) };
}

function withQueuedMarkedShown({
  state,
  conversationId,
}: {
  state: LangyMessageQueueState;
  conversationId: string | null;
}): Partial<LangyMessageQueueState> {
  const own = (queued: LangyQueuedMessage) => queued.conversationId === conversationId;
  if (state.messages.every((queued) => !own(queued) || queued.shownAsUnsent)) return {};
  return {
    messages: state.messages.map((queued) =>
      own(queued) ? { ...queued, shownAsUnsent: true } : queued,
    ),
  };
}

function withShownUnsentDropped(state: LangyMessageQueueState): { unsent: LangyQueuedMessage[] } {
  const shown = state.unsent.filter((queued) => queued.shownAsUnsent);
  for (const message of shown) discardQueuedMessage(message);
  return { unsent: state.unsent.filter((queued) => !queued.shownAsUnsent) };
}

/** One first send's set-aside words join `conversationId`'s queue, held: never sent alone. */
function withSetAsideMovedTo({
  state,
  firstSendId,
  conversationId,
}: {
  state: LangyMessageQueueState;
  firstSendId: number;
  conversationId: string;
}): Partial<LangyMessageQueueState> {
  const key = firstSendKey(firstSendId);
  const own = state.behindLeftFirstSend.filter((queued) => queued.conversationId === key);
  if (own.length === 0) return {};
  return {
    messages: [...state.messages, ...own.map((queued) => ({ ...queued, conversationId }))],
    held: { ...state.held, [holdKey(conversationId)]: true },
    behindLeftFirstSend: state.behindLeftFirstSend.filter(
      (queued) => queued.conversationId !== key,
    ),
  };
}

/** A failed first send's words, and those set aside with it, out of the queue as not sent. */
function withUnsentShown({
  state,
  firstSendId,
  text,
}: {
  state: LangyMessageQueueState;
  firstSendId: number;
  text: string | null;
}): Partial<LangyMessageQueueState> {
  const key = firstSendKey(firstSendId);
  const setAside = state.behindLeftFirstSend.filter((queued) => queued.conversationId === key);
  const sent = text ? [{ id: `${key}:sent`, conversationId: key, text, images: [] }] : [];
  if (sent.length === 0 && setAside.length === 0) return {};
  return {
    unsent: [...state.unsent, ...sent, ...setAside],
    behindLeftFirstSend: state.behindLeftFirstSend.filter(
      (queued) => queued.conversationId !== key,
    ),
  };
}

function withUnsentDismissed(state: LangyMessageQueueState): Partial<LangyMessageQueueState> {
  if (state.unsent.length === 0) return {};
  for (const message of state.unsent) discardQueuedMessage(message);
  return { unsent: [] };
}

function clearQueue({
  state,
  set,
}: {
  state: LangyMessageQueueState;
  set: (patch: Partial<LangyMessageQueueState>) => void;
}) {
  const all = [...state.messages, ...state.behindLeftFirstSend, ...state.unsent];
  if (all.length === 0 && Object.keys(state.held).length === 0) return;
  for (const message of all) revoke(message.images);
  set({ messages: [], held: {}, behindLeftFirstSend: [], unsent: [] });
}

export const useLangyMessageQueue = defineSlice<LangyMessageQueueState>({
  name: "langy:message-queue",
  create: (set, get) => ({
    messages: [],
    held: {},
    behindLeftFirstSend: [],
    unsent: [],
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
    adopt: (conversationId) => set((s) => withAdopted({ state: s, conversationId })),
    setAsideNewChat: (firstSendId) => set((s) => withSetAside({ state: s, firstSendId })),
    showNewChatUnsent: () => set((s) => withChatUnsent({ state: s, conversationId: null })),
    showChatUnsent: (conversationId) => set((s) => withChatUnsent({ state: s, conversationId })),
    showAllUnsent: () => set(withAllUnsent),
    markUnsentShown: () => set(withUnsentMarkedShown),
    markQueuedShown: (conversationId) =>
      set((s) => withQueuedMarkedShown({ state: s, conversationId })),
    adoptLeftFirstSend: ({ firstSendId, conversationId }) =>
      set((s) => withSetAsideMovedTo({ state: s, firstSendId, conversationId })),
    showUnsent: ({ firstSendId, text }) =>
      set((s) => withUnsentShown({ state: s, firstSendId, text })),
    dismissUnsent: () => set(withUnsentDismissed),
    dismissShownUnsent: () =>
      set((s) =>
        s.unsent.some((queued) => queued.shownAsUnsent) ? withShownUnsentDropped(s) : {},
      ),
    clear: () => clearQueue({ state: get(), set }),
  }),
});

/** Whether the panel moved between projects of the same person and organisation. */
function isProjectMove({ from, to }: { from: LangyScope | null; to: LangyScope | null }) {
  if (!from || !to) return false;
  return isSamePersonAndOrganization({ from, to });
}

/**
 * Queued words belong to the chat and send they were typed for. A left new chat's words wait with
 * its first send while that may name it, else show once as not sent. Another person or
 * organisation drops everything (privacy). Spec: specs/langy/team-conversation.feature
 */
useLangyStore.subscribe((state, previous) => {
  if (state.activeConversationScope !== previous.activeConversationScope) {
    const to = state.activeConversationScope;
    if (isProjectMove({ from: previous.activeConversationScope, to })) {
      useLangyMessageQueue.getState().showAllUnsent();
    } else useLangyMessageQueue.getState().clear();
    return;
  }
  if (!hasLeftChat({ state, previous })) return;
  const queue = useLangyMessageQueue.getState();
  queue.dismissShownUnsent();
  if (previous.activeConversationId !== null) return;
  const shown = shownFirstSendId(previous);
  if (shown !== null) queue.setAsideNewChat(shown);
  else queue.showNewChatUnsent();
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

/** Whether words of a chat left behind wait on screen, marked as not sent. */
export function selectHasUnsent(state: Pick<LangyMessageQueueState, "unsent">): boolean {
  return state.unsent.length > 0;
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
