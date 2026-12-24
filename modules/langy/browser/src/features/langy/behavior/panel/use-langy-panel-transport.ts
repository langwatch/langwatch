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
  isFirstSendLeft,
  isTurnInPanelScope,
  type LangyContextChip,
  type LangyScope,
  useLangyStore,
} from "../../../../behavior/langy.store.ts";
import { navigateDedupKey, reserveNavigate } from "../../../../model/langy-navigate-dedup.ts";
import { executeUiAction } from "../../../../model/ui-actions/execute-ui-action.ts";
import { type LangyUiActionHandlers } from "../../../../model/ui-actions/langy-ui-action-types.ts";
import { isOnPageOwningAction } from "../../../../model/ui-actions/manifest-routes.ts";
import { useLangyMessageQueue } from "../../../composer/behavior/langy-message-queue.store.ts";
import {
  createLangyChatTransport,
  type LangyTurnRequestContext,
  type LangyTurnSettleReason,
  type LangyTurnSignalEntry,
} from "../logic/langy-chat-transport.ts";
import { isInternalHref } from "../logic/spa-link.ts";
import { useLangyDevLog } from "../stores/langy-dev-log.ts";
import { holdUnsent } from "./use-langy-panel-send.ts";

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
    claim: ({ actionId }) =>
      client.langy.claimUiAction.mutate({ projectId, conversationId, actionId }),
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
 * Follow one navigate instruction, once per turn and href. router.push ONLY — a same-project SPA
 * route change keeps this panel mounted, so the in-flight response keeps streaming through it.
 */
