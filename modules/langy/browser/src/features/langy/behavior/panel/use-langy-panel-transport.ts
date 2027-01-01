import { showErrorToast } from "@langwatch/browser-host/errors";
import { useRouter } from "@langwatch/browser-host/use-router";
import { useFeatureFlag } from "@langwatch/feature-flag-client";
import { FrontendFlags } from "@langwatch/feature-flag-contract";
import type { LangyConversationVisibility, LangyResourceContext } from "@langwatch/langy-contract";
import { nowInstant } from "@langwatch/time";
import { type RefObject, useEffect, useMemo, useRef } from "react";

import {
  api,
  type LangyStreamWireEntry,
  type LangyTrpcClient,
} from "../../../../behavior/langy-api.ts";
import { useLangyLocalControlStore } from "../../../../behavior/langy-local-control.store.ts";
import {
  hasLeftChat,
  isFirstSendLeft,
  isPageChatSendLeft,
  isSamePersonAndOrganization,
  isShownFirstSend,
  isTurnInPanelScope,
  type LangyContextChip,
  type LangyScope,
  useLangyStore,
} from "../../../../behavior/langy.store.ts";
import { navigateDedupKey, reserveNavigate } from "../../../../model/langy-navigate-dedup.ts";
import { executeUiAction } from "../../../../model/ui-actions/execute-ui-action.ts";
import { type LangyUiActionHandlers } from "../../../../model/ui-actions/langy-ui-action-types.ts";
import {
  isOnPageOwningAction,
  pageActionFamiliesOf,
} from "../../../../model/ui-actions/manifest-routes.ts";
import {
  type LangyDraftImage,
  useLangyComposerImages,
} from "../../../composer/behavior/langy-composer-images.store.ts";
import {
  type LangyQueuedMessage,
  useLangyMessageQueue,
} from "../../../composer/behavior/langy-message-queue.store.ts";
import {
  createLangyChatTransport,
  type LangyTurnRequestContext,
  type LangyTurnSettleReason,
  type LangyTurnSignalEntry,
} from "../logic/langy-chat-transport.ts";
import { isFollowingAnotherPersonsTurn } from "../logic/langy-turn-page-control.ts";
import { isInternalHref } from "../logic/spa-link.ts";
import { useLangyDevLog } from "../stores/langy-dev-log.ts";
import { holdClicks, holdUnsent, type LangyUnsentMessage } from "./use-langy-panel-send.ts";

type ApiUtils = ReturnType<typeof api.useUtils>;
type Router = ReturnType<typeof useRouter>;

/**
 * Applies a live turn signal onto the store the panel reads. Status/progress/reasoning/plan are
 * the four the panel renders; milestone entries have no consumer yet.
 */
export function applyTurnSignal(signal: LangyTurnSignalEntry): void {
  const store = useLangyStore.getState();
  if (signal.type === "status") {
    if (signal.readiness) store.setTurnReadinessStatus(signal.status);
    else store.setTurnStatus(signal.status);
    return;
  }
  if (signal.type === "progress") {
    applyProgressSignal(signal);
    return;
  }
  if (signal.type === "reasoning") {
    // Ephemeral thinking — accumulate the run onto the live reasoning so it
    // reads as one flowing block while it streams.
    store.appendTurnReasoning(signal.text);
    return;
  }
  if (signal.type === "plan") store.setTurnPlan(signal.items);
}

/** The progress half of {@link applyTurnSignal}. */
function applyProgressSignal(signal: Extract<LangyTurnSignalEntry, { type: "progress" }>): void {
  const store = useLangyStore.getState();
  if (signal.message?.trim()) store.setTurnStatus(signal.message);
  if (signal.progress !== undefined) store.setTurnProgress(signal.progress);

  const { current, total } = signal;
  const counted =
    typeof current === "number" &&
    Number.isFinite(current) &&
    current >= 0 &&
    typeof total === "number" &&
    Number.isFinite(total) &&
    total > 0;
  if (!counted) return;

  store.setTurnProgressSample({
    current,
    total,
    ...(signal.batchItems !== undefined ? { batchItems: signal.batchItems } : {}),
    ...(signal.batchDurationMs !== undefined ? { batchDurationMs: signal.batchDurationMs } : {}),
    receivedAtMs: nowInstant().epochMilliseconds,
  });
}

