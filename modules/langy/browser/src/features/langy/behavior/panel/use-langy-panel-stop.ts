import { toaster } from "@langwatch/design-system/toaster";
import { isSendUnanswered } from "@langwatch/langy-contract";
import { useCallback, useEffect } from "react";

import { api } from "../../../../behavior/langy-api.ts";
import { useLangyLocalControlStore } from "../../../../behavior/langy-local-control.store.ts";
import { useLangyStore } from "../../../../behavior/langy.store.ts";
import {
  type LangyStopTarget,
  resolveLangyStopTarget,
} from "../../../../model/langy-stop-target.ts";
import { useLangyDevLog } from "../stores/langy-dev-log.ts";

type StopTarget = { projectId: string; conversationId: string; turnId: string };
/** A stop to send; `streamsHere: false` is a turn whose stream never opened in this tab. */
type StopRequest = StopTarget & { streamsHere?: boolean };

/** Nothing was sent and nothing is running: a stale click. */
function announceNothingToStop(): void {
  toaster.create({
    title: "Langy",
    description: "There's no answer in progress to stop.",
    type: "info",
    duration: 5000,
  });
}

type LangyStoreState = ReturnType<typeof useLangyStore.getState>;
type MessagesScope = { projectId: string; conversationId: string };
/** What the open conversation's record says runs in it; `conversationId` null until it is read. */
type FoldRead = {
  conversationId: string | null;
  isTurnInFlight: boolean;
  inFlightTurnId: string | null;
};

/** The record of the kept Stop's conversation runs that turn no longer. */
function keptTurnEnded({
  kept,
  fold,
}: {
  kept: { conversationId: string; turnId: string } | null;
  fold?: FoldRead;
}): boolean {
  if (!kept || !fold || kept.conversationId !== fold.conversationId) return false;
  return !fold.isTurnInFlight || (!!fold.inFlightTurnId && fold.inFlightTurnId !== kept.turnId);
}

/**
 * The answer comes only once the stopped terminal is recorded, so it settles the turn here: a
 * tab that hears no update signal is never left on Stopping.
 */
function settleStoppedTurn({
  target,
  invalidateMessages,
}: {
  target: StopRequest;
  invalidateMessages: (scope: MessagesScope) => void;
}): void {
  // Scoped to the stopped turn, so it holds even when the tab has moved on.
  useLangyLocalControlStore.getState().cancelTurnWaits({
    conversationId: target.conversationId,
    turnId: target.turnId,
  });
  const store = useLangyStore.getState();
  // Another conversation, or a newer turn (even one still unnamed after
  // beginSend), keeps its own live lines.
  const tabMovedOn =
    store.activeConversationId !== target.conversationId ||
    isSendUnanswered(store) ||
    (store.activeTurnId !== null && store.activeTurnId !== target.turnId);
  if (!tabMovedOn) {
    store.resetTurnSignals();
    store.settleTurn(target.turnId);
  }
  invalidateMessages({ projectId: target.projectId, conversationId: target.conversationId });
}

/** A stop request that did not land hands the control back. */
function handBackFailedStop(target: StopRequest): void {
  const store = useLangyStore.getState();
  // A left send's Stop is not the open chat's, whose own Stopping stays as it is.
  if (target.streamsHere === false) store.leftTurnStopFailed(target);
  else store.abandonStop();
}

/** A Stop press: sends the stop when the turn is named, otherwise keeps it until it is. */
function routeStopPress({
  store,
  target,
  retryLeftStop,
  dispatchStop,
}: {
  /** Read before the press changed anything. */
  store: LangyStoreState;
  target: LangyStopTarget;
  retryLeftStop: (args: { unlessTurnId: string | null }) => void;
  dispatchStop: (request: StopRequest) => void;
}): void {
  retryLeftStop({ unlessTurnId: target.kind === "dispatch" ? target.turnId : null });
  if (target.kind === "dispatch") {
    store.requestStop({ dispatched: true });
    dispatchStop(target);
    return;
  }
  // Tape the ask that could not go out yet: the inspector shows what this client TRIED.
  useLangyDevLog.getState().recordOutbound("stop", `stop turn ${store.activeTurnId ?? "?"}`, {
    conversationId: store.activeConversationId,
    turnId: store.activeTurnId,
    resolution: target.reason,
  });
  if (store.turnPhase === "idle") {
    announceNothingToStop();
    return;
  }
  store.requestStop({ dispatched: false });
}

