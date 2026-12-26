/** LangyTurnRelayAdapter: control-plane consumer of worker→relay frame stream, successor to
 * runTurn's streaming role. One instance per pushed connection (one turn). */
import {
  type CliResultDigest,
  type CliToolResult,
  cliToolResultPayload,
  extractPlatformUrl,
  isPreciseResourceHref,
  isSoleLangwatchInvocation,
  LANGY_WORKER_KEY_ROLE,
  type LangwatchCommand,
  parseAllLangwatchCommands,
  parseLangwatchCommand,
  toRelativeSameOriginHref,
  LangyTurnErrors,
  type LangyWorkerCredentials,
  wordCapabilityProgress,
} from "@langwatch/langy-contract";
import { nowInstant } from "@langwatch/time";

import {
  extractShellCommand,
  type LangyToolFrame,
  normalizeToolFrame,
} from "../../rules/langy-cli-envelope.rules.ts";
import { LANGY_EMPTY_TURN_FALLBACK } from "../../rules/langy-empty-turn.rules.ts";
import { verifyFrame } from "../../rules/langy-frame-auth.rules.ts";
import {
  type LangyFrameEnvelope,
  type LangyRelayFrame,
  langyFrameEnvelopeSchema,
  langyRelayFrameSchema,
} from "../../rules/langy-relay-frame.rules.ts";
import type {
  LangyFrameDedupRepository,
  LangyResourceLinksRepository,
  LangyTurnHandoffRepository,
} from "../langy-live-turn.repository.ts";

/** The CLI grammar the agent uses to say WHICH resource to open — never an
 * address. `langwatch navigate open <resourceId>`; the platform resolves
 * where that resource actually lives from the link it already remembered
 * having surfaced this turn (see `resourceLinks` below). */
const NAVIGATE_RESOURCE = "navigate";
const NAVIGATE_VERB = "open";

/** The resource id a parsed invocation names, when it is `navigate open`. */
function extractNavigateResourceId(
  invocation: LangwatchCommand | null,
): { resourceId: string } | null {
  if (
    !invocation ||
    invocation.resource !== NAVIGATE_RESOURCE ||
    invocation.verb !== NAVIGATE_VERB
  ) {
    return null;
  }
  const positionals = invocation.args._;
  const resourceId = Array.isArray(positionals) ? positionals[0] : undefined;
  return typeof resourceId === "string" && resourceId ? { resourceId } : null;
}

/**
 * IDs a precise platform link legitimately opens BEYOND its path's primary resource, so `navigate
 * open <id>` resolves for any of them.
 */
function nestedResourceIds(platformUrl: string): string[] {
  const ids: string[] = [];
  try {
    const params = new URL(platformUrl).searchParams;
    for (const key of ["drawer.scenarioRunId", "openRun"]) {
      const value = params.get(key);
      if (value) ids.push(value);
    }
  } catch {
    /* non-absolute / malformed — the primaryId key still applies */
  }
  return ids;
}

/**
 * Id fields an item legitimately answers to when the agent names it — the
 * item's own identity plus the parent ids the platform echoes on it. Kept to
 * a short allowlist so arbitrary payload strings never become navigate keys.
 */
const ITEM_ID_KEYS = ["id", "scenarioRunId", "batchRunId", "runId"] as const;

/**
 * Every `{id, href}` pair a payload's NESTED objects surface — a LIST returns many resources in one
 * call, each carrying its own `platformUrl`.
 */
function collectItemPlatformLinks(payload: unknown): { id: string; href: string }[] {
  const links = new Map<string, string>();
  walkPlatformLinks({ node: payload, depth: 0, links });
  return Array.from(links, ([id, href]) => ({ id, href }));
}

function walkPlatformLinks({
  node,
  depth,
  links,
}: {
  node: unknown;
  depth: number;
  links: Map<string, string>;
}): void {
  if (!node || typeof node !== "object" || depth > 4) return;
  const children = Array.isArray(node) ? node : Object.values(node);
  if (!Array.isArray(node)) recordItemLinks({ item: node, links });
  for (const child of children) walkPlatformLinks({ node: child, depth: depth + 1, links });
}

/** An item carrying its own precise `platformUrl`, keyed by each id it answers to. */
function recordItemLinks({ item, links }: { item: object; links: Map<string, string> }): void {
  const record: Record<string, unknown> = Object.fromEntries(Object.entries(item));
  const href = record.platformUrl;
  if (typeof href !== "string" || !href || !isPreciseResourceHref(href)) return;
  for (const id of nestedResourceIds(href)) links.set(id, href);
  for (const key of ITEM_ID_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value) links.set(value, href);
  }
}

