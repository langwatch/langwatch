import type { ModelProviderApi } from "@langwatch/model-provider-contract";
/**
 * One studio run, dispatched to the engine and streamed back event by event.
 */
import { createLogger, markForeignText } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";
import {
  type StudioClientEvent,
  type StudioServerEvent,
  type StudioWorkflow,
  type WorkflowRunOrigin,
  WorkflowExecutionFailedError,
  executeWorkflowComponentInputSchema,
  type ExecuteWorkflowComponentInput,
  type ExecutionState,
} from "@langwatch/workflow-contract";

import type { WorkflowStudioStream } from "../channels/nlp-lambda.channel.ts";
import {
  connectionNeverMade,
  connectionWasLost,
  invokeRetryDelayMs,
  NLP_CONNECT_MAX_ATTEMPTS,
} from "../rules/nlp-lambda-invoke-retry.rules.ts";
import { WorkflowNlpExecutionService } from "./workflow-nlp-execution.service.ts";
import type { WorkflowProviderSpendService } from "./workflow-provider-spend.service.ts";

const logger = createLogger("langwatch:workflows:studio-dispatch");

/**
 * How often the abort flag is polled while a read is still pending. The orchestrator signals an
 * abort through a Redis flag rather than a push, so a cell blocked on a slow model response
 * only learns about one by asking.
 */
const ABORT_POLL_INTERVAL_MS = 1000;

/** What a node says when its run's connection broke: it may have finished, so it is not resent. */
const CONNECTION_LOST_MESSAGE =
  "The connection was lost while this was running, so its result is not known. Run it again to get a result.";

/** One chunk off the engine's stream, or the end of it. */
type StreamRead = { done: boolean; value?: Uint8Array | undefined };

/** One studio event, dispatched and streamed. */
type WorkflowStudioDispatchInput = Readonly<{
  projectId: string;
  event: StudioClientEvent;
  onEvent(event: StudioServerEvent): void;
  /** Asked before and during every read; absent means the run cannot be stopped. */
  isAborted?: () => Promise<boolean>;
  origin?: WorkflowRunOrigin;
  /** False sends the run once, so a refusal reaches a waiting page at once; true when absent. */
  waitForEngine?: boolean;
}>;

/** How long runs fail at once after one waited in vain, so a table's rows do not wait in turn. */
const ENGINE_AWAY_FOR_MS = 30_000;

export class WorkflowStudioDispatchService {
  /** Until when no run waits for the engine; one that reaches it ends this. */
  private engineAwayUntilMs = 0;

  static create(options: {
    stream: WorkflowStudioStream;
    modelProviders: ModelProviderApi;
    /** Writes each LLM node's usage to the spend ledger; absent writes none. */
    spend?: WorkflowProviderSpendService;
  }): WorkflowStudioDispatchService {
    return new WorkflowStudioDispatchService(options);
  }

  private constructor(
    private readonly options: {
      stream: WorkflowStudioStream;
      modelProviders: ModelProviderApi;
      spend?: WorkflowProviderSpendService;
    },
  ) {}

  async postEvent(input: WorkflowStudioDispatchInput): Promise<void> {
    const isAborted = input.isAborted && notAbortedWhenUnreadable(input.isAborted);
    await this.stripUnsupportedParams(input);
    const reader = await this.openStream({ input, isAborted });
    if (reader === "aborted") return;

    const awaitedNodes = new Set(findNodeIds(input.event));
    const consumerFailures = new WeakSet<object>();
    const meter = this.options.spend?.meterStream({
      projectId: input.projectId,
      event: input.event,
    });
    const watched: WorkflowStudioDispatchInput = {
      ...input,
      ...(isAborted ? { isAborted } : {}),
      onEvent(event) {
        meter?.observe(event);
        const heard = withFailedNodes({ event, awaitedNodes });
        try {
          for (const each of heard) input.onEvent(each);
        } catch (error) {
          if (error instanceof Error) consumerFailures.add(error);
          throw error;
        }
      },
    };

    try {
      assertHeardOf({ awaitedNodes, ended: await this.readStream(reader, watched) });
    } catch (error) {
      // The watcher's own failure keeps its type and fields; only a broken stream becomes an event.
      if (error instanceof Error && consumerFailures.has(error)) throw error;
      logger.error({ error }, "Error reading stream");
      reportAsStudioEvent(error, input);
    } finally {
      reader.releaseLock();
      await meter?.settle();
    }
  }