/** Carry out one typed UI action the agent asked THIS page for. */
function dispatchUiActionToPage({
  client,
  entry,
  projectId,
  seen,
  getHandlers,
}: {
  client: LangyTrpcClient;
  entry: Extract<LangyStreamWireEntry, { type: "ui" }>;
  projectId: string | undefined;
  seen: Set<string>;
  getHandlers: () => LangyUiActionHandlers;
}): void {
  const store = useLangyStore.getState();
  const conversationId = store.activeConversationId;
  // The turn is local bookkeeping only: it keys the replay dedup below. The
  // server does not ask for it, because the page and the dispatch learn the
  // current turn from two records that settle at different moments.
  const turnId = store.activeTurnId;
  if (!projectId || !conversationId) return;

  void executeUiAction({
    entry: { actionId: entry.actionId, kind: entry.kind, payload: entry.payload },
    turnId,
    seen,
    getHandlers,
    isPageArriving: (kind) => isOnPageOwningAction({ kind, pathname: window.location.pathname }),
    claim: ({ actionId, attemptId }) =>
      client.langy.claimUiAction.mutate({ projectId, conversationId, actionId, attemptId }),
    complete: ({ actionId, ok, result, errorCode }) =>
      client.langy.completeUiAction.mutate({
        projectId,
        conversationId,
        actionId,
        ok,
        ...(result !== undefined ? { result } : {}),
        ...(errorCode ? { errorCode } : {}),
      }),
    onHandlerError: ({ kind, error }) => {
      showErrorToast({
        error,
        fallbackTitle: "Langy's change didn't apply",
        description: `The page could not carry out ${kind}. Nothing else was affected.`,
      });
    },
  }).catch(() => undefined);
}

/**
 * Follow one navigate instruction, once per turn and href, unless the turn is another person's.
 * router.push ONLY — a same-project SPA route change keeps this panel mounted, so the in-flight
 * response keeps streaming through it.
 */
function followNavigateInstruction({
  entry,
  turnId,
  seen,
  router,
  foreignTurnIdRef,
}: {
  entry: Extract<LangyStreamWireEntry, { type: "navigate" }>;
  /** The turn whose stream delivered the instruction. */
  turnId: string;
  seen: Set<string>;
  router: Router;
  foreignTurnIdRef: RefObject<string | null> | undefined;
}): void {
  if (isFollowingAnotherPersonsTurn({ foreignTurnIdRef, turnId })) return;
  if (!isInternalHref(entry.href)) return;
  const key = navigateDedupKey({ turnId, href: entry.href });
  if (!reserveNavigate({ seen, key })) return;
  void router.push(entry.href);
}

/** ADR-129: the fast path that puts a waiting card up before the durable tail lands. */
function recordLocalWait(
  entry: Extract<LangyStreamWireEntry, { type: "local_permission" | "question" }>,
): void {
  const { activeConversationId, activeTurnId } = useLangyStore.getState();
  const turn = activeTurnId ? { turnId: activeTurnId } : {};
  const wait =
    entry.type === "local_permission"
      ? { ...entry, ...turn, kind: "permission" as const }
      : { ...entry, ...turn, kind: "question" as const };
  useLangyLocalControlStore.getState().recordWait({ conversationId: activeConversationId, wait });
}

function recordLocalWorkspace(
  entry: Extract<LangyStreamWireEntry, { type: "local_workspace" }>,
): void {
  useLangyLocalControlStore.getState().recordWorkspace({
    conversationId: useLangyStore.getState().activeConversationId,
    workspace: {
      state: entry.state,
      name: entry.name,
      root: entry.root,
      hostname: entry.hostname,
      ...(entry.gitBranch ? { gitBranch: entry.gitBranch } : {}),
    },
  });
}

/** The turn a resume reattaches to, read from the store at resume time. */
function currentResumeTarget(projectId: string | undefined) {
  const store = useLangyStore.getState();
  if (!projectId || !store.activeConversationId || !store.activeTurnId) return null;
  return {
    projectId,
    conversationId: store.activeConversationId,
    turnId: store.activeTurnId,
  };
}

/**
 * The turn stream ended. A genuine end-of-turn frame retires the durable in-flight flag locally at
 * once; a silent close or an error keeps the durable truth in charge. The durable view refetches.
 */
