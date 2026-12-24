/**
 * Answers one run child's judge for its own run's trace over IPC, with no API key: the child pins
 * the run's trace id once, and each read returns that trace as the project's Admins see it. Any
 * other trace id, and any read before the pin holds, is refused. See ADR-229.
 */

import {
  JUDGE_TRACE_MAX_SPANS,
  type JudgeTracePinOutcome,
  type JudgeTraceReadOutcome,
} from "@langwatch/scenario-contract/judge-trace-child-messages";
import type { Protections, TraceApi } from "@langwatch/trace-contract";

import type { ScenarioChildJudgeTraceRun } from "../channels/scenario-child.channel.ts";
import {
  claimJudgeTrace,
  mayReadJudgeTrace,
  OPEN_JUDGE_TRACE_PIN,
  settleJudgeTraceClaim,
  type JudgeTracePin,
} from "../rules/judge-trace-pin.rules.ts";
import { turnSafeTraceProtections } from "../rules/turn-safe-trace-view.rules.ts";

/** The trace reads the judge's answers need: one trace by id, never a thread or a linked trace. */
export type ScenarioJudgeTraceReads = Pick<
  TraceApi,
  | "findExistingTraceIds"
  | "resolveAdminProtections"
  | "readOrderedSpansForTrace"
  | "findTracePresence"
>;

/** One run's pin and reads, for as long as its child lives, in the run's own project only. */
export class ScenarioJudgeTraceReadService implements ScenarioChildJudgeTraceRun {
  static create(input: {
    traces: ScenarioJudgeTraceReads;
    projectId: string;
  }): ScenarioJudgeTraceReadService {
    return new ScenarioJudgeTraceReadService(input);
  }

  #pin: JudgeTracePin = OPEN_JUDGE_TRACE_PIN;
  #protections: Promise<Protections> | undefined;

  private constructor(
    private readonly input: { traces: ScenarioJudgeTraceReads; projectId: string },
  ) {}

  async pin(traceId: string): Promise<JudgeTracePinOutcome> {
    const claim = claimJudgeTrace({ pin: this.#pin, traceId });
    if (claim.outcome === "already-pinned") return { ok: true };
    if (claim.outcome === "refused") return { ok: false, error: claim.reason };
    // Claimed before the await, so a second pin arriving meanwhile is refused.
    this.#pin = claim.pin;
    const isFresh = await this.#isFresh(traceId);
    this.#pin = settleJudgeTraceClaim({ pin: this.#pin, traceId, isFresh });
    return isFresh ? { ok: true } : { ok: false, error: "the trace id is already in use" };
  }

  async read(traceId: string): Promise<JudgeTraceReadOutcome> {
    if (!mayReadJudgeTrace({ pin: this.#pin, traceId })) return { status: 403 };
    const { traces, projectId } = this.input;
    // Counted first: spans only arrive, so a read can only outgrow the count, never fall short.
    const stored = await this.#spanCount(traceId);
    const spans = await traces.readOrderedSpansForTrace({
      projectId,
      traceId,
      protections: await this.#judgeProtections(),
    });
    // Short of the count, the store cut it; at the cap and past the count, it may have.
    const isCut =
      spans.length < stored || (spans.length >= JUDGE_TRACE_MAX_SPANS && spans.length > stored);
    if (stored > JUDGE_TRACE_MAX_SPANS || isCut) return { status: 413 };
    return { status: 200, spans: spans.filter((span) => span.trace_id === traceId) };
  }

  /** The trace's distinct stored spans, the set the read draws from. */
  async #spanCount(traceId: string): Promise<number> {
    const presence = await this.input.traces.findTracePresence({
      projectId: this.input.projectId,
      traceId,
    });
    return presence.reduce((total, row) => total + row.spanCount, 0);
  }

  /**
   * A trace id nobody has written under yet: one that already exists is never the run's own.
   * Spans are checked as well as summaries, since a summary can lag its spans.
   */
  async #isFresh(traceId: string): Promise<boolean> {
    try {
      const [existing, spanCount] = await Promise.all([
        this.input.traces.findExistingTraceIds({
          projectId: this.input.projectId,
          traceIds: [traceId],
        }),
        this.#spanCount(traceId),
      ]);
      return existing.length === 0 && spanCount === 0;
    } catch {
      return false;
    }
  }

  /** Resolved once per run: the judge polls the same trace every second until it settles. */
  #judgeProtections(): Promise<Protections> {
    this.#protections ??= this.input.traces
      .resolveAdminProtections({ projectId: this.input.projectId })
      .then(turnSafeTraceProtections)
      .catch((error: unknown) => {
        this.#protections = undefined;
        throw error;
      });
    return this.#protections;
  }
}