  /** The run sent to the engine, again only while no connection was made: nothing ran then. */
  private async openStream({
    input,
    isAborted,
  }: {
    input: WorkflowStudioDispatchInput;
    isAborted: WorkflowStudioDispatchInput["isAborted"];
  }): Promise<ReadableStreamDefaultReader<Uint8Array> | "aborted"> {
    const maxAttempts = this.waitsForEngine(input) ? NLP_CONNECT_MAX_ATTEMPTS : 1;
    let refusal: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      // A run stopped while it was prepared, or while the engine was away, never reaches it.
      if (isAborted && (await isAborted())) {
        logger.info("Execution aborted before dispatch, not opening the stream");
        return "aborted";
      }
      try {
        const reader = await this.options.stream.open({
          projectId: input.projectId,
          body: input.event,
          origin: input.origin ?? "workflow",
        });
        this.engineAwayUntilMs = 0;
        return reader;
      } catch (error) {
        if (!connectionNeverMade(error)) throw asDispatchFailure(error);
        refusal = error;
      }
      if (attempt === maxAttempts) break;
      logger.warn({ error: refusal, attempt }, "The engine did not answer, sending the run again");
      await new Promise((resolve) => setTimeout(resolve, invokeRetryDelayMs(attempt)));
    }
    if (maxAttempts > 1) {
      this.engineAwayUntilMs = nowInstant().epochMilliseconds + ENGINE_AWAY_FOR_MS;
    }
    throw asDispatchFailure(refusal);
  }

  /** Whether a refused run waits for the engine: a liveness probe asks about this moment only. */
  private waitsForEngine({ event, waitForEngine }: WorkflowStudioDispatchInput): boolean {
    if (waitForEngine === false || event.type === "is_alive") return false;
    return nowInstant().epochMilliseconds >= this.engineAwayUntilMs;
  }

  async executeComponent(input: ExecuteWorkflowComponentInput): Promise<ExecutionState> {
    const parsed = executeWorkflowComponentInputSchema.parse(input);
    let state: ExecutionState | undefined;
    await this.postEvent({
      projectId: parsed.projectId,
      event: {
        type: "execute_component",
        payload: {
          trace_id: parsed.traceId,
          workflow: parsed.workflow,
          node_id: parsed.nodeId,
          inputs: parsed.inputs,
          origin: parsed.origin,
        },
      },
      // A person tries out one component and looks at the page meanwhile.
      waitForEngine: false,
      onEvent(event) {
        if (
          event.type === "component_state_change" &&
          event.payload.component_id === parsed.nodeId
        ) {
          state = event.payload.execution_state;
        }
        if (event.type === "error") {
          throw new WorkflowExecutionFailedError();
        }
      },
    });
    if (!state) {
      throw new WorkflowExecutionFailedError();
    }
    return state;
  }

  /**
   * Strips every sampling parameter a node's model does not list as supported. The dispatch is
   * the chokepoint on purpose: a saved prompt-config blob an older edit left a stale `top_p` on
   * is rejected by Bedrock and several others, and the author has no way to see it.
   */
  private async stripUnsupportedParams(input: WorkflowStudioDispatchInput): Promise<void> {
    const workflow = findStudioWorkflow(input.event);
    if (!workflow) {
      return;
    }

    try {
      const providers = await this.options.modelProviders.getForProject({
        projectId: input.projectId,
      });
      WorkflowNlpExecutionService.stripUnsupportedParams(providers, workflow);
    } catch (error) {
      logger.warn(
        { err: error, projectId: input.projectId, eventType: input.event.type },
        "stripUnsupportedParams failed; forwarding original payload",
      );
    }
  }

  /**
   * The engine's server-sent events, decoded as they arrive. Frames are separated by a blank
   * line, so a chunk is buffered until it holds one and the trailing partial frame is carried
   * into the next read. Answers "closed" for a stream that ended without the engine's `done`.
   */
  private async readStream(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    input: WorkflowStudioDispatchInput,
  ): Promise<"done" | "aborted" | "closed"> {
    const decoder = new TextDecoder();
    const isAborted = input.isAborted && notAbortedWhenUnreadable(input.isAborted);
    let buffered = "";
    let frames = 0;
    let streamDone = false;

    while (!streamDone) {
      const read = await this.nextChunkOrAbort(reader, isAborted);
      if (read === "aborted") {
        await reader.cancel();

        return "aborted";
      }

      if (read.done || !read.value) {
        streamDone = true;
        continue;
      }

      buffered += decoder.decode(read.value, { stream: true });
      if (!buffered.includes("\n\n")) {
        continue;
      }

      frames++;
      const chunks = buffered.split("\n\n");
      const ready = chunks.slice(0, -1).join("\n\n");
      buffered = chunks[chunks.length - 1] ?? "";
      if (this.emitFrames(ready, input.onEvent)) return "done";
    }

    if (isAborted && (await isAborted())) return "aborted";
    if (frames === 0) {
      throw markForeignText(new Error(`Studio invalid response: ${buffered}`));
    }
    return "closed";
  }

  /** The next chunk, or "aborted" when the caller aborted before or during the read. */
  private async nextChunkOrAbort(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    isAborted: WorkflowStudioDispatchInput["isAborted"],
  ): Promise<Awaited<ReturnType<typeof readChunkOrAbort>>> {
    if (isAborted && (await isAborted())) {
      logger.info("Execution aborted, cancelling stream reader");
      return "aborted";
    }
    const read = await readChunkOrAbort(reader, isAborted);
    if (read === "aborted") logger.info("Execution aborted mid-read, cancelling stream reader");
    return read;
  }

  /** Emits every `data:` frame in one chunk. True once the engine said `done`. */
  private emitFrames(chunk: string, onEvent: (event: StudioServerEvent) => void): boolean {
    for (const frame of chunk.split("\n\n").filter(Boolean)) {
      if (!frame.startsWith("data: ")) {
        continue;
      }

      let event: StudioServerEvent;
      try {
        event = JSON.parse(frame.slice(6)) as StudioServerEvent;
      } catch (error) {
        logger.error(
          { error, frameLength: frame.length },
          "An event of the workflow engine could not be parsed",
        );

        throw error;
      }

      onEvent(event);
      if (event.type === "done") {
        return true;
      }
    }

    return false;
  }
}