/** The slice of the token buffer the relay writes (the live edge). */
export interface LangyRelayBuffer {
  appendChunk(a: { conversationId: string; turnId: string; text: string }): Promise<void>;
  appendReasoning(a: { conversationId: string; turnId: string; text: string }): Promise<void>;
  appendStatus(a: { conversationId: string; turnId: string; status: string }): Promise<void>;
  appendProgress(a: {
    conversationId: string;
    turnId: string;
    message?: string;
    progress?: number;
  }): Promise<void>;
  appendMilestone(a: {
    conversationId: string;
    turnId: string;
    kind: string;
    detail?: string;
  }): Promise<void>;
  appendPlan(a: {
    conversationId: string;
    turnId: string;
    items: { content: string; status: string }[];
  }): Promise<void>;
  appendTool(a: {
    conversationId: string;
    turnId: string;
    id: string;
    name: string;
    phase: "start" | "end";
    title?: string;
    input?: unknown;
    output?: string;
    isError?: boolean;
    digest?: CliResultDigest;
    result?: CliToolResult;
  }): Promise<void>;
  markEnd(a: {
    conversationId: string;
    turnId: string;
    backstopSilentTurn?: boolean;
    /** The line the backstop wrote, when it wrote one. */
  }): Promise<{ backstopped: boolean; text?: string }>;
  markError(a: { conversationId: string; turnId: string; error: string }): Promise<void>;
  heartbeat(a: { conversationId: string; turnId: string }): Promise<void>;
  appendNavigate(a: { conversationId: string; turnId: string; href: string }): Promise<void>;
}

/** The slice of the conversation service the relay dispatches durable events through. */
export interface LangyRelayConversations {
  findRunToken(a: { projectId: string; conversationId: string }): Promise<string | null>;
  recordToolCallStarted(a: {
    projectId: string;
    conversationId: string;
    turnId: string;
    toolCallId: string;
    toolName: string;
    command?: string;
    input?: unknown;
  }): Promise<void>;
  recordToolCallCompleted(a: {
    projectId: string;
    conversationId: string;
    turnId: string;
    toolCallId: string;
    toolName: string;
    isError?: boolean;
    command?: string;
    input?: unknown;
    durationMs?: number;
    errorText?: string;
  }): Promise<void>;
  ingestAgentTurnResult(a: {
    projectId: string;
    conversationId: string;
    turnId: string;
    status: "completed" | "failed";
    text?: string;
    toolCalls?: {
      id: string;
      name: string;
      input?: unknown;
      output?: string;
      isError?: boolean;
      result?: CliToolResult;
    }[];
    errorCode?: string;
  }): Promise<void>;
  recordTurnHandoff(a: {
    projectId: string;
    conversationId: string;
    turnId: string;
    token: string;
  }): Promise<void>;
  recordPlanUpdated(a: {
    projectId: string;
    conversationId: string;
    turnId: string;
    items: { content: string; status: string }[];
  }): Promise<void>;
}

/** The run token the turn's handoff carries; `miss` when none is parked for this project. */
export type LangyHandoffRunTokenLookup = { kind: "hit"; runToken: string } | { kind: "miss" };

interface LangyTurnRelayDeps {
  conversations: LangyRelayConversations;
  buffer: LangyRelayBuffer;
  /**
   * Reserve a frameNonce for a turn. Returns true if it was UNSEEN (fresh, the
   * caller should apply it), false if already seen (a replay/redelivery to drop).
   * Backed by a shared Redis SET so any of the load-balanced instances agrees.
   */
  reserveFrameNonce(a: {
    conversationId: string;
    turnId: string;
    frameNonce: string;
  }): Promise<boolean>;
  /**
   * Read the runToken the worker was handed at dispatch, straight from the synchronous per-turn
   * Redis handoff.
   */
  readHandoffRunToken?(a: {
    projectId: string;
    conversationId: string;
    turnId: string;
  }): Promise<LangyHandoffRunTokenLookup>;
  /**
   * Extend the turn's handoff by another full TTL. The handoff TTL is written once when the turn is
   * dispatched, and the heartbeat below is the only ongoing proof that the worker is alive.
   */
  refreshHandoffTtl?(a: { conversationId: string; turnId: string }): Promise<void>;
  /**
   * Write a shutdown checkpoint's resume token into the turn's parked handoff, with its full TTL,
   * so the liveness re-drive revives the same turn from it. False when no handoff is parked.
   */
  parkHandoffResumeToken?(a: {
    projectId: string;
    conversationId: string;
    turnId: string;
    resumeToken: string;
  }): Promise<boolean>;
  /** Mark the turn finished, so a copy of its dispatch still queued does not run it again. */
  markTurnFinished?(a: { conversationId: string; turnId: string }): Promise<void>;
  /**
   * Per-conversation memory of "which platform address did a lookup surface for resource X". A
   * `navigate` instruction resolves its destination from here.
   */
  resourceLinks: LangyResourceLinksRepository;
  /**
   * Verified server-side fallback when the link store misses: the platform looks the id up with the
   * PROJECT's own access and computes the address itself (see langyNavigateFallback). Null = not
   * resolvable here → the navigate drops. Optional so tests and non-navigating consumers stay thin.
   */
  resolveResourceUrl?: (a: { projectId: string; resourceId: string }) => Promise<string | null>;
  logger?: {
    warn(o: unknown, m: string): void;
    debug?(o: unknown, m: string): void;
  };
  /** The deployment origin used to turn platform URLs into safe app hrefs. */
  baseHost: string;
}

type LangyRelayRejection =
  | "malformed-envelope"
  | "no-run-token"
  | "bad-signature"
  | "wrong-turn"
  | "invalid-payload";