function settleTurnStream({ reason, utils }: { reason: LangyTurnSettleReason; utils: ApiUtils }) {
  const store = useLangyStore.getState();
  store.resetTurnSignals();
  if (reason === "end") store.settleTurn(store.activeTurnId);
  void utils.langy.messages.invalidate();
}

/**
 * The turn's wire shape, read at send time (regenerate too): the conversation, the warmed id the
 * create path adopts, the picked model, every context chip the composer shows, and the kind a
 * new conversation asks to be.
 */
export function langyTurnContext({
  projectId,
  conversationId,
  pendingConversationId,
  modelOverride,
  chips,
  visibility,
}: {
  projectId: string | undefined;
  conversationId: string | null;
  pendingConversationId: string | null;
  modelOverride: string;
  chips: readonly LangyContextChip[];
  visibility?: LangyConversationVisibility;
}): LangyTurnRequestContext {
  const pageContext = chips.map(({ kind, ref, label }): LangyResourceContext => ({
    kind,
    ref,
    label,
  }));
  return {
    projectId: projectId ?? "",
    conversationId,
    pendingConversationId,
    ...(modelOverride ? { modelOverride } : {}),
    ...(pageContext.length > 0 ? { pageContext } : {}),
    ...(visibility ? { visibility } : {}),
  };
}

type LangyStoreState = ReturnType<typeof useLangyStore.getState>;
type TurnIds = { conversationId: string; turnId: string };

/** Whether a send is the first send a page left: another create since is that chat's own. */
function isLeftFirstSend({
  store,
  firstSendId,
}: {
  store: LangyStoreState;
  firstSendId: number | null;
}): boolean {
  if (firstSendId === null || !isFirstSendLeft(store)) return false;
  return store.awaitingFirstSend?.id === firstSendId;
}

/** Whether a first send's chat is off screen: a later send took its record, or the panel moved. */
function isUnshownFirstSend({
  store,
  firstSendId,
}: {
  store: LangyStoreState;
  firstSendId: number | null;
}): boolean {
  if (firstSendId === null || isLeftFirstSend({ store, firstSendId })) return false;
  return !isShownFirstSend({ state: store, firstSendId });
}

/** Whether a send continued a conversation the panel no longer shows. */
function isSentToOtherChat({ store, sentTo }: { store: LangyStoreState; sentTo: string | null }) {
  return sentTo !== null && sentTo !== store.activeConversationId;
}

/**
 * Where a send's failure shows. Nothing of a first send no longer on screen does; a send to
 * another conversation keeps its words there ("own chat").
 */
function failureDestination({
  store,
  firstSendId,
  sentTo,
}: {
  store: LangyStoreState;
  firstSendId: number | null;
  sentTo: string | null;
}): "open chat" | "left first send" | "own chat" | "nowhere" {
  if (isLeftFirstSend({ store, firstSendId })) return "left first send";
  if (isUnshownFirstSend({ store, firstSendId })) return "nowhere";
  return isSentToOtherChat({ store, sentTo }) ? "own chat" : "open chat";
}

/**
 * Where a send's ids are taken. Only the chat on screen opens them; any other is noted or left
 * alone: "elsewhere" is another scope, or a chat a page's own chat has replaced (ADR-232,
 * decision 10), "unshown first send" a first send whose chat is no longer on screen.
 */
function idsDestination({
  store,
  inScope,
  sentTo,
  firstSendId,
}: {
  store: LangyStoreState;
  inScope: boolean;
  sentTo: string | null;
  firstSendId: number | null;
}): "open chat" | "left first send" | "unshown first send" | "other chat" | "elsewhere" {
  if (!inScope) return "elsewhere";
  if (isLeftFirstSend({ store, firstSendId })) return "left first send";
  if (isUnshownFirstSend({ store, firstSendId })) return "unshown first send";
  if (isFirstSendLeft(store) && sentTo !== store.activeConversationId) return "elsewhere";
  return isSentToOtherChat({ store, sentTo }) ? "other chat" : "open chat";
}

/** Another chat's send since the left one keeps its own words here, for its own failure. */
function forgetLeftFirstSendText({
  store,
  lastSentRef,
}: {
  store: LangyStoreState;
  lastSentRef: RefObject<LangyUnsentMessage | null>;
}): void {
  if (lastSentRef.current?.words === store.awaitingFirstSend?.text) forgetSentWords(lastSentRef);
}