/** The workflow a studio event carries, or none where it carries no graph. */
function findStudioWorkflow(event: StudioClientEvent): StudioWorkflow | null {
  const payload = "payload" in event ? (event.payload as Record<string, unknown>) : null;
  if (!payload || typeof payload !== "object") {
    return null;
  }

  const workflow = payload.workflow;
  if (!workflow || typeof workflow !== "object") {
    return null;
  }

  return workflow as StudioWorkflow;
}

/** A connection failure as the workflow failure it is, its cause kept for the log. */
function asDispatchFailure(error: unknown): Error {
  const cause = error instanceof Error ? error : new Error(String(error));
  if (!connectionNeverMade(cause) && !connectionWasLost(cause)) return cause;
  return new WorkflowExecutionFailedError({ reasons: [cause] });
}

/** The node a studio event runs; none for an event that runs no single node. */
function findNodeIds(event: StudioClientEvent): string[] {
  const payload = "payload" in event ? (event.payload as Record<string, unknown>) : {};
  return typeof payload?.node_id === "string" ? [payload.node_id] : [];
}

/** The node whose run an event says has ended; none for any other event. */
function findEndedNodeIds(event: StudioServerEvent): string[] {
  if (event.type !== "component_state_change") return [];
  const { component_id: nodeId, execution_state: state } = event.payload;
  return state?.status === "success" || state?.status === "error" ? [nodeId] : [];
}

