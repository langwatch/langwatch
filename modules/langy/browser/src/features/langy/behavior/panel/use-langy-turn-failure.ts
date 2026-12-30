import { useRouter } from "@langwatch/browser-host/use-router";
import {
  LANGY_CONVERSATION_TURN_STATUS,
  type LangyEventCursor,
  type LangyMessageDto,
} from "@langwatch/langy-contract";
import type { UIMessage } from "ai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { api } from "../../../../behavior/langy-api.ts";
import { useLangyStore } from "../../../../behavior/langy.store.ts";
import {
  type InterruptedTurn,
  isLiveErrorOnRunningTurn,
  isTurnErrorOutlived,
} from "../../model/logic/outlived-turn-error.ts";
import {
  explainLangyError,
  GATEWAY_BUDGETS_HREF,
  type LangyErrorPresentation,
  MODEL_PROVIDERS_SETTINGS_HREF,
  readLangyStreamError,
  resolveLiveTurnError,
} from "../logic/langy-error-explainer.ts";
import { turnHadSideEffects, useLangyTurnRecovery } from "../use-langy-turn-recovery.ts";
import type { LangyRestoreUnsent } from "./use-langy-panel-send.ts";

type ErrorActionKind = NonNullable<LangyErrorPresentation["action"]>["kind"];

/** The error actions that open a settings page. */
const SETTINGS_ACTION_HREFS: Partial<Record<ErrorActionKind, string>> = {
  "configure-model": MODEL_PROVIDERS_SETTINGS_HREF,
  "open-budgets": GATEWAY_BUDGETS_HREF,
};

/**
 * The turn's failure: the LIVE one, else the DURABLE one off the conversation fold (so a refresh
 * after a failed turn still explains it). The durable one is suppressed while a turn is in flight:
 * the previous turn's error is not this one's.
 */
function presentTurnError({
  error,
  isBusy,
  durableLastError,
  isTurnStillRunning,
}: {
  error: Error | undefined;
  isBusy: boolean;
  durableLastError: string | null;
  /** The record holds the turn this unnamed error interrupted as running. */
  isTurnStillRunning: (code: string) => boolean;
}): LangyErrorPresentation | null {
  if (error) {
    const domain = resolveLiveTurnError({ error, durableLastError });
    if (isTurnStillRunning(domain.code)) return null;
    // Debug context for the case nothing could name; `meta` is the card's contract, not a log.
    if (domain.code === "unknown") console.warn("[Langy] unclassified turn failure", error.message);
    return explainLangyError(domain);
  }
  if (isBusy || !durableLastError) return null;
  const domain = readLangyStreamError(durableLastError);
  return domain ? explainLangyError(domain) : null;
}

/**
 * Whether an unnamed live error interrupted a turn the record still holds as running. The turn is
 * read off the store once, when the error arrives.
 */
function useLostConnectionCheck({
  error,
  turnActive,
}: {
  error: Error | undefined;
  turnActive: boolean;
}) {
  const recordedTurnId = useLangyStore((s) => s.turnProjection.turnId);
  const recordedStatus = useLangyStore((s) => s.turnProjection.turn?.Status ?? null);
  const [errorTurn, setErrorTurn] = useState<{
    error: Error | undefined;
    turn: InterruptedTurn | null;
  }>({ error: undefined, turn: null });
  if (errorTurn.error !== error) {
    setErrorTurn({ error, turn: error ? interruptedTurnNow() : null });
  }
  const interruptedTurn = errorTurn.error === error ? errorTurn.turn : null;
  const isTurnStillRunning = useCallback(
    (code: string) =>
      isLiveErrorOnRunningTurn({
        errorCode: code,
        interrupted: interruptedTurn,
        turnInFlight: turnActive,
        recorded: { turnId: recordedTurnId, status: recordedStatus },
      }),
    [interruptedTurn, turnActive, recordedTurnId, recordedStatus],
  );
  // The error arrived on a turn the record still runs: the panel goes on following it.
  const followsLostTurn = !!error && !!interruptedTurn && isTurnStillRunning("unknown");
  return { isTurnStillRunning, followsLostTurn };
}

/** Each failure gives back what its send carried, less what the panel's own retry sends again. */
function useUnsentGivenBack({
  turnError,
  willRetry,
  restoreDraftOnFailure,
}: {
  turnError: LangyErrorPresentation | null;
  willRetry: boolean;
  restoreDraftOnFailure: LangyRestoreUnsent;
}) {
  const utils = api.useUtils();
  // Read when the failure arrives: the retry starting is not a second failure.
  const willRetryRef = useRef(willRetry);
  willRetryRef.current = willRetry;
  useEffect(() => {
    if (!turnError) return;
    restoreDraftOnFailure({ willRetry: willRetryRef.current });
    if (turnError.kind === "langy_turn_in_progress") void utils.langy.messages.invalidate();
  }, [turnError, restoreDraftOnFailure, utils]);
}

/**
 * A failed turn, handled rather than only reported: the recovery policy re-drives the kinds that
 * heal themselves; a failure gives the draft back; "Sign in to Codex" swaps the column to setup.
 */
