import { generate } from "@langwatch/ksuid";
import type {
  LangyConversationVisibility,
  LangyResourceContext,
  LangySkillContext,
} from "@langwatch/langy-contract";
import type { ChatTransport, UIMessage, UIMessageChunk } from "ai";

import type { LangyStreamWireEntry, LangyTrpcClient } from "../../../../behavior/langy-api.ts";

/**
 * What a tRPC subscription hands back.
 */
type Unsubscribable = { unsubscribe: () => void };

/** The three procedures a turn runs on, off the api provider's own client. */
export type LangyTurnClient = {
  langy: Pick<LangyTrpcClient["langy"], "createConversation" | "continueConversation"> & {
    /**
     * Only the callback form, the one that hands back an `unsubscribe`;
     * without callbacks tRPC hands back an async iterator instead.
     */
    onTurnStream: {
      subscribe(
        input: Parameters<LangyTrpcClient["langy"]["onTurnStream"]["subscribe"]>[0],
        opts: {
          onData: (entry: LangyStreamWireEntry) => void;
          onError: (err: unknown) => void;
          onComplete: () => void;
        },
      ): Unsubscribable;
    };
  };
};

/**
 * The per-turn request inputs the transport owns.
 */
export interface LangyTurnRequestContext {
  projectId: string;
  conversationId: string | null;
  /**
   * The conversation id a panel-open warm minted ahead of the first message
   * (specs/langy/langy-worker-prewarm.feature).
   */
  pendingConversationId?: string | null;
  modelOverride?: string;
  pageContext?: LangyResourceContext[];
  skills?: LangySkillContext[];
  /** The page families whose live actions the open page answers. */
  pageActions?: string[];
  /** What a new conversation asks to be; a continued one keeps what it was started as. */
  visibility?: LangyConversationVisibility;
}

/**
 * A live signal routed out-of-band (not a message part): status/progress/milestone/reasoning tick
 * the status/thinking lines; `plan` mirrors the manager's plan snapshot into the store.
 */
export type LangyTurnSignalEntry =
  | (Extract<LangyStreamWireEntry, { type: "status" }> & {
      /**
       * The status arrived BEFORE this stream produced any output — the manager's
       * readiness placeholder for silence ("Starting Langy…", "Thinking…").
       */
      readiness?: boolean;
    })
  | Extract<LangyStreamWireEntry, { type: "progress" | "milestone" | "reasoning" | "plan" }>;

/**
 * How a turn stream terminated. "end" is the genuine end-of-turn frame — the answer is
 * complete, so the caller may retire in-flight UI immediately.
 */
export type LangyTurnSettleReason = "end" | "error" | "closed";

/** What the panel hands a send as it starts, bound to that send alone. */
export interface LangySendStarted {
  /** A new chat's first send's id (null for any other), handed back to `onIds`/`onSendFailed`. */
  firstSendId: number | null;
  /** This send's own id, handed back to `onIds`/`onSendFailed`: words kept for it are its alone. */
  sendId?: number;
  /** Told which conversation this send made: its own ids only (stopped too), never a failure. */
  onConversationNamed?: ((conversationId: string) => void) | null;
}