/** Drops the words a send carried; its clicks stay, as they go back to their own conversation. */
function forgetSentWords(lastSentRef: RefObject<LangyUnsentMessage | null>): void {
  const clicks = lastSentRef.current?.clicks ?? [];
  lastSentRef.current = clicks.length > 0 ? { words: null, clicks } : null;
}

/** The left first send's ids landed: its conversation is noted, never opened here. */
function landLeftFirstSend({
  ids,
  lastSentRef,
}: {
  ids: TurnIds;
  lastSentRef: RefObject<LangyUnsentMessage | null>;
}): void {
  const store = useLangyStore.getState();
  forgetLeftFirstSendText({ store, lastSentRef });
  const firstSendId = store.awaitingFirstSend?.id;
  if (firstSendId !== undefined) {
    useLangyMessageQueue
      .getState()
      .adoptLeftFirstSend({ firstSendId, conversationId: ids.conversationId });
  }
  store.noteLeftFirstSend(ids);
}

/**
 * A first send whose chat is no longer on screen got its ids: its conversation is noted as this
 * tab's, with the kind it was sent as, and its words follow it, held. It never opens here.
 */
function noteUnshownFirstSend({
  ids,
  firstSendId,
  sentAs,
  stopped,
}: {
  ids: TurnIds;
  firstSendId: number;
  sentAs: LangyConversationVisibility | undefined;
  /** Stop was pressed for this send before its ids: its turn is stopped now, wherever we are. */
  stopped: boolean;
}): void {
  const { conversationId, turnId } = ids;
  useLangyMessageQueue.getState().adoptLeftFirstSend({ firstSendId, conversationId });
  useLangyStore.getState().noteUnopenedChat({
    conversationId,
    visibility: sentAs,
    firstSendId,
    ...(stopped ? { stopTurnId: turnId } : {}),
  });
}

/**
 * The left first send failed: no failure shows here. Its words, and those queued behind it, show
 * once as not sent wherever the person is, the page's own chat included, and are never sent there.
 */
function handBackLeftFirstSend({
  lastSentRef,
}: {
  lastSentRef: RefObject<LangyUnsentMessage | null>;
}): void {
  const store = useLangyStore.getState();
  const waiting = store.awaitingFirstSend;
  forgetLeftFirstSendText({ store, lastSentRef });
  if (waiting) {
    useLangyMessageQueue.getState().showUnsent({ firstSendId: waiting.id, text: waiting.text });
  }
  store.abandonLeftFirstSend();
}

/** What a send to an open conversation carried, and the scope it was sent from, for its failure. */
type ContinueWords = {
  text: string | null;
  images: readonly LangyDraftImage[];
  scope: LangyScope | null;
};

/** What a first send carried, and the scope it was sent from, kept for its own failure. */
type FirstSendWords = { text: string | null; scope: LangyScope | null };

/**
 * A failed send to an open conversation gives its words back there: held for Send now in a chat
 * the panel left, or, on screen, to the draft restore, which a leave and a return emptied.
 */
function giveContinueWordsBack({
  destination,
  conversationId,
  words,
  lastSentRef,
}: {
  destination: ReturnType<typeof failureDestination>;
  conversationId: string | null;
  words: ContinueWords | null;
  lastSentRef: RefObject<LangyUnsentMessage | null>;
}): void {
  if (!words?.text || !conversationId) return;
  if (destination === "own chat") {
    holdUnsent({ text: words.text, conversationId, images: words.images });
  }
  if (destination !== "open chat") return;
  lastSentRef.current = { words: words.text, clicks: lastSentRef.current?.clicks ?? [] };
  useLangyComposerImages.getState().holdAsLastSent(words.images);
}

/**
 * Takes a send's failure: true when no failure shows on the chat on screen. `firstSend` is what a
 * first send carried, which a later send may since have replaced everywhere else; `continueWords`
 * what a send to an open conversation carried.
 */
