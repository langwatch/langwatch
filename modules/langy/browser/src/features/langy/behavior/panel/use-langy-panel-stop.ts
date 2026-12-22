import { showErrorToast } from "@langwatch/browser-host/errors";
import { toaster } from "@langwatch/design-system/toaster";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import { isSendUnanswered, LANGY_TEAM_CHECK_TIMED_OUT_CODE } from "@langwatch/langy-contract";
import { type RefObject, useCallback, useEffect } from "react";

import { api } from "../../../../behavior/langy-api.ts";
import { useLangyLocalControlStore } from "../../../../behavior/langy-local-control.store.ts";
import { useLangyStore } from "../../../../behavior/langy.store.ts";
import { resolveLangyStopTarget } from "../../../../model/langy-stop-target.ts";
import { useLangyDevLog } from "../stores/langy-dev-log.ts";

type StopTarget = { projectId: string; conversationId: string; turnId: string };

function isTeamCheckTimeout({ error }: { error: unknown }): boolean {
  return readHandledError(error)?.code === LANGY_TEAM_CHECK_TIMED_OUT_CODE;
}

/** The turn kept running: say why, so the presser knows Stop is worth pressing again. */
function toastIfTeamCheckTimedOut({ error }: { error: unknown }): void {
  if (isTeamCheckTimeout({ error })) showErrorToast({ error });
}

/** The stop did not land, so the turn is active again; a timed-out check left it running. */
function abandonRefusedStop({
  error,
  target,
  resumedTurnIdRef,
  resumeStream,
}: {
  error: unknown;
  target: StopTarget;
  resumedTurnIdRef: RefObject<string | null>;
  resumeStream: () => Promise<void>;
}): void {
  toastIfTeamCheckTimedOut({ error });
  const store = useLangyStore.getState();
  store.abandonStop();
  // The local abort cut this tab's stream, but the turn runs on: reattach to it.
  const stillOnTurn =
    store.activeConversationId === target.conversationId && store.activeTurnId === target.turnId;
  if (!isTeamCheckTimeout({ error }) || !stillOnTurn) return;
  // Marked as the adopted-turn resume marks it, so that one does not replay the turn a second time.
  resumedTurnIdRef.current = target.turnId;
  void resumeStream();
}

/** Nothing was sent and nothing is running: a stale click. */
function announceNothingToStop(): void {
  toaster.create({
    title: "Langy",
    description: "There's no answer in progress to stop.",
    type: "info",
    duration: 5000,
  });
}

/**
 * A user Stop is a REAL backend stop (ADR-078): the durable stopped terminal is the
 * confirmation. A stop asked before the server named the turn is KEPT and sent the moment an id
 * exists, from this tab's own send or from the durable record catching up.
 */
export function useLangyPanelStop({
  projectId,
  foldInFlightTurnId,
  stop,
  resumedTurnIdRef,
  resumeStream,
}: {
  projectId: string | undefined;
  foldInFlightTurnId: string | null | undefined;
  /** Aborts this browser's own subscription. */
  stop: () => Promise<void>;
  /** The turn this tab already reattached to, shared with the adopted-turn resume. */
  resumedTurnIdRef: RefObject<string | null>;
  /** Reattaches this browser to the turn's live stream. */
  resumeStream: () => Promise<void>;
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
    (target: StopTarget) => {
      void stop();
      useLangyDevLog.getState().recordOutbound("stop", `stop turn ${target.turnId}`, {
        conversationId: target.conversationId,
        turnId: target.turnId,
        resolution: "dispatch",
      });
      // The answer comes only once the stopped terminal is recorded, so it settles the turn here:
      // a tab that hears no update signal is never left on Stopping. A request that did not
      // land hands the control back.
      void stopTurn
        .mutateAsync({
          projectId: target.projectId,
          conversationId: target.conversationId,
          turnId: target.turnId,
        })
        .then(
          () => {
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
            void utils.langy.messages.invalidate({
              projectId: target.projectId,
              conversationId: target.conversationId,
            });
          },
          (error: unknown) => abandonRefusedStop({ error, target, resumedTurnIdRef, resumeStream }),
        );
    },
    [stop, resumedTurnIdRef, resumeStream, stopTurn, utils],
  );

  const handleStop = useCallback(() => {
    const store = useLangyStore.getState();
    const target = resolveStopTarget();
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
  }, [resolveStopTarget, dispatchStop]);

  const stopPending = useLangyStore((s) => s.stopPending);
  const localTurnId = useLangyStore((s) => s.activeTurnId);
  useEffect(() => {
    if (!stopPending) return;
    const target = resolveStopTarget();
    if (target.kind !== "dispatch") return;
    useLangyStore.getState().stopDispatched();
    dispatchStop(target);
  }, [stopPending, localTurnId, resolveStopTarget, dispatchStop]);

  return handleStop;
}