export interface LangyChatTransportDeps {
  /** The client the turn's mutations and stream subscription go through. */
  client: LangyTurnClient;
  /** Read the current turn inputs at send time (owns projectId → fixes regenerate). */
  getContext: () => LangyTurnRequestContext;
  /** A send is starting: the panel notes where it leaves from, for `onIds` to check against. */
  onSendStart: () => LangySendStarted;
  /**
   * Adopt the conversation + turn the server started in `projectId` for a send to `sentTo` (null:
   * a create), asked to be `sentAs`. `false` means the panel moved elsewhere while the send was
   * in flight: not streamed here. A `stopped` send's late ids come too, never streamed here.
   */
  onIds: (ids: {
    conversationId: string;
    turnId: string;
    projectId: string;
    sentTo: string | null;
    sentAs?: LangyConversationVisibility;
    firstSendId: number | null;
    sendId?: number;
    stopped?: boolean;
  }) => boolean;
  /**
   * The send to `conversationId` (null: a create) failed before its ids (`aborted`: after a stop
   * ended this tab's wait for it); `true` means the panel took the failure, so none shows.
   */
  onSendFailed?: (sent: {
    conversationId: string | null;
    firstSendId: number | null;
    sendId?: number;
    aborted: boolean;
  }) => boolean;
  /** A panel callback threw handing over a stopped first send: its words must still come back. */
  onHandOverFailed?: (firstSendId: number) => void;
  /** Push a status/progress/milestone signal (drives StreamingStatusLine via the store). */
  onSignal: (signal: LangyTurnSignalEntry) => void;
  /**
   * Forward a live-only navigate instruction, bare passthrough — dedup (the
   * stream carries no entry id) and routing live in the panel, which alone
   * holds the router. `turnId` is the turn whose stream delivered it, which can lag the store's.
   */
  onNavigate?: (entry: Extract<LangyStreamWireEntry, { type: "navigate" }>, turnId: string) => void;
  /**
   * Forward a live-only UI action for the page to claim and execute, bare
   * passthrough like `onNavigate` — dedup, the claim race, and the handler
   * lookup all live in the panel's orchestration (`executeUiAction`). `turnId` as for `onNavigate`.
   */
  onUiAction?: (entry: Extract<LangyStreamWireEntry, { type: "ui" }>, turnId: string) => void;
  /**
   * A card the developer has to answer while the turn runs (ADR-129), fast path for putting it
   * on screen before the durable `user_wait_started` tail arrives.
   */
  onLocalWait?: (
    entry: Extract<LangyStreamWireEntry, { type: "local_permission" | "question" }>,
  ) => void;
  /** The shared folder came or went while the turn ran. */
  onLocalWorkspace?: (entry: Extract<LangyStreamWireEntry, { type: "local_workspace" }>) => void;
  /** Fired when a turn stream terminates — the reconcile trigger. */
  onTurnSettled?: (info: { reason: LangyTurnSettleReason }) => void;
  /**
   * The turn a resume reattaches to: one the durable record named and this tab adopted without
   * dispatching it (a server-started turn, another tab's send, a refresh mid-turn). Null means
   * nothing to reattach to. Read at resume time, never captured, like `getContext`.
   */
  getResumeTarget?: () => { projectId: string; conversationId: string; turnId: string } | null;
  /**
   * Every wire entry, unfiltered and before any interpretation — the tap the developer
   * drawer's tape records from.
   */
  onWireEntry?: (entry: LangyStreamWireEntry, turnId: string) => void;
}

/** The turn-start response the create/continue mutations return (ids, no stream). */
interface StartTurnResponse {
  conversationId: string;
  turnId: string;
}

/**
 * A custom AI-SDK `ChatTransport` for Langy.
 */
export function createLangyChatTransport(deps: LangyChatTransportDeps): ChatTransport<UIMessage> {
  const regenerations = new Map<string, number>();
  return {
    async sendMessages(options) {
      const { firstSendId, sendId, onConversationNamed } = deps.onSendStart();
      const ctx = deps.getContext();
      const idempotencyKey = turnIdempotencyKey({ options, regenerations });
      const started = startTurn({ client: deps.client, ctx, options, idempotencyKey });
      let ids: StartTurnResponse;
      try {
        ids = await untilAborted(started, options.abortSignal);
      } catch (error) {
        if (options.abortSignal?.aborted === true) {
          handOverStoppedSend({ deps, started, ctx, firstSendId, sendId, onConversationNamed });
          throw error;
        }
        const sent = { conversationId: ctx.conversationId, firstSendId, sendId, aborted: false };
        if (deps.onSendFailed?.(sent)) return emptyTurnStream();
        throw error;
      }
      onConversationNamed?.(ids.conversationId);
      const adopted = deps.onIds(landedIds({ ids, ctx, firstSendId, sendId }));
      if (!adopted) return emptyTurnStream();
      const { conversationId, turnId } = ids;

      return subscribeTurnStream({
        client: deps.client,
        projectId: ctx.projectId,
        conversationId,
        turnId,
        ...streamCallbacks(deps),
        abortSignal: options.abortSignal,
      });
    },

    // A turn this tab did not dispatch has no stream here until something subscribes to it: the
    // live-only entries (navigate, ui, the text as it is written) reach a tab only through
    // `onTurnStream`, which replays the buffered prefix first, so a resume sees the whole turn.
    async reconnectToStream() {
      const target = deps.getResumeTarget?.();
      if (!target) return null;
      return subscribeTurnStream({ client: deps.client, ...target, ...streamCallbacks(deps) });
    },
  };
}