function takeSendFailure({
  sent,
  firstSend,
  continueWords,
  lastSentRef,
}: {
  sent: { conversationId: string | null; firstSendId: number | null; aborted: boolean };
  firstSend: FirstSendWords | null;
  continueWords: ContinueWords | null;
  lastSentRef: RefObject<LangyUnsentMessage | null>;
}): boolean {
  const store = useLangyStore.getState();
  const { conversationId, firstSendId, aborted } = sent;
  const destination = failureDestination({ store, firstSendId, sentTo: conversationId });
  // Another person or organisation since the send: its words never show here (privacy).
  const kept = firstSend ?? continueWords;
  const scopeLeft =
    kept !== null &&
    !isSamePersonAndOrganization({ from: kept.scope, to: store.activeConversationScope });
  const ownFirstSend = firstSendId !== null && store.awaitingFirstSend?.id === firstSendId;
  // No ids will come for a Stop kept for it to name.
  if (firstSendId !== null) store.takeStoppedFirstSend(firstSendId);
  if (destination === "left first send") handBackLeftFirstSend({ lastSentRef });
  // Its chat is off screen and will never be named: it and its set-aside words show as not sent.
  if (destination === "nowhere" && firstSendId !== null && !scopeLeft) {
    useLangyMessageQueue.getState().showUnsent({ firstSendId, text: firstSend?.text ?? null });
  }
  // A first send that failed, stopped here first or not, is no longer waiting for its ids.
  if (destination !== "left first send" && ownFirstSend) store.abandonLeftFirstSend();
  // A stopped send may still have landed, so its words are not offered again.
  if (!aborted && !scopeLeft) {
    giveContinueWordsBack({ destination, conversationId, words: continueWords, lastSentRef });
  }
  if (destination === "left first send") return true;
  return (destination === "nowhere" || destination === "own chat") && !aborted;
}

/** A failed first send's words and scope, taken out of the kept ones. */
function takeFirstSendWords({
  texts,
  sent,
}: {
  texts: Map<number, FirstSendWords>;
  sent: { firstSendId: number | null };
}): FirstSendWords | null {
  if (sent.firstSendId === null) return null;
  const words = texts.get(sent.firstSendId) ?? null;
  texts.delete(sent.firstSendId);
  return words;
}

/** A failed send to an open conversation's words, taken out of the kept ones. */
function takeContinueWords({
  words,
  sent,
}: {
  words: Map<number, ContinueWords>;
  sent: { sendId?: number };
}): ContinueWords | null {
  if (sent.sendId === undefined) return null;
  const kept = words.get(sent.sendId) ?? null;
  words.delete(sent.sendId);
  return kept;
}

/** Each send's clicks on cards, until it settles: kept apart from the next send's. */
type SentClicks = Map<number, readonly LangyQueuedMessage[]>;

/** A failed send's clicks, taken out of the kept ones. */
function takeSentClicks({
  clicks,
  sent,
}: {
  clicks: SentClicks;
  sent: { sendId?: number };
}): readonly LangyQueuedMessage[] {
  if (sent.sendId === undefined) return [];
  const kept = clicks.get(sent.sendId) ?? [];
  clicks.delete(sent.sendId);
  return kept;
}

/**
 * A failed send gives its clicks back: to the draft restore when its failure shows on the chat on
 * screen (which keeps them for a retry), otherwise held at once in their own conversation's queue.
 */
function giveSentClicksBack({
  clicks,
  shownHere,
  lastSentRef,
}: {
  clicks: readonly LangyQueuedMessage[];
  shownHere: boolean;
  lastSentRef: RefObject<LangyUnsentMessage | null>;
}): void {
  if (clicks.length === 0) return;
  if (!shownHere) {
    holdClicks(clicks);
    return;
  }
  const words = lastSentRef.current?.words ?? null;
  const kept = lastSentRef.current?.clicks ?? [];
  lastSentRef.current = { words, clicks: [...kept, ...clicks] };
}

/** A send that got its ids has settled: what was kept for its failure is no longer needed. */
function forgetSettledSend({
  firstSendTexts,
  continueWords,
  sentClicks,
  firstSendId,
  sendId,
}: {
  firstSendTexts: Map<number, FirstSendWords>;
  continueWords: Map<number, ContinueWords>;
  sentClicks: SentClicks;
  firstSendId: number | null;
  sendId?: number;
}): void {
  if (firstSendId !== null) firstSendTexts.delete(firstSendId);
  if (sendId === undefined) return;
  continueWords.delete(sendId);
  sentClicks.delete(sendId);
}

/**
 * Takes a send's ids that belong elsewhere, and answers whether they open in the chat on screen.
 * Adopted here, another project's conversation reads as not found and its turn pins the composer
 * on "working" (the scope change already settled this one).
 */