function followNavigateInstruction({
  entry,
  seen,
  router,
}: {
  entry: Extract<LangyStreamWireEntry, { type: "navigate" }>;
  seen: Set<string>;
  router: Router;
}): void {
  if (!isInternalHref(entry.href)) return;
  const turnId = useLangyStore.getState().activeTurnId;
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

/** Whether a send is a new chat's first send whose record a later one took over, then left. */
function isReplacedFirstSend({
  store,
  firstSendId,
}: {
  store: LangyStoreState;
  firstSendId: number | null;
}): boolean {
  return firstSendId !== null && isFirstSendLeft(store) && !isLeftFirstSend({ store, firstSendId });
}

/** Where a send's failure shows. Nothing of a replaced first send is on screen. */
function failureDestination({
  store,
  firstSendId,
}: {
  store: LangyStoreState;
  firstSendId: number | null;
}): "open chat" | "left first send" | "nowhere" {
  if (isReplacedFirstSend({ store, firstSendId })) return "nowhere";
  return isLeftFirstSend({ store, firstSendId }) ? "left first send" : "open chat";
}

/**
 * Where a send's ids are taken. "elsewhere" is another scope, or a chat a page's own chat has
 * replaced: its turn runs there, without this panel (ADR-232, decision 10). A "replaced first
 * send" is one whose record a later new chat's first send took over, before a page left that.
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
}): "open chat" | "left first send" | "replaced first send" | "elsewhere" {
  if (!inScope) return "elsewhere";
  if (isLeftFirstSend({ store, firstSendId })) return "left first send";
  if (isReplacedFirstSend({ store, firstSendId })) return "replaced first send";
  if (isFirstSendLeft(store) && sentTo !== store.activeConversationId) return "elsewhere";
  return "open chat";
}

/** Another chat's send since the left one keeps its own words here, for its own failure. */
function forgetLeftFirstSendText({
  store,
  lastSentTextRef,
}: {
  store: LangyStoreState;
  lastSentTextRef: RefObject<string | null>;
}): void {
  if (lastSentTextRef.current === store.awaitingFirstSend?.text) lastSentTextRef.current = null;
}

/** The left first send's ids landed: its conversation is noted, never opened here. */
function landLeftFirstSend({
  ids,
  lastSentTextRef,
}: {
  ids: TurnIds;
  lastSentTextRef: RefObject<string | null>;
}): void {
  const store = useLangyStore.getState();
  forgetLeftFirstSendText({ store, lastSentTextRef });
  useLangyMessageQueue.getState().adoptLeftFirstSend(ids.conversationId);
  store.noteLeftFirstSend(ids);
}

/** The left first send failed: no failure shows here, and its words wait held in the new chat. */
function handBackLeftFirstSend({
  lastSentTextRef,
}: {
  lastSentTextRef: RefObject<string | null>;
}): void {
  const store = useLangyStore.getState();
  const text = store.awaitingFirstSend?.text;
  forgetLeftFirstSendText({ store, lastSentTextRef });
  if (text) holdUnsent({ text, conversationId: null });
  useLangyMessageQueue.getState().returnLeftFirstSend();
  store.abandonLeftFirstSend();
}

/**
 * Takes a send's ids that belong elsewhere, and answers whether they open in the chat on screen.
 * Adopted here, another project's conversation reads as not found and its turn pins the composer
 * on "working" (the scope change already settled this one).
 */
function opensInOpenChat({
  ids,
  sent,
  lastSentTextRef,
  strand,
}: {
  ids: TurnIds;
  sent: { scope: LangyScope | null; from: string; to: string | null; firstSendId: number | null };
  lastSentTextRef: RefObject<string | null>;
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
  if (destination === "left first send") {
    landLeftFirstSend({ ids, lastSentTextRef });
    return false;
  }
  // Nothing of it is on screen: stranding, or dropping the held words, would hit the page's send.
  if (destination === "replaced first send") return false;
  if (destination === "elsewhere") {
    // Its turn runs where it was sent, so the words are not handed back as a draft here.
    lastSentTextRef.current = null;
    strand();
    return false;
  }
  return true;
}

/**
 * A page's chat shows none of the first send it left, and the new chat's queue waits with that
 * send. Watched here: the store records the leave but reaches neither the queue nor the engine.
 */
function setAsideWhenPageLeavesFirstSend(strand: () => void): () => void {
  return useLangyStore.subscribe((state, previous) => {
    if (!isFirstSendLeft(state) || isFirstSendLeft(previous)) return;
    useLangyMessageQueue.getState().setAsideForLeftFirstSend();
    strand();
  });
}

/** The per-turn bookkeeping the transport and the panel share. */
export interface LangyPanelTurnRefs {
  /** The turn's request inputs, read at SEND time (so `regenerate()` carries them too). */
  turnContextRef: RefObject<LangyTurnRequestContext | null>;
  /** The text of the send in flight, held so a failure can hand it back. */
  lastSentTextRef: RefObject<string | null>;
  /** The turn this tab's own send started. */
  dispatchedTurnIdRef: RefObject<string | null>;
  /** The adopted turn this tab already reattached to. */
  resumedTurnIdRef: RefObject<string | null>;
  /** Told once which conversation a queued kickoff's send created, then cleared. */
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
}: {
  projectId: string | undefined;
  organizationId: string | undefined;
  actionHandlersRef?: RefObject<LangyUiActionHandlers>;
}) {
  const utils = api.useUtils();
  const router = useRouter();
  const turnContextRef = useRef<LangyTurnRequestContext | null>(null);
  const lastSentTextRef = useRef<string | null>(null);
  const sentScopeRef = useRef<LangyScope | null>(null);
  const sendStrandedRef = useRef<(() => void) | null>(null);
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
          return ctx;
        },
        onSendStart: () => {
          const store = useLangyStore.getState();
          sentScopeRef.current = store.activeConversationScope;
          // What a first send asks to be is read now: a page later picks for its own chat.
          return store.recordSend({
            visibility: turnContextRef.current?.visibility,
            text: lastSentTextRef.current,
          });
        },
        onIds: ({ conversationId, turnId, projectId: sentFrom, sentTo, firstSendId }) => {
          // The conversation exists either way, so a kickoff still learns which one it made.
          const named = kickoffNamedRef.current;
          kickoffNamedRef.current = null;
          named?.(conversationId);
          const opens = opensInOpenChat({
            ids: { conversationId, turnId },
            sent: { scope: sentScopeRef.current, from: sentFrom, to: sentTo, firstSendId },
            lastSentTextRef,
            strand: () => sendStrandedRef.current?.(),
          });
          if (!opens) return false;
          useLangyStore.getState().beginTurn({
            conversationId,
            turnId,
            visibility: turnContextRef.current?.visibility,
          });
          dispatchedTurnIdRef.current = turnId;
          // The words are a bubble on screen now, so they are no longer a
          // draft to hand back.
          lastSentTextRef.current = null;
          navigatedInstructionsRef.current = new Set();
          uiActionSeenRef.current = new Set();
          return true;
        },
        onSendFailed: ({ firstSendId }) => {
          const store = useLangyStore.getState();
          const destination = failureDestination({ store, firstSendId });
          if (destination === "left first send") handBackLeftFirstSend({ lastSentTextRef });
          return destination !== "open chat";
        },
        getResumeTarget: () => currentResumeTarget(turnContextRef.current?.projectId),
        onNavigate: (entry) =>
          followNavigateInstruction({
            entry,
            seen: navigatedInstructionsRef.current,
            router: routerRef.current,
          }),
        onUiAction: (entry) => {
          if (isUiActionChannelClosedRef.current) return;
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
    [utils, actionHandlersRef],
  );

  useEffect(() => setAsideWhenPageLeavesFirstSend(() => sendStrandedRef.current?.()), []);

  const refs: LangyPanelTurnRefs = {
    turnContextRef,
    lastSentTextRef,
    dispatchedTurnIdRef,
    resumedTurnIdRef,
    kickoffNamedRef,
    sendStrandedRef,
  };
  return { transport, refs };
}