type SendOptions = Parameters<ChatTransport<UIMessage>["sendMessages"]>[0];

/**
 * One key per user intent: the sent message's id and the trigger, plus a count of regenerates of
 * that message. A retry of the same send repeats its key and dedupes; a re-send (a new message) or
 * another regenerate is a new turn.
 */
function turnIdempotencyKey({
  options,
  regenerations,
}: {
  options: SendOptions;
  regenerations: Map<string, number>;
}): string {
  const lastUserMessage = options.messages.findLast((message) => message.role === "user");
  const sentId = lastUserMessage?.id ?? options.chatId;
  if (options.trigger !== "regenerate-message") return `${sentId}:${options.trigger}`;
  const count = (regenerations.get(sentId) ?? 0) + 1;
  regenerations.set(sentId, count);
  return `${sentId}:${options.trigger}:${count}`;
}

/**
 * Rejects with an AbortError as soon as the signal aborts, even while the create is still in
 * flight: useChat's stop ends a send that is still waiting for its ids as well.
 */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  const abortError = () => Object.assign(new Error("aborted"), { name: "AbortError" });
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    const stopListening = () => signal.removeEventListener("abort", onAbort);
    signal.addEventListener("abort", onAbort, { once: true });
    void work.then(
      (value) => {
        stopListening();
        resolve(value);
      },
      (error: unknown) => {
        stopListening();
        reject(error);
      },
    );
  });
}

/** What `onIds` is handed for a send to `ctx` whose ids came back. */
function landedIds({
  ids,
  ctx,
  firstSendId,
  sendId,
}: {
  ids: StartTurnResponse;
  ctx: LangyTurnRequestContext;
  firstSendId: number | null;
  sendId?: number;
}): Parameters<LangyChatTransportDeps["onIds"]>[0] {
  return {
    conversationId: ids.conversationId,
    turnId: ids.turnId,
    projectId: ctx.projectId,
    sentTo: ctx.conversationId,
    ...(ctx.visibility ? { sentAs: ctx.visibility } : {}),
    firstSendId,
    ...(sendId === undefined ? {} : { sendId }),
  };
}

/**
 * A stop ends this tab's wait, not the request: the server may still start the turn. Its late
 * ids or failure still reach the panel, which notes them; it never streams here.
 */
function handOverStoppedSend({
  deps,
  started,
  ctx,
  firstSendId,
  sendId,
  onConversationNamed,
}: {
  deps: LangyChatTransportDeps;
  started: Promise<StartTurnResponse>;
  ctx: LangyTurnRequestContext;
  firstSendId: number | null;
  sendId?: number;
  onConversationNamed: LangySendStarted["onConversationNamed"];
}): void {
  const { conversationId } = ctx;
  started
    .then(
      (ids) => {
        onConversationNamed?.(ids.conversationId);
        void deps.onIds({ ...landedIds({ ids, ctx, firstSendId, sendId }), stopped: true });
      },
      () => void deps.onSendFailed?.({ conversationId, firstSendId, sendId, aborted: true }),
    )
    // Only a panel callback throwing lands here; the send's own failure went to onSendFailed.
    .catch((error: unknown) => {
      if (firstSendId !== null) deps.onHandOverFailed?.(firstSendId);
      console.error("[Langy] stopped send hand-over failed", error);
    });
}

