import { showErrorToast } from "@langwatch/browser-host/errors";
import { useRouter } from "@langwatch/browser-host/use-router";
import { useFeatureFlag } from "@langwatch/feature-flag-client";
import { FrontendFlags } from "@langwatch/feature-flag-contract";
import type { LangyConversationVisibility, LangyResourceContext } from "@langwatch/langy-contract";
import { nowInstant } from "@langwatch/time";
import { type RefObject, useMemo, useRef } from "react";

import {
  api,
  type LangyStreamWireEntry,
  type LangyTrpcClient,
} from "../../../../behavior/langy-api.ts";
import { useLangyLocalControlStore } from "../../../../behavior/langy-local-control.store.ts";
import {
  isSendShown,
  isTurnInPanelScope,
  type LangyAwaitingSend,
  type LangyContextChip,
  useLangyStore,
} from "../../../../behavior/langy.store.ts";
import { navigateDedupKey, reserveNavigate } from "../../../../model/langy-navigate-dedup.ts";
import { executeUiAction } from "../../../../model/ui-actions/execute-ui-action.ts";
import { type LangyUiActionHandlers } from "../../../../model/ui-actions/langy-ui-action-types.ts";
import { isOnPageOwningAction } from "../../../../model/ui-actions/manifest-routes.ts";
import {
  parkedQueueKey,
  useLangyMessageQueue,
} from "../../../composer/behavior/langy-message-queue.store.ts";
import {
  createLangyChatTransport,
  type LangyTurnRequestContext,
  type LangyTurnSettleReason,
  type LangyTurnSignalEntry,
} from "../logic/langy-chat-transport.ts";
import { isInternalHref } from "../logic/spa-link.ts";
import { useLangyDevLog } from "../stores/langy-dev-log.ts";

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
type LangyTurnIds = { conversationId: string; turnId: string; projectId: string };

/**
 * Where a send's ids belong: `elsewhere` when the panel moved to another scope, `here` when it
 * still shows exactly what the send left from, else `left` (ADR-232, decision 10).
 */
function sendLanding({
  state,
  projectId,
}: {
  state: LangyStoreState;
  projectId: string;
}): "elsewhere" | "left" | "here" {
  const sentScope = state.awaitingSend?.scope ?? null;
  const scope = state.activeConversationScope;
  if (!isTurnInPanelScope({ sentScope, scope, projectId })) return "elsewhere";
  return isSendShown(state) ? "here" : "left";
}

/** A send the panel left keeps what it was owed: the messages queued behind it, and its Stop. */
function keepWithLeftSend({
  client,
  sent,
  ids,
}: {
  client: LangyTrpcClient;
  sent: LangyAwaitingSend;
  ids: LangyTurnIds;
}): void {
  const from = sent.conversationId === null ? parkedQueueKey(sent.startOvers) : ids.conversationId;
  useLangyMessageQueue.getState().moveHeld({ from, to: ids.conversationId });
  if (!sent.stopPending) return;
  void client.langy.stopTurn.mutate(ids).catch(() => undefined);
}

/** The send's ids landed where the panel is not: the send's own things go with it, not here. */
function leaveSend({
  client,
  landing,
  ids,
  strand,
}: {
  client: LangyTrpcClient;
  landing: "elsewhere" | "left";
  ids: LangyTurnIds;
  strand: () => void;
}): void {
  const store = useLangyStore.getState();
  const sent = store.awaitingSend;
  if (landing === "elsewhere") store.forgetSend();
  else store.sendLeft({ conversationId: ids.conversationId });
  if (landing === "left" && sent) keepWithLeftSend({ client, sent, ids });
  // A new chat drops the bubble that went with the send; another open chat keeps its own.
  if (landing === "elsewhere" || store.activeConversationId === null) strand();
}

/** A send that failed before its ids: a first send the panel left hands its queue back, held. */
function forgetFailedSend(): void {
  const store = useLangyStore.getState();
  const sent = store.awaitingSend;
  if (sent?.conversationId === null && !isSendShown(store)) {
    useLangyMessageQueue.getState().moveHeld({ from: parkedQueueKey(sent.startOvers), to: null });
  }
  store.forgetSend();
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
        // What a create asks to be is read now: a later pick changes the context, not this send.
        onSendStart: () =>
          useLangyStore.getState().startSend({ visibility: turnContextRef.current?.visibility }),
        onSendFailed: forgetFailedSend,
        onIds: (ids) => {
          const { conversationId, turnId } = ids;
          // The conversation exists either way, so a kickoff still learns which one it made.
          const named = kickoffNamedRef.current;
          kickoffNamedRef.current = null;
          named?.(conversationId);
          const store = useLangyStore.getState();
          const sent = store.awaitingSend;
          // Adopted after a scope move, the other project's conversation reads as not found;
          // adopted after a start-over, it would take the page's words (ADR-232, decision 10).
          const landing = sendLanding({ state: store, projectId: ids.projectId });
          if (landing !== "here") {
            // Its turn runs where it was sent, so the words are not handed back as a draft here.
            lastSentTextRef.current = null;
            const strand = () => sendStrandedRef.current?.();
            leaveSend({ client: utils.client, landing, ids, strand });
            return false;
          }
          store.beginTurn({ conversationId, turnId, visibility: sent?.visibility });
          // A Stop kept while the panel was on another chat goes out now the turn has an id.
          if (sent?.stopPending) store.requestStop({ dispatched: false });
          dispatchedTurnIdRef.current = turnId;
          // The words are a bubble on screen now, so they are no longer a
          // draft to hand back.
          lastSentTextRef.current = null;
          navigatedInstructionsRef.current = new Set();
          uiActionSeenRef.current = new Set();
          return true;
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