type LangyRelayOutcome =
  | { status: "applied" }
  | { status: "terminal" }
  | { status: "duplicate" }
  | { status: "rejected"; reason: LangyRelayRejection };

/**
 * One relay per pushed connection (one turn). `handle` is called once per ndjson
 * line; it is safe to call after a terminal (further frames are dropped as
 * duplicates or wrong-turn) and after a rejection.
 */
export class RedisLangyTurnRelayRepository {
  private runToken: string | null | undefined; // undefined = not yet loaded
  private pinned: {
    projectId: string;
    conversationId: string;
    turnId: string;
  } | null = null;

  /**
   * The project+conversation+turn this connection authenticated and pinned to, or null before the
   * first verified frame. Read by the relay route for its end-of-stream summary — the ids here are
   * MAC-verified, unlike the claimed ids on a rejection.
   */
  get pinnedTurn(): {
    projectId: string;
    conversationId: string;
    turnId: string;
  } | null {
    return this.pinned;
  }
  /**
   * Re-types a `bash("langwatch …")` tool frame as the capability it invoked
   * — BEFORE anything is recorded, so every consumer downstream sees
   * `langwatch.<resource>.<verb>`, never "the agent ran bash".
   */

  // The platform's own link for every resource a lookup surfaced, keyed by the
  // resource id, is remembered in `deps.resourceLinks` — a per-CONVERSATION
  // Redis store, NOT an instance field. The relay is per-turn; a navigate in a
  // later turn must still resolve a link a lookup surfaced in an earlier one.

  private constructor(private readonly deps: LangyTurnRelayDeps) {}

  static create(options: {
    conversations: LangyRelayConversations;
    baseHost: string;
    buffer: LangyRelayBuffer;
    resourceLinks: LangyResourceLinksRepository;
    /** The turn's own seen-nonce set; `reserveFrameNonce` overrides it. */
    frameDedup?: LangyFrameDedupRepository;
    /** The per-turn handoff, read project-scoped; the two functions below override it. */
    handoff?: LangyTurnHandoffRepository;
    reserveFrameNonce?: LangyTurnRelayDeps["reserveFrameNonce"];
    readHandoffRunToken?: LangyTurnRelayDeps["readHandoffRunToken"];
    refreshHandoffTtl?: LangyTurnRelayDeps["refreshHandoffTtl"];
    parkHandoffResumeToken?: LangyTurnRelayDeps["parkHandoffResumeToken"];
    resolveResourceUrl?: LangyTurnRelayDeps["resolveResourceUrl"];
    logger?: LangyTurnRelayDeps["logger"];
  }): RedisLangyTurnRelayRepository {
    const { buffer, resourceLinks, frameDedup } = options;
    const handoff = options.handoff ?? null;
    const reserveFrameNonce =
      options.reserveFrameNonce ?? frameDedup?.reserveFrameNonce.bind(frameDedup);
    if (!reserveFrameNonce) {
      throw new Error("Langy relay requires frame nonce deduplication");
    }
    return new RedisLangyTurnRelayRepository({
      conversations: options.conversations,
      buffer,
      reserveFrameNonce,
      ...(options.readHandoffRunToken
        ? { readHandoffRunToken: options.readHandoffRunToken }
        : handoffRunTokenReader(handoff)),
      ...(options.refreshHandoffTtl
        ? { refreshHandoffTtl: options.refreshHandoffTtl }
        : handoffTtlRefresher(handoff)),
      ...(options.parkHandoffResumeToken
        ? { parkHandoffResumeToken: options.parkHandoffResumeToken }
        : handoffResumeTokenParker(handoff)),
      ...handoffFinishMarker(handoff),
      resourceLinks,
      ...(options.resolveResourceUrl ? { resolveResourceUrl: options.resolveResourceUrl } : {}),
      ...(options.logger ? { logger: options.logger } : {}),
      baseHost: options.baseHost,
    });
  }

  async handle(raw: unknown): Promise<LangyRelayOutcome> {
    const envelopeParse = langyFrameEnvelopeSchema.safeParse(raw);
    if (!envelopeParse.success) {
      return this.reject({ reason: "malformed-envelope" });
    }
    const envelope = envelopeParse.data;

    // Authenticity FIRST — no field is trusted until the MAC checks out. The
    // runToken is looked up by the (as-yet-unverified) conversationId; a wrong
    // conversationId simply yields a token the MAC won't match against.
    const runToken = await this.loadRunToken({
      conversationId: envelope.conversationId,
      projectId: envelope.projectId,
      turnId: envelope.turnId,
    });
    if (runToken === null) {
      return this.reject({ reason: "no-run-token", envelope });
    }
    if (!verifyFrame(runToken, envelope)) {
      return this.reject({ reason: "bad-signature", envelope });
    }

    // Pin to THIS connection's conversation+turn (turnId is now authenticated).
    // The first verified frame pins; any later frame from a different turn is a
    // cross-turn replay and is refused.
    if (!this.checkTurn(envelope)) {
      return this.reject({ reason: "wrong-turn", envelope });
    }

    // Intra-turn replay: a redelivered/duplicated frameNonce is dropped.
    const fresh = await this.deps.reserveFrameNonce({
      conversationId: envelope.conversationId,
      turnId: envelope.turnId,
      frameNonce: envelope.frameNonce,
    });
    if (!fresh) return { status: "duplicate" };

    const frameParse = langyRelayFrameSchema.safeParse(safeJson(envelope.payload));
    if (!frameParse.success) {
      return this.reject({ reason: "invalid-payload", envelope });
    }

    return this.apply(envelope, frameParse.data);
  }