/** Admits the turn: continues the open conversation, or creates one carrying only this send. */
async function startTurn({
  client,
  ctx,
  options,
  idempotencyKey,
}: {
  client: LangyTurnClient;
  ctx: LangyTurnRequestContext;
  options: SendOptions;
  idempotencyKey: string;
}): Promise<StartTurnResponse> {
  // A create carries THIS send and nothing else.
  const lastUserMessage = options.messages.findLast((message) => message.role === "user");
  const turnInput = {
    idempotencyKey,
    messages: options.messages,
    ...(options.trigger ? { trigger: options.trigger } : {}),
    projectId: ctx.projectId,
    ...(ctx.modelOverride ? { modelOverride: ctx.modelOverride } : {}),
    ...(ctx.pageContext?.length ? { pageContext: ctx.pageContext } : {}),
    ...(ctx.skills?.length ? { skills: ctx.skills } : {}),
    ...(ctx.pageActions?.length ? { pageActions: ctx.pageActions } : {}),
  };

  if (ctx.conversationId) {
    return client.langy.continueConversation.mutate({
      ...turnInput,
      conversationId: ctx.conversationId,
    });
  }
  return client.langy.createConversation.mutate({
    ...turnInput,
    messages: lastUserMessage ? [lastUserMessage] : [],
    ...(ctx.visibility ? { visibility: ctx.visibility } : {}),
    // Adopt the warmed conversation when the panel holds one, so the
    // first turn reuses the worker the panel open already booted.
    ...(ctx.pendingConversationId ? { conversationId: ctx.pendingConversationId } : {}),
  });
}

/** The entry handlers both a dispatched and a resumed stream route through. */
function streamCallbacks(deps: LangyChatTransportDeps) {
  return {
    onSignal: deps.onSignal,
    ...(deps.onNavigate ? { onNavigate: deps.onNavigate } : {}),
    ...(deps.onUiAction ? { onUiAction: deps.onUiAction } : {}),
    ...(deps.onLocalWait ? { onLocalWait: deps.onLocalWait } : {}),
    ...(deps.onLocalWorkspace ? { onLocalWorkspace: deps.onLocalWorkspace } : {}),
    onSettled: deps.onTurnSettled,
    ...(deps.onWireEntry ? { onWireEntry: deps.onWireEntry } : {}),
  };
}

/** A turn the panel no longer belongs to: nothing to draw, no subscription, no settle. */
function emptyTurnStream(): ReadableStream<UIMessageChunk> {
  return new ReadableStream<UIMessageChunk>({
    start(controller) {
      controller.close();
    },
  });
}

type Controller = ReadableStreamDefaultController<UIMessageChunk>;

/** Where a turn stream's entries go besides the message chunks. */
type TurnStreamHandlers = {
  onSignal: (signal: LangyTurnSignalEntry) => void;
  onNavigate?: (entry: Extract<LangyStreamWireEntry, { type: "navigate" }>, turnId: string) => void;
  onUiAction?: (entry: Extract<LangyStreamWireEntry, { type: "ui" }>, turnId: string) => void;
  onLocalWait?: (
    entry: Extract<LangyStreamWireEntry, { type: "local_permission" | "question" }>,
  ) => void;
  onLocalWorkspace?: (entry: Extract<LangyStreamWireEntry, { type: "local_workspace" }>) => void;
  onSettled?: (info: { reason: LangyTurnSettleReason }) => void;
  onWireEntry?: (entry: LangyStreamWireEntry, turnId: string) => void;
};

/**
 * One turn's chunk stream while it is open. The prose of a turn is the paragraphs written between
 * the calls, so a text run opens on the first delta and closes when a call starts; the readiness
 * status covers the cold window until the first real output retires it.
 */
class TurnStreamSink {
  private openTextId: string | null = null;
  private sawOutput = false;
  private sawReadinessStatus = false;
  closed = false;

  constructor(
    private readonly controller: Controller,
    private readonly handlers: TurnStreamHandlers,
    private readonly unsubscribe: () => void,
  ) {}

  text(delta: string): void {
    this.clearColdStartStatus();
    if (!this.openTextId) {
      this.openTextId = generate("langytext").toString();
      this.controller.enqueue({ type: "text-start", id: this.openTextId });
    }
    this.controller.enqueue({ type: "text-delta", id: this.openTextId, delta });
  }

  closeText(): void {
    if (!this.openTextId) return;
    this.controller.enqueue({ type: "text-end", id: this.openTextId });
    this.openTextId = null;
  }