function opensInOpenChat({
  ids,
  sent,
  lastSentRef,
  strand,
}: {
  ids: TurnIds;
  sent: {
    scope: LangyScope | null;
    from: string;
    to: string | null;
    as: LangyConversationVisibility | undefined;
    firstSendId: number | null;
    /** Stopped here before its ids: nothing of it streams or shows in the chat on screen. */
    stopped: boolean;
  };
  lastSentRef: RefObject<LangyUnsentMessage | null>;
  strand: () => void;
}): boolean {
  const store = useLangyStore.getState();
  const inScope = isTurnInPanelScope({
    sentScope: sent.scope,
    scope: store.activeConversationScope,
    projectId: sent.from,
  });
  const destination = idsDestination({
    store,
    inScope,
    sentTo: sent.to,
    firstSendId: sent.firstSendId,
  });
  // Taken whatever the destination: only a send whose chat is gone needs it sent from here.
  const stopKept = sent.firstSendId !== null && store.takeStoppedFirstSend(sent.firstSendId);
  if (destination === "left first send") {
    landLeftFirstSend({ ids, lastSentRef });
    return false;
  }
  // Nothing of it is on screen: stranding, or dropping the held words, would hit the open chat.
  if (destination === "unshown first send" && sent.firstSendId !== null) {
    noteUnshownFirstSend({
      ids,
      firstSendId: sent.firstSendId,
      sentAs: sent.as,
      stopped: stopKept,
    });
    return false;
  }
  if (destination === "other chat" || sent.stopped) return false;
  if (destination === "elsewhere") {
    // Its turn runs where it was sent, so the words are not handed back as a draft here.
    lastSentRef.current = null;
    strand();
    return false;
  }
  return true;
}

/**
 * A page's chat shows none of the first send it left, nor of the page chat it replaced. Watched
 * here: the store records the leave but never reaches the engine. The queue store sets that
 * chat's words aside on its own.
 */
function strandWhenPageLeavesFirstSend(strand: () => void): () => void {
  return useLangyStore.subscribe((state, previous) => {
    const firstLeave = isFirstSendLeft(state) && !isFirstSendLeft(previous);
    if (firstLeave || isPageChatSendLeft({ state, previous })) strand();
  });
}

/**
 * Leaving a chat forgets what its last send carried, so a failure the next chat shows never hands
 * those words back there. Each send keeps its own words for its own failure.
 */
function forgetSentWordsOnLeave(lastSentRef: RefObject<LangyUnsentMessage | null>): () => void {
  return useLangyStore.subscribe((state, previous) => {
    if (!hasLeftChat({ state, previous })) return;
    forgetSentWords(lastSentRef);
    useLangyComposerImages.getState().takeLastSent();
  });
}

// Module-wide, like a first send's id, so two panels' sends never share one.
let lastSendId = 0;

/**
 * A send's clicks are its own from its start, out of `lastSentRef`: a later send or a leave never
 * hands them back while it is in flight. Its ids drop them; only its own failure gives them back.
 */
function keepSentClicks({
  lastSentRef,
  sentClicks,
  sendId,
}: {
  lastSentRef: RefObject<LangyUnsentMessage | null>;
  sentClicks: SentClicks;
  sendId: number;
}): void {
  const sent = lastSentRef.current;
  if (!sent || sent.clicks.length === 0) return;
  sentClicks.set(sendId, sent.clicks);
  lastSentRef.current = sent.words === null ? null : { words: sent.words, clicks: [] };
}

/** Records a send as it starts: its scope, the kickoff it takes, and the words it carries. */
function sendStarted({
  sentScopeRef,
  kickoffNamedRef,
  turnContextRef,
  lastSentRef,
  firstSendTexts,
  continueWords,
  sentClicks,
}: {
  sentScopeRef: RefObject<LangyScope | null>;
  kickoffNamedRef: RefObject<((conversationId: string) => void) | null>;
  turnContextRef: RefObject<LangyTurnRequestContext | null>;
  lastSentRef: RefObject<LangyUnsentMessage | null>;
  firstSendTexts: Map<number, FirstSendWords>;
  continueWords: Map<number, ContinueWords>;
  sentClicks: SentClicks;
}) {
  const store = useLangyStore.getState();
  sentScopeRef.current = store.activeConversationScope;
  // Taken by this send alone: a later send's ids never name a kickoff's conversation.
  const onConversationNamed = kickoffNamedRef.current;
  kickoffNamedRef.current = null;
  const text = lastSentRef.current?.words ?? null;
  // What a first send asks to be is read now: a page later picks for its own chat.
  const firstSendId = store.recordSend({ visibility: turnContextRef.current?.visibility, text });
  if (firstSendId !== null) firstSendTexts.set(firstSendId, { text, scope: sentScopeRef.current });
  lastSendId += 1;
  const sendId = lastSendId;
  keepSentClicks({ lastSentRef, sentClicks, sendId });
  const sentTo = turnContextRef.current?.conversationId ?? null;
  if (firstSendId === null && sentTo !== null) {
    const images = useLangyComposerImages.getState().lastSent;
    const scope = sentScopeRef.current;
    continueWords.set(sendId, { text, images, scope });
  }
  return { firstSendId, sendId, onConversationNamed };
}