  private async loadRunToken({
    conversationId,
    projectId,
    turnId,
  }: {
    conversationId: string;
    projectId: string;
    turnId: string;
  }): Promise<string | null> {
    // Cache only a REAL token. A null from a transient projection lag must NOT
    // be cached: the old `=== undefined` guard cached the null and dropped every
    // subsequent frame on the connection as no-run-token (prod: a first turn lost
    // its whole first ~5 minutes of progress frames).
    if (this.runToken != null) return this.runToken;

    // Synchronous source first: the per-turn handoff carries the EXACT token the
    // worker signed with, written before dispatch — so the first frames of a
    // brand-new conversation (whose RunToken projection is still queued) are
    // authenticated instead of dropped.
    let fromHandoff: LangyHandoffRunTokenLookup | undefined;
    try {
      fromHandoff = await this.deps.readHandoffRunToken?.({
        projectId,
        conversationId,
        turnId,
      });
    } catch (error) {
      // Falling THROUGH to the projection is the entire point of the two-stage
      // lookup, so a transient Redis blip on this hot path must not propagate
      // out of handle() and tear down the whole relay stream.
      this.deps.logger?.warn(
        {
          projectId,
          conversationId,
          turnId,
          error: error instanceof Error ? error.message : String(error),
        },
        "langy relay handoff runToken read failed; falling back to the projection",
      );
      fromHandoff = { kind: "miss" };
    }
    if (fromHandoff?.kind === "hit") {
      this.runToken = fromHandoff.runToken;
      return fromHandoff.runToken;
    }

    // Fallback: the durable RunToken projection. Covers a handoff that aged out
    // past its TTL on a very long turn, and keeps working when no handoff dep is
    // wired (unit tests).
    const fromProjection = await this.deps.conversations.findRunToken({
      projectId,
      conversationId,
    });
    if (fromProjection) this.runToken = fromProjection;
    return fromProjection;
  }

  private checkTurn(envelope: LangyFrameEnvelope): boolean {
    if (this.pinned === null) {
      this.pinned = {
        projectId: envelope.projectId,
        conversationId: envelope.conversationId,
        turnId: envelope.turnId,
      };
      return true;
    }
    // projectId is pinned too: the runToken is cached after frame 1 while apply() reads projectId
    // off each envelope, so without this a caller holding a valid token could switch projectId on
    // later frames and sign them with the token they already have — writing this conversation's
    // frames under another tenant's id. Signing projectId only means something if every frame is
    // held to the pinned value.
    return (
      this.pinned.projectId === envelope.projectId &&
      this.pinned.conversationId === envelope.conversationId &&
      this.pinned.turnId === envelope.turnId
    );
  }

  private async apply(
    envelope: LangyFrameEnvelope,
    frame: LangyRelayFrame,
  ): Promise<LangyRelayOutcome> {
    const { projectId, conversationId, turnId } = envelope;
    const at = { conversationId, turnId };

    switch (frame.type) {
      case "delta":
        await this.deps.buffer.appendChunk({ ...at, text: frame.text });
        return { status: "applied" };

      case "reasoning":
        // Ephemeral thinking tokens — live edge only, never durable. Same live
        // channel as status/progress; the browser shows them while they stream
        // and drops them on settle (no fold ingest, no message part).
        await this.deps.buffer.appendReasoning({ ...at, text: frame.text });
        return { status: "applied" };

      case "status":
        await this.deps.buffer.appendStatus({ ...at, status: frame.status });
        return { status: "applied" };

      case "progress":
        return this.applyProgress(envelope, frame);

      case "heartbeat":
        return this.applyHeartbeat(envelope);

      case "plan":
        // A full plan snapshot. Both a LIVE checklist (buffer) and a DURABLE
        // record (plan_updated, last-write-wins on the turn fold). The live card
        // lands first so the checklist reconciles as promptly as the tokens; the
        // durable event survives reload. Redelivery already died at the frameNonce
        // gate above, so this dispatches at-most-once per distinct snapshot.
        await this.deps.buffer.appendPlan({ ...at, items: frame.items });
        await this.deps.conversations.recordPlanUpdated({
          projectId,
          ...at,
          items: frame.items,
        });
        return { status: "applied" };

      case "card":
        // A live UI card in the ordered stream. Rendered via the milestone slot
        // (kind + detail); card `data` is carried on the stream for the renderer.
        await this.deps.buffer.appendMilestone({
          ...at,
          kind: frame.kind,
          ...(frame.detail !== undefined ? { detail: frame.detail } : {}),
        });
        return { status: "applied" };

      case "tool":
        return this.applyToolFrame(envelope, frame);

      case "final":
        return this.applyFinal(envelope, frame);

      case "error":
        return this.applyError(envelope, frame);

      case "handoff":
        return this.applyHandoff(envelope, frame);
    }
  }