  /** A starting call ends the paragraph before it; an ending one updates the part it opened. */
  tool(entry: Extract<LangyStreamWireEntry, { type: "tool" }>): void {
    this.clearColdStartStatus();
    if (entry.phase === "start") this.closeText();
    enqueueToolChunk(this.controller, entry);
  }

  /** Real progress (reasoning, a plan snapshot) retires the cold-start status. */
  progress(signal: LangyTurnSignalEntry): void {
    this.clearColdStartStatus();
    this.handlers.onSignal(signal);
  }

  /** Only the first status before output is the placeholder; a later one (a retry line) is real. */
  status(entry: Extract<LangyStreamWireEntry, { type: "status" }>): void {
    const readiness = !this.sawOutput && !this.sawReadinessStatus;
    this.sawReadinessStatus = true;
    this.handlers.onSignal({ ...entry, readiness });
  }

  error(errorText: string): void {
    this.controller.enqueue({ type: "error", errorText });
    this.finish("error");
  }

  finish(reason: LangyTurnSettleReason): void {
    if (this.closed) return;
    this.closed = true;
    this.closeText();
    this.controller.enqueue({ type: "finish" });
    this.controller.close();
    this.unsubscribe();
    this.handlers.onSettled?.({ reason });
  }

  abort(): void {
    this.unsubscribe();
    if (this.closed) return;
    this.closed = true;
    this.controller.close();
  }

  private clearColdStartStatus(): void {
    if (this.sawOutput) return;
    this.sawOutput = true;
    this.handlers.onSignal({ type: "status", status: "" });
  }
}

/**
 * Where one entry goes. Navigate and ui are one-shot instructions for the page, never message
 * parts; a card the turn waits on never retires the cold-start status, since a turn waiting for a
 * person has produced no output yet.
 */
function routeStreamEntry({
  entry,
  turnId,
  sink,
  handlers,
}: {
  entry: LangyStreamWireEntry;
  /** The turn this entry's subscription is for. */
  turnId: string;
  sink: TurnStreamSink;
  handlers: TurnStreamHandlers;
}): void {
  switch (entry.type) {
    case "delta":
      return sink.text(entry.text);
    case "tool":
      return sink.tool(entry);
    case "reasoning":
    case "plan":
      return sink.progress(entry);
    case "status":
      return sink.status(entry);
    case "progress":
    case "milestone":
      return handlers.onSignal(entry);
    case "navigate":
      return handlers.onNavigate?.(entry, turnId);
    case "ui":
      return handlers.onUiAction?.(entry, turnId);
    case "local_permission":
    case "question":
      return handlers.onLocalWait?.(entry);
    case "local_workspace":
      return handlers.onLocalWorkspace?.(entry);
    case "error":
      return sink.error(entry.error);
    case "end":
      return sink.finish("end");
  }
}

/** Reattaches to a live turn after its connection is lost, before the loss becomes an error. */
export const LANGY_TURN_STREAM_MAX_REATTACHES = 5;

/** The first reattach waits this long; each further one doubles it, up to the cap. */
export const LANGY_TURN_STREAM_REATTACH_DELAY_MS = 2_000;
const REATTACH_DELAY_CAP_MS = 16_000;

/**
 * A stream refusal the server named with a handled code (the SSE error frame's message is the
 * code slug: not found, outdated client). Anything else is the connection, not the turn.
 */
function isNamedRefusal(message: string): boolean {
  return /^[a-z][a-z0-9_]*$/.test(message);
}

const isTerminalEntry = (entry: LangyStreamWireEntry): boolean =>
  entry.type === "end" || entry.type === "error";

/** Whether buffer id `a` (Redis stream id, `<ms>-<seq>`) comes at or before `b`. */
function cursorAtOrBefore(a: string, b: string): boolean {
  const [aMs = 0, aSeq = 0] = a.split("-").map(Number);
  const [bMs = 0, bSeq = 0] = b.split("-").map(Number);
  return aMs < bMs || (aMs === bMs && aSeq <= bSeq);
}

/** Where one turn's subscription goes, and the routing every entry of it takes. */
interface TurnSubscriptionTarget {
  client: LangyTurnClient;
  projectId: string;
  conversationId: string;
  turnId: string;
  handlers: TurnStreamHandlers;
}