/** The page registers without a render of the panel, so what it answers is read at send time. */
function withPageActions({
  ctx,
  handlers = {},
}: {
  ctx: LangyTurnRequestContext;
  handlers?: LangyUiActionHandlers;
}): LangyTurnRequestContext {
  const pageActions = pageActionFamiliesOf(handlers);
  return pageActions.length > 0 ? { ...ctx, pageActions } : ctx;
}

/** The per-turn bookkeeping the transport and the panel share. */
export interface LangyPanelTurnRefs {
  /** The turn's request inputs, read at SEND time (so `regenerate()` carries them too). */
  turnContextRef: RefObject<LangyTurnRequestContext | null>;
  /** What a send carries, held so its failure can hand it back; its clicks only until it starts. */
  lastSentRef: RefObject<LangyUnsentMessage | null>;
  /** The turn this tab's own send started. */
  dispatchedTurnIdRef: RefObject<string | null>;
  /** The adopted turn this tab already reattached to. */
  resumedTurnIdRef: RefObject<string | null>;
  /** A queued kickoff's attach, taken by the next send to start and told only its own ids. */
  kickoffNamedRef: RefObject<((conversationId: string) => void) | null>;
  /** Clears the question a send left on screen once it turns out to belong elsewhere. */
  sendStrandedRef: RefObject<(() => void) | null>;
}

/**
 * The panel's chat transport (memoised once): starts the turn via tRPC mutations, then bridges
 * the `onTurnStream` subscription into the UIMessageChunk stream useChat consumes.
 */