/**
 * A Stop pressed during a first send a page then left goes out once its ids land (ADR-232). One
 * that did not land goes out again with the next Stop press, until its turn ends; returns that
 * retry.
 */
function useStopLeftFirstSend({
  projectId,
  dispatchStop,
  fold,
}: {
  projectId: string | undefined;
  dispatchStop: (request: StopRequest) => void;
  fold?: FoldRead;
}) {
  const send = useCallback(
    ({ conversationId, turnId }: { conversationId: string; turnId: string }) => {
      if (!projectId) return;
      useLangyStore.getState().leftTurnStopSent();
      // The open chat's stream is its own: the left send never streamed here.
      dispatchStop({ projectId, conversationId, turnId, streamsHere: false });
    },
    [projectId, dispatchStop],
  );
  const left = useLangyStore((s) => s.leftTurnToStop);
  useEffect(() => {
    // A failed one waits for a press, so a server refusing it is not asked again in a loop.
    if (left && !left.failed) send(left);
  }, [left, send]);
  const ended = keptTurnEnded({ kept: left, fold });
  useEffect(() => {
    if (ended) useLangyStore.getState().leftTurnStopSent();
  }, [ended]);
  return useCallback(
    ({ unlessTurnId }: { unlessTurnId: string | null }) => {
      const kept = useLangyStore.getState().leftTurnToStop;
      if (!kept?.failed) return;
      // The open chat's own Stop already names that turn.
      if (kept.turnId === unlessTurnId) useLangyStore.getState().leftTurnStopSent();
      else send(kept);
    },
    [send],
  );
}

/**
 * A user Stop is a REAL backend stop (ADR-078): the durable stopped terminal is the
 * confirmation. A stop asked before the server named the turn is KEPT and sent the moment an id
 * exists, from this tab's own send or from the durable record catching up.
 */
export function useLangyPanelStop({
  projectId,
  foldInFlightTurnId,
  fold,
  stop,
}: {
  projectId: string | undefined;
  foldInFlightTurnId: string | null | undefined;
  /** The open conversation's record; a kept left-send Stop whose turn it ends is dropped. */
  fold?: FoldRead;
  /** Aborts this browser's own subscription. */
  stop: () => Promise<void>;
}) {
  const stopTurn = api.langy.stopTurn.useMutation();
  const utils = api.useUtils();

  // This tab's own live turn if it has one, otherwise the turn the durable
  // record names — read from the store at call time to dodge a stale closure.
  const resolveStopTarget = useCallback(() => {
    const store = useLangyStore.getState();
    return resolveLangyStopTarget({
      projectId,
      conversationId: store.activeConversationId,
      localTurnId: store.activeTurnId,
      localSettledTurnId: store.settledTurnId,
      localSendPending: isSendUnanswered(store),
      durableTurnId: foldInFlightTurnId ?? null,
    });
  }, [projectId, foldInFlightTurnId]);

  // Only ONCE THE TURN IS NAMED does the local abort run: during the send it
  // would kill the very request about to answer with the ids this stop needs.
  const dispatchStop = useCallback(
    (target: StopRequest) => {
      if (target.streamsHere !== false) void stop();
      useLangyDevLog.getState().recordOutbound("stop", `stop turn ${target.turnId}`, {
        conversationId: target.conversationId,
        turnId: target.turnId,
        resolution: "dispatch",
      });
      void stopTurn
        .mutateAsync({
          projectId: target.projectId,
          conversationId: target.conversationId,
          turnId: target.turnId,
        })
        .then(
          () =>
            settleStoppedTurn({
              target,
              invalidateMessages: (scope) => void utils.langy.messages.invalidate(scope),
            }),
          () => handBackFailedStop(target),
        );
    },
    [stop, stopTurn, utils],
  );

  const stopPending = useLangyStore((s) => s.stopPending);
  const localTurnId = useLangyStore((s) => s.activeTurnId);
  useEffect(() => {
    if (!stopPending) return;
    const target = resolveStopTarget();
    if (target.kind !== "dispatch") return;
    useLangyStore.getState().stopDispatched();
    dispatchStop(target);
  }, [stopPending, localTurnId, resolveStopTarget, dispatchStop]);

  const retryLeftStop = useStopLeftFirstSend({ projectId, dispatchStop, fold });

  const handleStop = useCallback(() => {
    const store = useLangyStore.getState();
    const target = resolveStopTarget();
    routeStopPress({ store, target, retryLeftStop, dispatchStop });
  }, [resolveStopTarget, dispatchStop, retryLeftStop]);

  return handleStop;
}