  private async applyProgress(
    envelope: LangyFrameEnvelope,
    frame: Extract<LangyRelayFrame, { type: "progress" }>,
  ): Promise<LangyRelayOutcome> {
    const { conversationId, turnId } = envelope;
    const at = { conversationId, turnId };
    await this.deps.buffer.appendProgress({
      ...at,
      ...(frame.message !== undefined ? { message: frame.message } : {}),
      ...(frame.progress !== undefined ? { progress: frame.progress } : {}),
      ...(frame.current !== undefined ? { current: frame.current } : {}),
      ...(frame.total !== undefined ? { total: frame.total } : {}),
      ...(frame.batchItems !== undefined ? { batchItems: frame.batchItems } : {}),
      ...(frame.batchDurationMs !== undefined ? { batchDurationMs: frame.batchDurationMs } : {}),
    });
    return { status: "applied" };
  }

  private async applyHeartbeat(envelope: LangyFrameEnvelope): Promise<LangyRelayOutcome> {
    const { projectId, conversationId, turnId } = envelope;
    const at = { conversationId, turnId };
    // Liveness only — refresh the turn's freshness, write no content.
    await this.deps.buffer.heartbeat(at);
    // The same proof of life extends the handoff. One EXPIRE, never a
    // rewrite of the record: this frame says the worker is alive, not that
    // anything about the turn's resume inputs changed.
    try {
      await this.deps.refreshHandoffTtl?.(at);
    } catch (error) {
      // A heartbeat that reached the buffer has done its job. Failing the
      // frame over the handoff would report a live worker as unreachable,
      // which is the fault this refresh exists to prevent.
      this.deps.logger?.warn(
        {
          projectId,
          ...at,
          error: error instanceof Error ? error.message : String(error),
        },
        "langy relay handoff ttl refresh failed; the handoff keeps its current expiry",
      );
    }
    return { status: "applied" };
  }

  private async applyToolFrame(
    envelope: LangyFrameEnvelope,
    frame: Extract<LangyRelayFrame, { type: "tool" }>,
  ): Promise<LangyRelayOutcome> {
    const { projectId, conversationId, turnId } = envelope;
    const at = { conversationId, turnId };
    // A SOLE `langwatch navigate open <resourceId>` call is not a lookup —
    // it is the agent naming WHICH already-surfaced resource to open. It
    // never becomes a visible tool card or a durable event (live-only,
    // see `resourceLinks`); everything else goes through the normal path.
    const invocation = this.soleNavigateInvocationOf(frame);
    if (invocation) {
      return this.applyNavigateTool({ projectId, at, frame, invocation });
    }

    // The model sometimes CHAINS the navigate onto its lookup (`…get X --format json &&
    // langwatch navigate open X`). The chained call keeps its normal life — card, durable
    // record; the other segments are real work — but each navigate segment still fires: the id
    // comes from the command string and the address only ever from the link store, so compound
    // stdout changes nothing here.
    if (frame.phase === "end" && !frame.isError) {
      for (const chained of this.chainedNavigateInvocationsOf(frame)) {
        await this.applyNavigateTool({ projectId, at, frame, invocation: chained });
      }
    }
    return this.applyTool(projectId, at, frame);
  }

  private async applyFinal(
    envelope: LangyFrameEnvelope,
    frame: Extract<LangyRelayFrame, { type: "final" }>,
  ): Promise<LangyRelayOutcome> {
    const { projectId, conversationId, turnId } = envelope;
    const at = { conversationId, turnId };
    // The one terminal meaning the turn finished (Stop/handoff end the
    // stream but never claim no reply). Only place that sees both the
    // durable message and the live stream, so the backstop decides both.
    const { backstopped, text: backstopText } = await this.deps.buffer.markEnd({
      ...at,
      backstopSilentTurn: (frame.text ?? "").trim() === "",
    });
    const text = backstopped ? (backstopText ?? LANGY_EMPTY_TURN_FALLBACK) : frame.text;
    // markEnd first: it flushes the last tokens, so the turn's own account
    // of what happened when is complete on the stream before the ingest
    // reads it back to record the parts in that order.
    await this.deps.conversations.ingestAgentTurnResult({
      projectId,
      conversationId,
      turnId,
      status: "completed",
      ...(text !== undefined ? { text } : {}),
      ...(frame.toolCalls !== undefined ? { toolCalls: frame.toolCalls } : {}),
    });
    await this.markFinished({ projectId, ...at });
    return { status: "terminal" };
  }

  private async applyError(
    envelope: LangyFrameEnvelope,
    frame: Extract<LangyRelayFrame, { type: "error" }>,
  ): Promise<LangyRelayOutcome> {
    const { projectId, conversationId, turnId } = envelope;
    const at = { conversationId, turnId };
    // The LIVE edge must carry the SAME classified, serialized domain error the durable path
    // records — not the raw frame message. The browser reads the error off the stream as a JSON
    // domain error (readLangyStreamError); a raw string parses as null and collapses every
    // named failure into the generic "Something went wrong".
    const classified = LangyTurnErrors.fromErrorFrame({
      code: frame.code ?? frame.error,
      ...(frame.herr !== undefined ? { cause: frame.herr } : {}),
    });
    await this.deps.buffer.markError({
      ...at,
      error: LangyTurnErrors.serialize(classified),
    });
    await this.deps.conversations.ingestAgentTurnResult({
      projectId,
      conversationId,
      turnId,
      status: "failed",
      ...(frame.code !== undefined ? { errorCode: frame.code } : {}),
      ...(frame.herr !== undefined ? { errorCause: frame.herr } : {}),
    });
    await this.markFinished({ projectId, ...at });
    return { status: "terminal" };
  }