/**
 * One turn's subscription across its connections. Each connection replays the turn's buffer,
 * so an entry at or before the last cursor passed on is skipped by id (the buffer is trimmed,
 * so a count would drift); a lost connection reattaches to the same turn instead of failing it.
 */
class TurnSubscription {
  private sub: Unsubscribable | undefined;
  private reattachTimer: ReturnType<typeof setTimeout> | undefined;
  private lastCursor: string | undefined;
  private reattaches = 0;
  sink: TurnStreamSink | undefined;

  constructor(private readonly target: TurnSubscriptionTarget) {}

  attach(): void {
    const { client, projectId, conversationId, turnId } = this.target;
    this.sub = client.langy.onTurnStream.subscribe(
      { projectId, conversationId, turnId },
      {
        onData: (entry) => this.receive(entry),
        onError: (err: unknown) => this.lose(err),
        onComplete: () => this.sink?.finish("closed"),
      },
    );
  }

  release(): void {
    clearTimeout(this.reattachTimer);
    this.sub?.unsubscribe();
  }

  private receive(entry: LangyStreamWireEntry): void {
    const sink = this.sink;
    if (!sink || sink.closed) return;
    const { cursor } = entry;
    if (cursor !== undefined) {
      const seen = this.lastCursor !== undefined && cursorAtOrBefore(cursor, this.lastCursor);
      if (seen && !isTerminalEntry(entry)) return;
      this.lastCursor = cursor;
    }
    this.reattaches = 0;
    this.target.handlers.onWireEntry?.(entry, this.target.turnId);
    routeStreamEntry({ entry, turnId: this.target.turnId, sink, handlers: this.target.handlers });
  }

  private lose(err: unknown): void {
    const sink = this.sink;
    if (!sink || sink.closed) return;
    const message = err instanceof Error ? err.message : "Langy stream error";
    if (isNamedRefusal(message) || this.reattaches >= LANGY_TURN_STREAM_MAX_REATTACHES) {
      sink.error(message);
      return;
    }
    this.sub?.unsubscribe();
    const delay = Math.min(
      LANGY_TURN_STREAM_REATTACH_DELAY_MS * 2 ** this.reattaches,
      REATTACH_DELAY_CAP_MS,
    );
    this.reattaches += 1;
    this.reattachTimer = setTimeout(() => {
      if (!sink.closed) this.attach();
    }, delay);
  }
}

/**
 * Bridge one turn's `onTurnStream` subscription into a UIMessageChunk stream. The tape
 * (`onWireEntry`) sees every entry first, including the ones the routing drops.
 */
function subscribeTurnStream({
  client,
  projectId,
  conversationId,
  turnId,
  abortSignal,
  ...handlers
}: TurnStreamHandlers & {
  client: LangyTurnClient;
  projectId: string;
  conversationId: string;
  turnId: string;
  abortSignal?: AbortSignal;
}): ReadableStream<UIMessageChunk> {
  const subscription = new TurnSubscription({
    client,
    projectId,
    conversationId,
    turnId,
    handlers,
  });

  return new ReadableStream<UIMessageChunk>({
    start(controller) {
      const sink = new TurnStreamSink(controller, handlers, () => subscription.release());
      subscription.sink = sink;
      controller.enqueue({ type: "start" });
      subscription.attach();
      abortSignal?.addEventListener("abort", () => sink.abort());
    },
    cancel() {
      subscription.release();
    },
  });
}

/** Map a live tool entry onto the AI-SDK tool chunks the renderers consume. */
function enqueueToolChunk(
  controller: Controller,
  entry: Extract<LangyStreamWireEntry, { type: "tool" }>,
) {
  if (entry.phase === "start") {
    controller.enqueue({
      type: "tool-input-available",
      toolCallId: entry.id,
      toolName: entry.name,
      input: entry.input ?? {},
    });
    return;
  }
  if (entry.isError) {
    controller.enqueue({
      type: "tool-output-error",
      toolCallId: entry.id,
      errorText: entry.output ?? "Tool call failed",
    });
    return;
  }
  controller.enqueue({
    type: "tool-output-available",
    toolCallId: entry.id,
    output: entry.output ?? "",
  });
}
