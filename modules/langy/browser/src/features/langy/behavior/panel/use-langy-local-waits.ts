import { showErrorToast } from "@langwatch/browser-host/errors";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import { generate } from "@langwatch/ksuid";
import {
  type LangyChoiceSelection,
  type LangyDerivedChoicesCard,
  type LangyEventCursor,
  renderLangyChoiceSelectionText,
} from "@langwatch/langy-contract";
import { type RefObject, useCallback, useEffect, useMemo, useRef } from "react";

import { api } from "../../../../behavior/langy-api.ts";
import { useLangyLocalControlStore } from "../../../../behavior/langy-local-control.store.ts";
import { selectConversationReadable, useLangyStore } from "../../../../behavior/langy.store.ts";
import {
  langyPermissionCards,
  langyQuestionCards,
  langyQuestionWaitsByToolCall,
  langyAnswerStartsNextTurn,
  routeLangyChoiceAnswer,
  routeLangyQuestionRefusal,
} from "../../../../model/langy-local-waits.ts";
import { parseLangyLocalWorkspace } from "../../../../model/langy-local-workspace.ts";
import {
  type LangyQueuedMessage,
  useLangyMessageQueue,
} from "../../../composer/behavior/langy-message-queue.store.ts";
import { useLangyLocalRecord } from "../data/use-langy-local-record.ts";
import { presentReadError } from "./use-langy-panel-errors.ts";
import type { LangyPanelSend } from "./use-langy-panel-send.ts";

const RECORD_UNAVAILABLE = {
  kind: "langy_record_unavailable",
  title: "This conversation could not be loaded",
  description: "Anything it is waiting for you to answer is not on screen. Try again in a moment.",
};

/**
 * The developer's own machine (ADR-129): local cards read from the durable record, the folded
 * turn document, and this browser's own live wait entries, merged by a rule that only ever moves a
 * card forward. A record that cannot be read is said out loud, never read as Langy being slow.
 */
export function useLangyLocalWaits({
  projectId,
  activeConversationId,
  eventCursor,
}: {
  projectId: string | undefined;
  activeConversationId: string | null;
  eventCursor: LangyEventCursor | null;
}) {
  const turnToolCalls = useLangyStore((s) => s.turnProjection.turn?.ToolCalls ?? null);
  const liveWaits = useLangyLocalControlStore((s) => s.waits);
  // The messages poll moves the cursor while a turn runs, so the record follows at its pace.
  const localRecord = useLangyLocalRecord({
    projectId,
    conversationId: activeConversationId,
    cursor: eventCursor,
  });
  const record = localRecord.waits;
  const recordErrorPresentation = useMemo(
    () =>
      localRecord.isError
        ? presentReadError({ error: localRecord.error, fallback: RECORD_UNAVAILABLE })
        : null,
    [localRecord.isError, localRecord.error],
  );

  const sources = useMemo(
    () => ({ record, toolCalls: turnToolCalls, live: liveWaits }),
    [record, turnToolCalls, liveWaits],
  );
  const permissionCards = useMemo(() => langyPermissionCards(sources), [sources]);
  const questionWaits = useMemo(() => langyQuestionWaitsByToolCall(sources), [sources]);
  // A settled question is settled in the WAIT and nowhere else: answering one
  // writes no selection into the transcript.
  const questionCards = useMemo(() => langyQuestionCards(sources), [sources]);
  const questionCardsByToolCall = useMemo(
    () =>
      new Map(
        questionCards.flatMap((card) =>
          card.toolCallId ? [[card.toolCallId, card] as const] : [],
        ),
      ),
    [questionCards],
  );

  // A card holding the turn changes what the waiting line and the composer say. Read off the
  // cards: they keep an answer given here that names no tool call, which `questionWaits` drops.
  const awaitingAnswer =
    permissionCards.some((card) => card.status === "pending") ||
    questionCards.some((card) => card.toolCallId !== null && card.status === "pending");

  // The live entries belong to one conversation; opening another drops them.
  useEffect(() => {
    useLangyLocalControlStore.getState().reset(activeConversationId);
  }, [activeConversationId]);

  const readable = useLangyStore((s) => selectConversationReadable(s, activeConversationId));
  const localWorkspace = api.langy.getLocalWorkspace.useQuery(
    { projectId: projectId ?? "", conversationId: activeConversationId ?? "" },
    { select: parseLangyLocalWorkspace, enabled: !!projectId && readable },
  );

  return {
    turnToolCalls,
    recordErrorPresentation,
    refetchRecord: localRecord.refetch,
    permissionCards,
    questionWaits,
    questionCards,
    questionCardsByToolCall,
    awaitingAnswer,
    workspace: localWorkspace.data,
    /** The folder read has answered once, so the waits above are a baseline, not a guess. */
    workspaceFetched: localWorkspace.isFetched,
    /** The conversation record has answered once, the other source the waiting cards read. */
    recordFetched: localRecord.isFetched,
    // The ask holding the turn is open in the sharing terminal too, so both places are named.
    terminalConnected: localWorkspace.data?.connected === true,
  };
}

