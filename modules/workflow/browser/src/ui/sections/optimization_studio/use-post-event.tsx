import {
  describeError,
  showErrorToast,
  isHandledByGlobalHandler,
} from "@langwatch/browser-host/errors";
import { fetchSSE } from "@langwatch/browser-host/fetch-sse";
import { usePageVisibility } from "@langwatch/browser-host/page-visibility";
import { toaster } from "@langwatch/browser-host/toaster";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import { createLogger } from "@langwatch/observability/browser";
import { nowEpochMs, nowInstant } from "@langwatch/time";
import type {
  BaseComponent,
  StudioClientEvent,
  StudioServerEvent,
} from "@langwatch/workflow-contract";
import { useCallback, useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { useOrganizationTeamProject } from "../../../behavior/studio-host/use-organization-team-project.ts";
import { useWorkflowStore } from "../../../behavior/use-workflow-store.ts";
import {
  type CodedExecutionFailure,
  type WorkflowStore,
} from "../../../behavior/workflow-store.ts";
import { explainExecutionStateError, reportableExecutionFailure } from "./execution-state-error.ts";

const logger = createLogger("langwatch:wizard:usePostEvent");
let pythonDisconnectedTimeout: NodeJS.Timeout | null = null;

/** A run's access still being set up while the worker catches up: wait, then send it again. */
const PENDING_ACCESS_CODE = "authz_grant_not_confirmed";
const PENDING_ACCESS_RESEND_MS = 5_000;
/** Total time a run may stay pending, server waits included, before its error shows. */
const PENDING_ACCESS_BUDGET_MS = 60_000;

/** The engine's code for "somebody pressed stop", not a failure. */
const STOP_ERROR_TYPE = "context_canceled";

/**
 * Whether a failed state is really a cancellation, checked by code first
 * since prose alone would toast a red error for pressing Stop.
 */
function isDeliberateStop(failure: CodedExecutionFailure | undefined): boolean {
  if (failure?.error_type === STOP_ERROR_TYPE) return true;
  const raw = failure?.error?.toLowerCase() ?? "";
  return raw.includes("stopped") || raw.includes("interrupted");
}

export const PostEventProvider = ({ children }: { children: React.ReactNode }) => {
  const { project } = useOrganizationTeamProject();
  const { setSocketStatus, socketStatus } = useWorkflowStore(
    useShallow((state) => ({
      setSocketStatus: state.setSocketStatus,
      socketStatus: state.socketStatus,
    })),
  );
  const { postEvent } = usePostEvent();
  const isVisible = usePageVisibility();

  useEffect(() => {
    // A hidden tab makes no calls; the effect re-arms when it is shown again.
    if (!project || !isVisible) return;

    const pythonReconnect = () => {
      pythonDisconnectedTimeout = setTimeout(() => {
        setSocketStatus("connecting-python");
      }, 10_000);
    };

    const isAlive = () => {
      postEvent({ type: "is_alive", payload: {} });
      if (socketStatus === "connected" && !pythonDisconnectedTimeout) {
        pythonReconnect();
      }
    };

    const interval = setInterval(isAlive, socketStatus === "connecting-python" ? 5_000 : 30_000);

    // Make the first call
    if (socketStatus === "disconnected") {
      isAlive();
      setSocketStatus("connecting-python");
    }

    return () => {
      clearInterval(interval);
    };
  }, [isVisible, postEvent, project, setSocketStatus, socketStatus]);

  return <>{children}</>;
};

/**
 * Pending, not failed: shows the run as waiting and sends the same event again later. False once
 * a resend, taking as long as the last send did, would end past the budget, or the error is
 * anything else, so the usual error path runs.
 */
function resendWhileAccessPending({
  error,
  event,
  firstSentAtMs,
  sentAtMs,
  resend,
  setEvaluationState,
}: {
  error: Error;
  event: StudioClientEvent;
  firstSentAtMs: number;
  sentAtMs: number;
  resend: () => void;
  setEvaluationState: WorkflowStore["setEvaluationState"];
}): boolean {
  if (readHandledError(error)?.code !== PENDING_ACCESS_CODE) return false;
  const nowMs = nowEpochMs();
  const nextAnswerAtMs = nowMs + PENDING_ACCESS_RESEND_MS + (nowMs - sentAtMs);
  if (nextAnswerAtMs - firstSentAtMs > PENDING_ACCESS_BUDGET_MS) return false;
  if (event.type === "execute_evaluation") {
    setEvaluationState({ status: "waiting", run_id: undefined });
  }
  setTimeout(resend, PENDING_ACCESS_RESEND_MS);
  return true;
}

export const usePostEvent = () => {
  const { project } = useOrganizationTeamProject();
  const workflowStore = useWorkflowStore();
  const { socketStatus, setEvaluationState, setComponentExecutionState } = useWorkflowStore(
    useShallow((state) => ({
      socketStatus: state.socketStatus,
      setEvaluationState: state.setEvaluationState,
      setComponentExecutionState: state.setComponentExecutionState,
    })),
  );

  const handleServerMessage = useHandleServerMessage({
    workflowStore,
    alertOnComponent: () => void 0,
  });

  const [isLoading, setIsLoading] = useState(false);
  // The resend calls the latest postEvent, so the callback itself stays stable.
  const postEventRef = useRef<PostEvent | undefined>(undefined);

  const postEvent: PostEvent = useCallback(
    (event: StudioClientEvent, { firstSentAtMs }: { firstSentAtMs?: number } = {}) => {
      if (!project) return;
      const sentAtMs = nowEpochMs();
      const firstSent = firstSentAtMs ?? sentAtMs;

      setIsLoading(true);
      // The heartbeat is nobody's run: what it hears only moves the connection status.
      const isHeartbeat = event.type === "is_alive";

      const onError = (error: Error) => {
        if (isHeartbeat) {
          logger.debug({ error }, "is_alive did not reach the engine");
          return;
        }
        // showErrorToast suppresses the duplicate toast on its own, but the
        // state writes below must be skipped too: a license-limit rejection
        // opens the upgrade modal, and flipping the studio into an error
        // state behind it is not what the user is looking at.
        if (isHandledByGlobalHandler(error)) return;

        const resend = () => postEventRef.current?.(event, { firstSentAtMs: firstSent });
        const isResending = resendWhileAccessPending({
          error,
          event,
          firstSentAtMs: firstSent,
          sentAtMs,
          resend,
          setEvaluationState,
        });
        if (isResending) return;

        showErrorToast({
          error,
          fallbackTitle: "Couldn't run this workflow",
        });

        // Update evaluation state if relevant
        if (event.type === "execute_evaluation") {
          setEvaluationState({
            status: "error",
            run_id: undefined,
            error: describeError({
              error,
              fallbackTitle: "Couldn't run this workflow",
            }),
            timestamps: { finished_at: nowInstant().epochMilliseconds },
          });
        }

        if (event.type === "execute_component") {
          setComponentExecutionState(event.payload.node_id, {
            status: "error",
            error: describeError({
              error,
              fallbackTitle: "Couldn't run this workflow",
            }),
            timestamps: { finished_at: nowInstant().epochMilliseconds },
          });
        }
      };

      fetchSSE<StudioServerEvent>({
        endpoint: "/api/workflows/post_event",
        payload: { projectId: project.id, event },
        timeout: 20000,

        // Process each event
        onEvent: (serverEvent) => {
          // Log the event
          logger.debug({ serverEvent, event }, "received message");

          // Handle the event with the workflow store
          handleServerMessage(serverEvent, { isHeartbeat });

          // Handle evaluation errors
          if (serverEvent.type === "error" && event.type === "execute_evaluation") {
            setEvaluationState({
              status: "error",
              run_id: undefined,
              error: serverEvent.payload.message,
              timestamps: { finished_at: nowInstant().epochMilliseconds },
            });
          }
        },

        // Stop processing on error
        shouldStopProcessing: (serverEvent) => {
          return serverEvent.type === "error";
        },

        // Handle stream errors
        onError,
      })
        .finally(() => {
          setIsLoading(false);
        })
        .catch(onError);
    },
    [handleServerMessage, project, setEvaluationState, setComponentExecutionState],
  );
  useEffect(() => {
    postEventRef.current = postEvent;
  }, [postEvent]);

  return { postEvent, isLoading, socketStatus };
};

type PostEvent = (event: StudioClientEvent, options?: { firstSentAtMs?: number }) => void;

type AlertOnComponent = ({
  componentId,
  execution_state,
}: {
  componentId: string;
  execution_state: BaseComponent["execution_state"];
}) => void;

export const useHandleServerMessage = ({
  workflowStore,
  alertOnComponent,
}: {
  workflowStore: WorkflowStore;
  alertOnComponent: AlertOnComponent;
}) =>
  useCallback(
    (message: StudioServerEvent, { isHeartbeat = false }: { isHeartbeat?: boolean } = {}) =>
      isHeartbeat
        ? applyHeartbeatMessage({ message, workflowStore })
        : applyServerMessage({ message, workflowStore, alertOnComponent }),
    [workflowStore, alertOnComponent],
  );

/**
 * What the is_alive stream hears: an answer marks the engine alive, and anything else only
 * moves the connection status. It never toasts and never touches a run nobody started.
 */
function applyHeartbeatMessage({
  message,
  workflowStore,
}: {
  message: StudioServerEvent;
  workflowStore: WorkflowStore;
}) {
  if (message.type === "is_alive_response") {
    markPythonAlive(workflowStore);
    return;
  }
  if (message.type === "error") {
    logger.debug({ message: message.payload.message }, "is_alive answered with an error");
    workflowStore.setSocketStatus((status) =>
      status === "connected" ? "connecting-python" : status,
    );
  }
}

/**
 * Reports a failed run (ADR-045); a deliberate STOP keeps the local
 * `info` explainer instead of "we've been notified".
 */
function alertOnError({
  failure,
  fallbackTitle,
}: {
  failure: CodedExecutionFailure | undefined;
  fallbackTitle?: string;
}) {
  const explanation = explainExecutionStateError({ state: failure, fallbackTitle });
  const wasStopped = isDeliberateStop(failure);

  // Keyed by what the toast SAYS, so a repeating failure updates one toast;
  // a registered code keys on the code so it never collapses onto another.
  const dedupeId = `studio-${wasStopped ? "stopped" : "error"}-${
    explanation.isRegistered ? failure?.error_type : explanation.title
  }`;

  if (wasStopped) {
    toaster.create({
      id: dedupeId,
      title: "Stopped",
      // Only registered copy has anything to add to a deliberate stop.
      description: explanation.isRegistered ? explanation.description || undefined : undefined,
      type: "info",
      duration: 3000,
    });
    return;
  }
  toaster.create({
    id: dedupeId,
    error: reportableExecutionFailure(failure),
    title: explanation.title,
    type: "error",
    duration: 5000,
  });
}

type ServerMessageContext<Type extends StudioServerEvent["type"]> = {
  message: Extract<StudioServerEvent, { type: Type }>;
  workflowStore: WorkflowStore;
  alertOnComponent: AlertOnComponent;
};

function applyServerMessage({
  message,
  workflowStore,
  alertOnComponent,
}: ServerMessageContext<StudioServerEvent["type"]>) {
  switch (message.type) {
    case "is_alive_response":
      markPythonAlive(workflowStore);
      break;
    case "component_state_change":
      applyComponentStateChange({ message, workflowStore, alertOnComponent });
      break;
    case "execution_state_change":
      applyExecutionStateChange({ message, workflowStore, alertOnComponent });
      break;
    case "evaluation_state_change":
    case "evaluation_run_change":
      applyEvaluationChange({ message, workflowStore, alertOnComponent });
      break;
    case "optimization_state_change":
      applyOptimizationChange({ message, workflowStore, alertOnComponent });
      break;
    case "error":
      applyServerError({ message, workflowStore, alertOnComponent });
      break;
    case "debug":
      break;
    case "done":
      logger.debug("stream completed (done event received)");
      break;
    default: {
      const unhandled: { type: string } = message;
      toaster.create({
        title: "Unknown message type on client",
        description: unhandled.type,
        type: "warning",
        duration: 5000,
      });
      break;
    }
  }
}

function markPythonAlive(workflowStore: WorkflowStore) {
  if (pythonDisconnectedTimeout) {
    clearTimeout(pythonDisconnectedTimeout);
    pythonDisconnectedTimeout = null;
  }
  logger.debug("python is alive, setting status to connected");
  workflowStore.setSocketStatus("connected");
}

function applyComponentStateChange({
  message,
  workflowStore,
  alertOnComponent,
}: ServerMessageContext<"component_state_change">) {
  const { component_id: componentId, execution_state } = message.payload;
  logger.debug({ componentId, status: execution_state?.status }, "component_state_change received");
  workflowStore.setComponentExecutionState(componentId, execution_state);
  if (execution_state?.status !== "error") return;
  workflowStore.checkIfUnreachableErrorMessage(execution_state.error);
  alertOnComponent({ componentId, execution_state });
}

function focusNode(workflowStore: WorkflowStore, nodeId: string | undefined) {
  if (!nodeId) return;
  workflowStore.setSelectedNode(nodeId);
  workflowStore.setPropertiesExpanded(true);
}

function applyExecutionStateChange({
  message,
  workflowStore,
}: ServerMessageContext<"execution_state_change">) {
  const executionState = message.payload.execution_state;
  logger.debug({ status: executionState?.status }, "execution_state_change received");
  // The event allows the state to be absent; there is nothing to apply then.
  if (executionState) workflowStore.setWorkflowExecutionState(executionState);

  // A successful "Run workflow until here" selects its target so the result shows.
  if (executionState?.status === "success") {
    focusNode(workflowStore, workflowStore.getWorkflow().state.execution?.until_node_id);
  }
  if (executionState?.status !== "error") return;

  // Surface the node that actually failed, falling back to the run target.
  const workflow = workflowStore.getWorkflow();
  const failedNode = workflow.nodes.find((node) => node.data.execution_state?.status === "error");
  focusNode(workflowStore, failedNode?.id ?? workflow.state.execution?.until_node_id);
  alertOnError({ failure: executionState, fallbackTitle: "This run didn't finish" });
  // The whole coded failure, so every node still running is marked with a named code.
  workflowStore.stopWorkflowIfRunning(executionState);
}

function openResultsPanelLater(
  workflowStore: WorkflowStore,
  panel: Parameters<WorkflowStore["setOpenResultsPanelRequest"]>[0],
) {
  setTimeout(() => {
    workflowStore.setOpenResultsPanelRequest(panel);
  }, 500);
}

function applyEvaluationChange({
  message,
  workflowStore,
}: ServerMessageContext<"evaluation_state_change" | "evaluation_run_change">) {
  const evaluationState =
    message.type === "evaluation_state_change"
      ? message.payload.evaluation_state
      : message.payload.evaluation_run;
  logger.debug(
    { status: evaluationState?.status, progress: evaluationState?.progress },
    `${message.type} received`,
  );
  const currentEvaluationState = workflowStore.getWorkflow().state.evaluation;
  workflowStore.setEvaluationState(evaluationState);
  if (evaluationState?.status !== "error") return;
  alertOnError({ failure: evaluationState, fallbackTitle: "This run didn't finish" });
  if (currentEvaluationState?.status !== "waiting") {
    openResultsPanelLater(workflowStore, "evaluations");
  }
}

function applyOptimizationChange({
  message,
  workflowStore,
}: ServerMessageContext<"optimization_state_change">) {
  const currentOptimizationState = workflowStore.getWorkflow().state.optimization;
  const optimizationState = message.payload.optimization_state;
  workflowStore.setOptimizationState(optimizationState);
  if (optimizationState?.status !== "error") return;
  alertOnError({ failure: optimizationState, fallbackTitle: "This run didn't finish" });
  if (currentOptimizationState?.status !== "waiting") {
    openResultsPanelLater(workflowStore, "optimizations");
  }
}

function applyServerError({ message, workflowStore }: ServerMessageContext<"error">) {
  logger.error({ message: message.payload.message }, "error event received from server");
  workflowStore.checkIfUnreachableErrorMessage(message.payload.message);
  workflowStore.stopWorkflowIfRunning({ error: message.payload.message });
  // A coded frame shows its registered sentence; an uncoded one the generic unknown state. The
  // message rides along so a deliberate stop reads "Stopped".
  const { error_type } = message.payload;
  alertOnError({
    failure: { error: message.payload.message, ...(error_type ? { error_type } : {}) },
    fallbackTitle: "This run didn't finish",
  });
}