  /** Only once the outcome is recorded: an unrecorded turn must still be dispatchable. */
  private async markFinished(turn: {
    projectId: string;
    conversationId: string;
    turnId: string;
  }): Promise<void> {
    const { conversationId, turnId } = turn;
    try {
      await this.deps.markTurnFinished?.({ conversationId, turnId });
    } catch (error) {
      this.deps.logger?.warn(
        { ...turn, error: error instanceof Error ? error.message : String(error) },
        "langy relay could not mark the turn finished; a later dispatch may run it again",
      );
    }
  }

  private async applyHandoff(
    envelope: LangyFrameEnvelope,
    frame: Extract<LangyRelayFrame, { type: "handoff" }>,
  ): Promise<LangyRelayOutcome> {
    const { projectId, conversationId, turnId } = envelope;
    const at = { conversationId, turnId };
    // ADR-048: the worker checkpointed on shutdown. While the turn's handoff is
    // parked, the token goes into it and the turn stays running: the liveness
    // re-drive revives this same turn on a fresh worker. Otherwise the live
    // stream ends and the token waits for the next message.
    const resumeToken = frame.resumeToken ?? "";
    if (resumeToken !== "" && (await this.parkResumeToken({ projectId, ...at, resumeToken }))) {
      await this.deps.buffer.appendStatus({ ...at, status: "Reconnecting to the agent…" });
      return { status: "terminal" };
    }
    await this.deps.buffer.markEnd(at);
    if (frame.resumeToken !== undefined && frame.resumeToken !== "") {
      await this.deps.conversations.recordTurnHandoff({
        projectId,
        conversationId,
        turnId,
        token: frame.resumeToken,
      });
    }
    return { status: "terminal" };
  }

  private async parkResumeToken(input: {
    projectId: string;
    conversationId: string;
    turnId: string;
    resumeToken: string;
  }): Promise<boolean> {
    try {
      return (await this.deps.parkHandoffResumeToken?.(input)) ?? false;
    } catch (error) {
      this.deps.logger?.warn(
        {
          projectId: input.projectId,
          conversationId: input.conversationId,
          turnId: input.turnId,
          error: error instanceof Error ? error.message : String(error),
        },
        "langy relay could not park the resume token; the next message resumes the turn",
      );
      return false;
    }
  }

  private async applyTool(
    projectId: string,
    at: { conversationId: string; turnId: string },
    frame: Extract<LangyRelayFrame, { type: "tool" }>,
  ): Promise<LangyRelayOutcome> {
    // Re-type a shell call that was really the LangWatch CLI: typed name,
    // stdout reduced to its JSON document, and the result digest computed.
    // Anything else passes through untouched (identity, not a copy).
    const call = normalizeToolFrame({
      frame: {
        id: frame.id,
        name: frame.name,
        phase: frame.phase,
        ...(frame.title !== undefined ? { title: frame.title } : {}),
        ...(frame.input !== undefined ? { input: frame.input } : {}),
        ...(frame.output !== undefined ? { output: frame.output } : {}),
        ...(frame.isError !== undefined ? { isError: frame.isError } : {}),
        ...(frame.result !== undefined ? { result: frame.result } : {}),
        ...(frame.local !== undefined ? { local: frame.local } : {}),
      },
    });

    await this.rememberSoleInvocationLink({ at, frame, call });

    // Live card first so it opens as promptly as the tokens flow…
    await this.appendLiveTool({ at, frame, call });
    // A capability's present-continuous sub-status ("Searching traces…") for the
    // live status line — emitted AFTER the tool frame so the cold-start clear (it
    // fires on the tool entry, once per turn) cannot wipe it, and cleared with an
    // empty status when the call settles, so it shows only between the step's
    // start and its output. Non-capability calls (a raw bash) carry no label.
    const progress = wordCapabilityProgress(call.name);
    if (progress.outcome === "worded") {
      await this.deps.buffer.appendStatus({
        ...at,
        status: frame.phase === "start" ? `${progress.headline}…` : "",
      });
    }

    // …then the durable milestone (a tool call is a meaningful audit event).
    await this.recordToolMilestone({ projectId, at, frame, call });
    return { status: "applied" };
  }

  /** Remember a resource's platform link — the ONLY thing a later `navigate` may resolve from. */
  private async rememberSoleInvocationLink({
    at,
    frame,
    call,
  }: {
    at: { conversationId: string; turnId: string };
    frame: Extract<LangyRelayFrame, { type: "tool" }>;
    call: LangyToolFrame;
  }): Promise<void> {
    if (frame.phase !== "end" || call.isError) return;
    const command = extractShellCommand({
      id: frame.id,
      name: frame.name,
      phase: frame.phase,
      ...(frame.input !== undefined ? { input: frame.input } : {}),
    });
    if (command && isSoleLangwatchInvocation(command)) {
      await this.rememberResourceLink(at, call);
    }
  }