type ChoiceAnswer = { selection: LangyChoiceSelection; card: LangyDerivedChoicesCard };

/** The option labels a selection picked, in the card's words. */
function selectedLabels({ selection, card }: ChoiceAnswer): string[] {
  const labelById = new Map(card.options.map((option) => [option.id, option.label]));
  return selection.optionIds.flatMap((id) => {
    const label = labelById.get(id);
    return label ? [label] : [];
  });
}

/** A click as the message it is sent as, kept whole so a refused send can give it back. */
function clickMessage(
  click: Pick<LangyQueuedMessage, "conversationId" | "text"> & { selection: LangyChoiceSelection },
): LangyQueuedMessage {
  return { ...click, id: generate("langy").toString(), images: [] };
}

/**
 * A click made while a turn runs waits in the conversation's queue, with the card it was on, and
 * goes as the follow-up turn. A card is queued once, and Stop holds it like anything queued.
 */
function queueSelection({
  conversationId,
  text,
  selection,
  isStopped,
}: {
  conversationId: string | null;
  text: string;
  selection: LangyChoiceSelection;
  /** The person pressed Stop on the turn the click was made in. */
  isStopped: boolean;
}) {
  const queue = useLangyMessageQueue.getState();
  const isQueued = queue.messages.some(
    (queued) =>
      queued.conversationId === conversationId && queued.selection?.blockId === selection.blockId,
  );
  if (isQueued) return;
  queue.enqueue(clickMessage({ conversationId, text, selection }));
  if (isStopped) queue.hold(conversationId);
}

/** The turn a click was made in, followed until the click is recorded. */
interface ClickedTurn {
  conversationId: string | null;
  /** A turn ran when the person clicked, so the click is that turn's follow-up. */
  wasRunning: boolean;
  isStopped: boolean;
}

function clickedTurnNow({ isBusy }: { isBusy: boolean }): ClickedTurn {
  const { activeConversationId: conversationId, turnPhase } = useLangyStore.getState();
  return {
    conversationId,
    wasRunning: isBusy || turnPhase !== "idle",
    isStopped: turnPhase === "stopping",
  };
}

/** Marks a click still being recorded when Stop is pressed on the turn it was made in. */
function useStopReachesClicks(clicks: RefObject<ReadonlyMap<string, ClickedTurn>>) {
  useEffect(
    () =>
      useLangyStore.subscribe((state, previous) => {
        if (state.turnPhase !== "stopping" || previous.turnPhase === "stopping") return;
        for (const click of clicks.current.values()) {
          if (click.conversationId === state.activeConversationId) click.isStopped = true;
        }
      }),
    [clicks],
  );
}

/** An answer the wait took; one no tool call is waiting on also starts the next turn. */
function settleAnswered({
  settle,
  startsNextTurn,
  send,
}: {
  settle: (status: "answered") => void;
  startsNextTurn: boolean;
  send: () => void;
}) {
  settle("answered");
  if (startsNextTurn) send();
}