/**
 * The event, and after an engine error the failure of each node still awaited: the engine could
 * not run them, and its own words say why. Takes the nodes that ended out of `awaitedNodes`.
 */
function withFailedNodes({
  event,
  awaitedNodes,
}: {
  event: StudioServerEvent;
  awaitedNodes: Set<string>;
}): StudioServerEvent[] {
  for (const nodeId of findEndedNodeIds(event)) awaitedNodes.delete(nodeId);
  if (event.type !== "error") return [event];
  const failed = [...awaitedNodes].map((nodeId) => failedNodeEvent({ nodeId, event }));
  awaitedNodes.clear();
  return [event, ...failed];
}

/** Refuses a stream that closed, as the engine closes none, before a node it runs had ended. */
function assertHeardOf({
  awaitedNodes,
  ended,
}: {
  awaitedNodes: ReadonlySet<string>;
  ended: "done" | "aborted" | "closed";
}): void {
  if (ended === "closed" && awaitedNodes.size > 0) throw new Error(CONNECTION_LOST_MESSAGE);
}

/** Reports a stream failure to the watcher as the studio event it is. */
function reportAsStudioEvent(error: unknown, input: WorkflowStudioDispatchInput): void {
  const message = connectionWasLost(error) ? CONNECTION_LOST_MESSAGE : (error as Error).message;
  const [nodeId] = findNodeIds(input.event);

  const event = { type: "error", payload: { message } } as const;
  input.onEvent(nodeId ? failedNodeEvent({ nodeId, event }) : event);
}

/** A node that failed for the reason an error event gives. */
function failedNodeEvent({
  nodeId,
  event,
}: {
  nodeId: string;
  event: Extract<StudioServerEvent, { type: "error" }>;
}): StudioServerEvent {
  return {
    type: "component_state_change",
    payload: {
      component_id: nodeId,
      execution_state: {
        status: "error",
        error: event.payload.message,
        timestamps: { finished_at: nowInstant().epochMilliseconds },
      },
    },
  };
}

/**
 * The stop flag lives in Redis and is polled on a timer: a read that fails counts as "not
 * stopped" (warned once per run), since a rejection out of the poll is unhandled and exits the
 * worker. Spec: modules/workflow/specs/studio-lambda-stream.feature
 */
function notAbortedWhenUnreadable(isAborted: () => Promise<boolean>): () => Promise<boolean> {
  let warned = false;
  return () =>
    isAborted().catch((error: unknown) => {
      if (!warned) {
        warned = true;
        logger.warn({ error }, "Could not read the stop flag, treating the run as not stopped");
      }
      return false;
    });
}

/**
 * Reads the next chunk, resolving to `"aborted"` if an abort is requested while the read is
 * still pending. Without the race an abort is only noticed BETWEEN chunks, so a cell blocked on
 * a slow model response keeps running until that response arrives.
 */
async function readChunkOrAbort(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  isAborted?: () => Promise<boolean>,
): Promise<StreamRead | "aborted"> {
  if (!isAborted) {
    return reader.read() as Promise<StreamRead>;
  }

  let poll: ReturnType<typeof setInterval> | undefined;
  const aborted = new Promise<"aborted">((resolve) => {
    poll = setInterval(() => {
      void isAborted().then((stop) => {
        if (stop) {
          resolve("aborted");
        }
      });
    }, ABORT_POLL_INTERVAL_MS);
  });

  try {
    return await Promise.race([reader.read() as Promise<StreamRead>, aborted]);
  } finally {
    if (poll) {
      clearInterval(poll);
    }
  }
}