  private async appendLiveTool({
    at,
    frame,
    call,
  }: {
    at: { conversationId: string; turnId: string };
    frame: Extract<LangyRelayFrame, { type: "tool" }>;
    call: LangyToolFrame;
  }): Promise<void> {
    await this.deps.buffer.appendTool({
      ...at,
      id: call.id,
      name: call.name,
      phase: frame.phase,
      ...(call.title !== undefined ? { title: call.title } : {}),
      ...(call.input !== undefined ? { input: call.input } : {}),
      ...(call.output !== undefined ? { output: call.output } : {}),
      ...(call.isError !== undefined ? { isError: call.isError } : {}),
      ...(call.digest !== undefined ? { digest: call.digest } : {}),
      ...(call.result !== undefined ? { result: call.result } : {}),
      ...(call.local !== undefined ? { local: call.local } : {}),
    });
  }

  private async recordToolMilestone({
    projectId,
    at,
    frame,
    call,
  }: {
    projectId: string;
    at: { conversationId: string; turnId: string };
    frame: Extract<LangyRelayFrame, { type: "tool" }>;
    call: LangyToolFrame;
  }): Promise<void> {
    if (frame.phase === "start") await this.recordToolStarted({ projectId, at, frame, call });
    else await this.recordToolCompleted({ projectId, at, frame, call });
  }

  private async recordToolStarted({
    projectId,
    at,
    frame,
    call,
  }: {
    projectId: string;
    at: { conversationId: string; turnId: string };
    frame: Extract<LangyRelayFrame, { type: "tool" }>;
    call: LangyToolFrame;
  }): Promise<void> {
    await this.deps.conversations.recordToolCallStarted({
      projectId,
      ...at,
      toolCallId: call.id,
      toolName: call.name,
      ...(frame.command !== undefined ? { command: frame.command } : {}),
      ...(call.input !== undefined ? { input: call.input } : {}),
    });
  }

  private async recordToolCompleted({
    projectId,
    at,
    frame,
    call,
  }: {
    projectId: string;
    at: { conversationId: string; turnId: string };
    frame: Extract<LangyRelayFrame, { type: "tool" }>;
    call: LangyToolFrame;
  }): Promise<void> {
    await this.deps.conversations.recordToolCallCompleted({
      projectId,
      ...at,
      toolCallId: call.id,
      toolName: call.name,
      ...(call.isError !== undefined ? { isError: call.isError } : {}),
      ...(frame.command !== undefined ? { command: frame.command } : {}),
      ...(call.input !== undefined ? { input: call.input } : {}),
      ...(frame.durationMs !== undefined ? { durationMs: frame.durationMs } : {}),
      ...(call.isError && call.output !== undefined ? { errorText: call.output } : {}),
    });
  }

  /**
   * Cache a settled call's platform link under the conversation, keyed by the resource it named.
   */
  private async rememberResourceLink(
    at: { conversationId: string; turnId: string },
    call: LangyToolFrame,
  ): Promise<void> {
    if (!call.result) return;
    const payload = cliToolResultPayload(call.result);

    // Every nested item that carries its own precise link (a LIST surfaces
    // many resources in one call), keyed by each id it answers to.
    const links = new Map(collectItemPlatformLinks(payload).map(({ id, href }) => [id, href]));

    // The single-resource shape: the call's digest names the resource, the
    // payload's top-level link addresses it.
    const primaryId = call.digest?.primaryId;
    const platformUrl = extractPlatformUrl(payload);
    if (primaryId && platformUrl && isPreciseResourceHref(platformUrl)) {
      links.set(primaryId, platformUrl);
      for (const id of nestedResourceIds(platformUrl)) {
        links.set(id, platformUrl);
      }
    }

    if (links.size === 0) return;
    await this.deps.resourceLinks.remember({
      conversationId: at.conversationId,
      links: Array.from(links, ([id, href]) => ({ id, href })),
    });
  }

  /**
   * Whether a tool frame is the dedicated `langwatch navigate open <resourceId>` call, and — if so
   * — the resource id it named.
   */
  private shellCommandOfFrame(frame: Extract<LangyRelayFrame, { type: "tool" }>): string | null {
    return extractShellCommand({
      id: frame.id,
      name: frame.name,
      phase: frame.phase,
      ...(frame.input !== undefined ? { input: frame.input } : {}),
    });
  }

  /**
   * The frame IS one plain `langwatch navigate open <resourceId>` call and
   * nothing else — the shape the relay intercepts whole (invisible: no card,
   * no durable record).
   */
  private soleNavigateInvocationOf(
    frame: Extract<LangyRelayFrame, { type: "tool" }>,
  ): { resourceId: string } | null {
    const command = this.shellCommandOfFrame(frame);
    if (!command || !isSoleLangwatchInvocation(command)) return null;
    return extractNavigateResourceId(parseLangwatchCommand(command));
  }