/** A refused wait answer: a real failure is shown, a settled wait never answers twice. */
function settleRefusedAnswer({
  error,
  settle,
  retry,
  sendAsMessage,
}: {
  error: unknown;
  settle: (status: "answered" | "expired") => void;
  retry: () => void;
  sendAsMessage: () => void;
}) {
  const refusal = routeLangyQuestionRefusal(readHandledError(error));
  if (refusal.kind === "failed") {
    retry();
    showErrorToast({ error, fallbackTitle: "Could not send your answer" });
    return;
  }
  if (refusal.kind === "answered") {
    settle("answered");
    return;
  }
  settle("expired");
  sendAsMessage();
}

/**
 * Answers a choices card. A question asked MID-TURN goes back to its wait (the turn keeps its
 * plan, nothing is sent); anything else — including a wait that already expired — rides the send
 * path as the next user message (ADR-060 §6). Kept stable, since it reaches every message.
 */
export function useLangyChoiceAnswer({
  projectId,
  isBusy,
  questionWaits,
  send,
}: {
  projectId: string | undefined;
  isBusy: boolean;
  questionWaits: ReturnType<typeof langyQuestionWaitsByToolCall>;
  /** The panel's own send, which gives the click back when it is refused. */
  send: LangyPanelSend;
}) {
  const answerQuestion = api.langy.answerQuestion.useMutation();
  const implementationRef = useRef<(answer: ChoiceAnswer) => void>(() => undefined);
  const answeringWaits = useRef(new Map<string, ClickedTurn>());
  useStopReachesClicks(answeringWaits);

  const sendAsMessage = ({
    clicked: { conversationId, wasRunning, isStopped },
    answer: { selection, card },
  }: {
    clicked: ClickedTurn;
    answer: ChoiceAnswer;
  }) => {
    const text = renderLangyChoiceSelectionText({
      selection,
      optionLabelById: new Map(card.options.map((option) => [option.id, option.label])),
    });
    // Read now: since the click another turn may have started, or another conversation been opened.
    const now = clickedTurnNow({ isBusy });
    if (wasRunning || now.wasRunning || now.conversationId !== conversationId) {
      queueSelection({ conversationId, text, selection, isStopped });
      return;
    }
    void send(text, {
      queued: [clickMessage({ conversationId, text, selection })],
      keepDraft: true,
    });
  };

  const answerWait = ({
    clicked,
    conversationId,
    waitId,
    answer,
  }: {
    clicked: ClickedTurn;
    conversationId: string;
    waitId: string;
    answer: ChoiceAnswer;
  }) => {
    if (!projectId) return;
    // The card stays open until the answer lands, so a second click must not answer twice.
    if (answeringWaits.current.has(waitId)) return;
    const followUp = langyAnswerStartsNextTurn({
      blockId: answer.selection.blockId,
      waitId,
    });
    answeringWaits.current.set(waitId, clicked);
    const settle = (status: "answered" | "expired") =>
      useLangyLocalControlStore.getState().settleWait({ waitId, kind: "question", status });
    const { selection, card } = answer;
    const other = selection.otherText !== undefined ? { other: selection.otherText } : {};
    // Each click settles on its own promise: callbacks given to `mutate` run for the last one only.
    void answerQuestion
      .mutateAsync({
        projectId,
        conversationId,
        waitId,
        answers: [{ question: card.question, selected: selectedLabels(answer), ...other }],
      })
      .then(
        () =>
          settleAnswered({
            settle,
            startsNextTurn: followUp,
            send: () => sendAsMessage({ clicked, answer }),
          }),
        (error: unknown) =>
          settleRefusedAnswer({
            error,
            settle,
            retry: () => answeringWaits.current.delete(waitId),
            sendAsMessage: () => sendAsMessage({ clicked, answer }),
          }),
      );
  };

  implementationRef.current = (answer) => {
    if (!projectId) return;
    const clicked = clickedTurnNow({ isBusy });
    const { conversationId } = clicked;
    const route = routeLangyChoiceAnswer({
      blockId: answer.selection.blockId,
      waits: questionWaits,
    });
    if (conversationId && route.kind === "wait") {
      answerWait({ clicked, conversationId, waitId: route.waitId, answer });
      return;
    }
    sendAsMessage({ clicked, answer });
  };

  return useCallback((answer: ChoiceAnswer) => implementationRef.current(answer), []);
}