export function useLangyPanelTransport({
  projectId,
  organizationId,
  actionHandlersRef,
  foreignTurnIdRef,
}: {
  projectId: string | undefined;
  organizationId: string | undefined;
  actionHandlersRef?: RefObject<LangyUiActionHandlers>;
  /** The adopted turn another person started: this tab shows it but does not act on its page. */
  foreignTurnIdRef?: RefObject<string | null>;
}) {
  const utils = api.useUtils();
  const router = useRouter();
  const turnContextRef = useRef<LangyTurnRequestContext | null>(null);
  const lastSentRef = useRef<LangyUnsentMessage | null>(null);
  const sentScopeRef = useRef<LangyScope | null>(null);
  const sendStrandedRef = useRef<(() => void) | null>(null);
  // Each first send's words and scope until it settles: its failure may come after a later send's.
  const firstSendTextsRef = useRef(new Map<number, FirstSendWords>());
  // Each send to an open conversation's words until it settles, per send: two may share a chat.
  const continueWordsRef = useRef(new Map<number, ContinueWords>());
  const sentClicksRef = useRef<SentClicks>(new Map());
  // Instructions already acted on, reset per turn in `onIds`: a stream-tail
  // replay after a reconnect could hand the same instruction twice.
  const navigatedInstructionsRef = useRef<Set<string>>(new Set());
  const uiActionSeenRef = useRef<Set<string>>(new Set());
  const dispatchedTurnIdRef = useRef<string | null>(null);
  const resumedTurnIdRef = useRef<string | null>(null);
  const kickoffNamedRef = useRef<((conversationId: string) => void) | null>(null);

  // The rollback lever for agent-driven page control: with the flag off this page
  // ignores `ui` stream entries, so switching it off during a live turn stops the page
  // changing under the user.
  const uiActionsFlag = useFeatureFlag(FrontendFlags.release_langy_ui_actions, {
    projectId,
    organizationId,
  });
  const isUiActionChannelClosedRef = useRef(false);
  isUiActionChannelClosedRef.current = !uiActionsFlag.isLoading && !uiActionsFlag.enabled;

  // `router` gets a new identity on every route change; the transport is
  // memoised once, so it reads through a ref the render keeps fresh.
  const routerRef = useRef(router);
  routerRef.current = router;

  const transport = useMemo(
    () =>
      createLangyChatTransport({
        client: utils.client,
        getContext: () => {
          const ctx = turnContextRef.current;
          if (!ctx) throw new Error("Langy turn context not ready");
          return withPageActions({ ctx, handlers: actionHandlersRef?.current });
        },
        onSendStart: () =>
          sendStarted({
            sentScopeRef,
            kickoffNamedRef,
            turnContextRef,
            lastSentRef,
            firstSendTexts: firstSendTextsRef.current,
            continueWords: continueWordsRef.current,
            sentClicks: sentClicksRef.current,
          }),
        onIds: ({
          conversationId,
          turnId,
          projectId: sentFrom,
          sentTo,
          sentAs,
          firstSendId,
          sendId,
          stopped,
        }) => {
          forgetSettledSend({
            firstSendTexts: firstSendTextsRef.current,
            continueWords: continueWordsRef.current,
            sentClicks: sentClicksRef.current,
            firstSendId,
            sendId,
          });
          const opens = opensInOpenChat({
            ids: { conversationId, turnId },
            sent: {
              scope: sentScopeRef.current,
              from: sentFrom,
              to: sentTo,
              as: sentAs,
              firstSendId,
              stopped: stopped === true,
            },
            lastSentRef,
            strand: () => sendStrandedRef.current?.(),
          });
          if (!opens) return false;
          // The kind it was sent as, not the one the composer shows now.
          useLangyStore.getState().beginTurn({ conversationId, turnId, visibility: sentAs });
          dispatchedTurnIdRef.current = turnId;
          // The words are a bubble on screen now, so they are no longer a
          // draft to hand back.
          lastSentRef.current = null;
          navigatedInstructionsRef.current = new Set();
          uiActionSeenRef.current = new Set();
          return true;
        },
        onSendFailed: (sent) => {
          const taken = takeSendFailure({
            sent,
            firstSend: takeFirstSendWords({ texts: firstSendTextsRef.current, sent }),
            continueWords: takeContinueWords({ words: continueWordsRef.current, sent }),
            lastSentRef,
          });
          giveSentClicksBack({
            clicks: takeSentClicks({ clicks: sentClicksRef.current, sent }),
            shownHere: !taken && !sent.aborted,
            lastSentRef,
          });
          return taken;
        },
        onHandOverFailed: (firstSendId) => {
          firstSendTextsRef.current.delete(firstSendId);
          useLangyMessageQueue.getState().showUnsent({ firstSendId, text: null });
        },
        getResumeTarget: () => currentResumeTarget(turnContextRef.current?.projectId),
        onNavigate: (entry, turnId) =>
          followNavigateInstruction({
            entry,
            turnId,
            seen: navigatedInstructionsRef.current,
            router: routerRef.current,
            foreignTurnIdRef,
          }),
        onUiAction: (entry, turnId) => {
          if (isUiActionChannelClosedRef.current) return;
          if (isFollowingAnotherPersonsTurn({ foreignTurnIdRef, turnId })) return;
          dispatchUiActionToPage({
            client: utils.client,
            entry,
            projectId: turnContextRef.current?.projectId,
            seen: uiActionSeenRef.current,
            getHandlers: () => actionHandlersRef?.current ?? {},
          });
        },
        onLocalWait: recordLocalWait,
        onLocalWorkspace: recordLocalWorkspace,
        onSignal: applyTurnSignal,
        // Developer mode's tape: a no-op unless the inspector armed recording.
        onWireEntry: (entry, turnId) => useLangyDevLog.getState().record(entry, turnId),
        onTurnSettled: ({ reason }) => settleTurnStream({ reason, utils }),
      }),
    [utils, actionHandlersRef, foreignTurnIdRef],
  );

  useEffect(() => strandWhenPageLeavesFirstSend(() => sendStrandedRef.current?.()), []);
  useEffect(() => forgetSentWordsOnLeave(lastSentRef), []);

  const refs: LangyPanelTurnRefs = {
    turnContextRef,
    lastSentRef,
    dispatchedTurnIdRef,
    resumedTurnIdRef,
    kickoffNamedRef,
    sendStrandedRef,
  };
  return { transport, refs };
}