export function useLangyTurnFailure({
  error,
  isBusy,
  turnActive,
  durableLastError,
  messages,
  retryEngineTurn,
  restoreDraftOnFailure,
}: {
  error: Error | undefined;
  isBusy: boolean;
  turnActive: boolean;
  durableLastError: string | null;
  messages: UIMessage[];
  /** The engine's retry, which keeps the failed reply on screen while it re-drives the turn. */
  retryEngineTurn: () => void;
  restoreDraftOnFailure: LangyRestoreUnsent;
}) {
  const { isTurnStillRunning, followsLostTurn } = useLostConnectionCheck({ error, turnActive });
  const turnError = useMemo(
    () => presentTurnError({ error, isBusy, durableLastError, isTurnStillRunning }),
    [error, isBusy, durableLastError, isTurnStillRunning],
  );

  // RE-DRIVE the turn; never RE-POST the message.
  const messageCount = messages.length;
  const retryTurn = useCallback(() => {
    if (messageCount > 0) retryEngineTurn();
  }, [retryEngineTurn, messageCount]);

  const [reconnectCodex, setReconnectCodex] = useState(false);
  // `router` gets a new identity per route change; the handler reads the latest through a ref.
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;
  const onErrorAction = useCallback(
    (kind: ErrorActionKind) => {
      const href = SETTINGS_ACTION_HREFS[kind];
      // router.push keeps the panel mounted, so the failed turn is still there to retry.
      if (href) void routerRef.current.push(href);
      else if (kind === "reconnect-codex") setReconnectCodex(true);
      else if (kind === "retry") retryTurn();
    },
    [retryTurn],
  );

  const recovery = useLangyTurnRecovery({
    errorKind: turnError?.kind ?? null,
    // useChat mints a fresh Error per failure, so its reference IS the failure's identity.
    errorId: error,
    sideEffectsObserved: turnHadSideEffects(messages),
    onRetry: retryTurn,
  });

  // A missing GitHub connection is an unmet prerequisite, not a failure: the connect card
  // goes inline.
  const needsGithubConnect =
    turnError?.render === "suppress" && turnError.action?.kind === "connect-github";

  useUnsentGivenBack({
    turnError,
    willRetry: recovery.willAutoRecover || recovery.isRecovering,
    restoreDraftOnFailure,
  });

  // INVARIANT: between send and a terminal state the column always shows SOMETHING — a working
  // line, a recovering line, a card, or the answer — never blank.
  const interrupted = !!turnError || recovery.isRecovering || needsGithubConnect;
  return {
    liveTurnInFlight: (isBusy || turnActive || followsLostTurn) && !interrupted,
    isSettling: !!turnError || recovery.isRecovering,
    turnError,
    retryTurn,
    onErrorAction,
    recovery,
    needsGithubConnect,
    reconnectCodex,
    setReconnectCodex,
  };
}

/**
 * The GitHub connect card finished: the turn stalled on the missing integration, so it is
 * re-driven once — a double-click on the card must not fire two turns.
 */
export function useLangyGithubRedrive({
  isBusy,
  organizationId,
  retryTurn,
}: {
  isBusy: boolean;
  organizationId: string | undefined;
  retryTurn: () => void;
}) {
  const utils = api.useUtils();
  const redrivenRef = useRef(false);
  useEffect(() => {
    if (isBusy) redrivenRef.current = false;
  }, [isBusy]);
  return useCallback(() => {
    void utils.github.getConnectionStatus.invalidate({ organizationId: organizationId ?? "" });
    if (redrivenRef.current) return;
    redrivenRef.current = true;
    retryTurn();
  }, [utils, organizationId, retryTurn]);
}

/** The turn the error arrived in, read off the store at that moment. */
function interruptedTurnNow(): InterruptedTurn | null {
  const { activeTurnId, turnProjection } = useLangyStore.getState();
  if (!activeTurnId) return null;
  const recordedHere = turnProjection.turnId === activeTurnId;
  return {
    turnId: activeTurnId,
    completedAlready:
      recordedHere && turnProjection.turn?.Status === LANGY_CONVERSATION_TURN_STATUS.COMPLETED,
  };
}

/**
 * A live error the record outlived clears itself: a dropped stream or a stumble while drawing it
 * is not a failed turn. Once the transcript read carries the completed turn, its recorded answer
 * replaces the cut-off one and the card goes. A turn that really failed keeps its card.
 */
export function useLangyOutlivedTurnError({
  error,
  transcriptMessages,
  transcriptCursor,
  isFetchingTranscript,
  clearError,
  applyHistoryToEngine,
}: {
  error: Error | undefined;
  transcriptMessages: LangyMessageDto[];
  transcriptCursor: LangyEventCursor | null;
  isFetchingTranscript: boolean;
  clearError: () => void;
  applyHistoryToEngine: (messages: LangyMessageDto[]) => void;
}) {
  const recorded = useLangyStore((s) => s.turnProjection);
  const interruptedRef = useRef<{ error: Error; turn: InterruptedTurn | null } | null>(null);
  useEffect(() => {
    if (!error) {
      interruptedRef.current = null;
      return;
    }
    const previous = interruptedRef.current;
    const interrupted =
      previous && previous.error === error ? previous : { error, turn: interruptedTurnNow() };
    interruptedRef.current = interrupted;
    if (isFetchingTranscript) return;
    const outlived = isTurnErrorOutlived({
      interrupted: interrupted.turn,
      recorded: {
        turnId: recorded.turnId,
        status: recorded.turn?.Status ?? null,
        cursor: recorded.cursor,
      },
      transcriptCursor,
    });
    if (!outlived) return;
    interruptedRef.current = null;
    applyHistoryToEngine(transcriptMessages);
    clearError();
  }, [
    error,
    recorded,
    transcriptMessages,
    transcriptCursor,
    isFetchingTranscript,
    clearError,
    applyHistoryToEngine,
  ]);
}
