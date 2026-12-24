import {
  AgentBusyError,
  AgentCallFailedError,
  AgentPayloadTooLargeError,
  BUSY_RETRY_AFTER_MS,
  type CallEnvelope,
  type CallOutcome,
  STICKY_PIN_TTL_SECONDS,
  type StoredResult,
  type StoredResultError,
} from "@langwatch/agent-contract";

import type { ConnectedAgentStateRepository } from "../repositories/connected-agent-state.repository.ts";
import { type LiveInstance } from "./connected-agent-runtime.service.ts";

type AnswerOptions = { state: ConnectedAgentStateRepository };

/** Reads a delivered call result and holds sticky threads on their instance. */
export class ConnectedAgentAnswerService {
  readonly #state: ConnectedAgentStateRepository;

  static create(options: AnswerOptions): ConnectedAgentAnswerService {
    return new ConnectedAgentAnswerService(options);
  }

  private constructor(options: AnswerOptions) {
    this.#state = options.state;
  }

  /** Reads a delivered result as the answer, a retry or a disconnect. */
  async read({
    projectId,
    instance,
    envelope,
    isSticky,
  }: {
    projectId: string;
    instance: LiveInstance;
    envelope: CallEnvelope;
    isSticky: boolean;
  }): Promise<
    | { kind: "answered"; answer: Omit<CallOutcome, "durationMs"> }
    | { kind: "retry" }
    | { kind: "disconnected" }
  > {
    const { callId } = envelope;
    const result = await this.#readResult({ projectId, callId });
    if (result?.undelivered) {
      // The frame never left the platform, so the function did not start.
      return { kind: "retry" };
    }
    if (!result || result.disconnected) {
      // The socket carried the call and then closed with no answer. The
      // function may have run, so the turn is not placed on another
      // instance.
      return { kind: "disconnected" };
    }
    if (result.error) {
      // Only setup's state is handed on: a turn's or teardown's has no teardown left to use it.
      const state = envelope.kind === "setup" ? result.state : undefined;
      throw remoteError({ error: result.error, state });
    }
    await this.pinThread({
      isSticky,
      projectId,
      agentId: envelope.agentId,
      threadId: envelope.threadId,
      instanceId: instance.instanceId,
    });
    return {
      kind: "answered",
      answer: {
        output: result.output ?? "",
        session: result.session,
        state: result.state,
        ...(result.changes ? { changes: result.changes } : {}),
        instance: {
          instanceId: instance.instanceId,
          hostname: instance.hostname,
          label: instance.label,
        },
      },
    };
  }

  /** Whether the stored result says the frame never left the platform. */
  async isUndelivered({
    projectId,
    callId,
  }: {
    projectId: string;
    callId: string;
  }): Promise<boolean> {
    const result = await this.#readResult({ projectId, callId });
    return Boolean(result?.undelivered);
  }

  /** Holds a sticky thread on the instance that answers it. */
  async pinThread({
    isSticky,
    ...thread
  }: {
    isSticky: boolean;
    projectId: string;
    agentId: string;
    threadId: string;
    instanceId: string;
  }): Promise<void> {
    if (!isSticky) return;
    await this.#state.pinThread({ ...thread, ttlSeconds: STICKY_PIN_TTL_SECONDS });
  }

  /** The stored result; an absent or unreadable one reads as no result. */
  async #readResult({
    projectId,
    callId,
  }: {
    projectId: string;
    callId: string;
  }): Promise<StoredResult | undefined> {
    const lookup = await this.#state.readResult({ projectId, callId });
    return lookup.kind === "hit" ? lookup.value : undefined;
  }
}

/**
 * The error a result carries, as the handled error the caller reads.
 */
function remoteError({
  error,
  state,
}: {
  error: StoredResultError;
  state: StoredResult["state"];
}): Error {
  if (error.payload) {
    return new AgentPayloadTooLargeError(error.payload);
  }
  if (error.code === "agent_busy") {
    return new AgentBusyError({ retryAfterMs: BUSY_RETRY_AFTER_MS });
  }
  return new AgentCallFailedError({
    remoteCode: error.code,
    remoteMessage: error.message,
    state,
  });
}