  /**
   * Navigate segments riding a COMPOUND command (`…get X && langwatch
   * navigate open X`). The call itself stays on the normal tool path — only
   * the navigation side-effect is read off the command string.
   */
  private chainedNavigateInvocationsOf(
    frame: Extract<LangyRelayFrame, { type: "tool" }>,
  ): { resourceId: string }[] {
    const command = this.shellCommandOfFrame(frame);
    if (!command) return [];
    return parseAllLangwatchCommands(command)
      .map(extractNavigateResourceId)
      .filter((inv): inv is { resourceId: string } => inv !== null);
  }

  /**
   * Resolve a navigate instruction and push it to the live edge — NEVER to the durable log (see
   * `LangyStreamEntry`'s `navigate` variant).
   */
  private async applyNavigateTool({
    projectId,
    at,
    frame,
    invocation,
  }: {
    projectId: string;
    at: { conversationId: string; turnId: string };
    frame: Extract<LangyRelayFrame, { type: "tool" }>;
    invocation: { resourceId: string };
  }): Promise<LangyRelayOutcome> {
    if (frame.phase === "start" || frame.isError) return { status: "applied" };

    // The conversation's remembered link first; on a miss, the platform's own
    // verified lookup (project-scoped) — the cache is an optimization, not
    // the source of truth for what the id addresses.
    const remembered = await this.deps.resourceLinks.resolve({
      conversationId: at.conversationId,
      id: invocation.resourceId,
    });
    let platformUrl: string | null = null;
    if (remembered.kind === "hit") platformUrl = remembered.href;
    else if (this.deps.resolveResourceUrl) {
      platformUrl = await this.deps.resolveResourceUrl({
        projectId,
        resourceId: invocation.resourceId,
      });
    }
    if (!platformUrl) return { status: "applied" }; // not resolvable in this project — drop

    const href = toRelativeSameOriginHref({
      url: platformUrl,
      origin: this.deps.baseHost,
    });
    if (!href) return { status: "applied" }; // resolves outside the app — drop

    await this.deps.buffer.appendNavigate({ ...at, href });
    return { status: "applied" };
  }

  private reject({
    reason,
    envelope,
  }: {
    reason: LangyRelayRejection;
    envelope?: Pick<LangyFrameEnvelope, "conversationId" | "turnId" | "projectId">;
  }): LangyRelayOutcome {
    // The envelope ids are CLAIMED, not verified, for every reason that fires
    // before the MAC check — but a flood of bad-signature frames is exactly
    // when an operator needs to know which conversation is being replayed at,
    // so the claim is worth logging as long as it's labelled as one.
    this.deps.logger?.warn(
      {
        reason,
        ...(envelope
          ? {
              claimedProjectId: envelope.projectId,
              claimedConversationId: envelope.conversationId,
              claimedTurnId: envelope.turnId,
            }
          : {}),
      },
      "langy relay dropped a frame",
    );
    return { status: "rejected", reason };
  }
}

/** Parse a JSON string, returning null (not throwing) on malformed input. */
function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

function handoffRunTokenReader(
  handoff: LangyTurnHandoffRepository | null,
): Pick<LangyTurnRelayDeps, "readHandoffRunToken"> {
  if (!handoff) return {};
  return {
    readHandoffRunToken: async ({ projectId, conversationId, turnId }) => {
      const lookup = await handoff.read({ conversationId, turnId });
      if (lookup.kind === "miss" || lookup.handoff.projectId !== projectId) return { kind: "miss" };
      const { runToken } = lookup.handoff;
      return runToken ? { kind: "hit", runToken } : { kind: "miss" };
    },
  };
}

function handoffResumeTokenParker(
  handoff: LangyTurnHandoffRepository | null,
): Pick<LangyTurnRelayDeps, "parkHandoffResumeToken"> {
  if (!handoff) return {};
  return {
    parkHandoffResumeToken: async ({ projectId, conversationId, turnId, resumeToken }) => {
      const lookup = await handoff.read({ conversationId, turnId });
      if (lookup.kind === "miss" || lookup.handoff.projectId !== projectId) return false;
      await handoff.stash({
        ...lookup.handoff,
        credentials: withoutWorkerSessionKey(lookup.handoff.credentials),
        resumeToken,
        resumeParkedAt: nowInstant().epochMilliseconds,
      });
      return true;
    },
  };
}

function handoffTtlRefresher(
  handoff: LangyTurnHandoffRepository | null,
): Pick<LangyTurnRelayDeps, "refreshHandoffTtl"> {
  if (!handoff) return {};
  return {
    refreshHandoffTtl: async ({ conversationId, turnId }) => {
      await handoff.refresh({ conversationId, turnId });
    },
  };
}

function handoffFinishMarker(
  handoff: LangyTurnHandoffRepository | null,
): Pick<LangyTurnRelayDeps, "markTurnFinished"> {
  if (!handoff) return {};
  return {
    markTurnFinished: ({ conversationId, turnId }) =>
      handoff.markStopped({ conversationId, turnId }),
  };
}

/** The exiting worker revokes its session key, so the revived turn mints a fresh one. */
function withoutWorkerSessionKey(credentials: LangyWorkerCredentials): LangyWorkerCredentials {
  if (credentials.langwatchKeyRole === LANGY_WORKER_KEY_ROLE.TEAM) return credentials;
  const { langwatchApiKey: _key, langwatchApiKeyId: _keyId, ...rest } = credentials;
  return rest;
}
