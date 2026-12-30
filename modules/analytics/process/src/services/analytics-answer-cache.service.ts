/**
 * Analytics' short-lived answers, voided when a trace of a read project is archived, restored or
 * erased (ADR-217 §4). Spec: modules/analytics/specs/analytics-timeseries.feature
 */
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type { AnalyticsTraceRemovalHoldRepository } from "../repositories/analytics-trace-removal-hold.repository.ts";

const ANSWER_TTL_MS = 30_000;
/** Outlives an answer cached just before a removal and the removal's own write landing. */
const TRACE_REMOVAL_HOLD_MS = 2 * ANSWER_TTL_MS;
/** How old an answer may be while removals cannot be checked, so a removed trace leaves by then. */
const TRACE_REMOVAL_UNCHECKED_MS = 10_000;
/** Redis queues commands while it reconnects, so a hold not read by then counts as unreadable. */
const TRACE_REMOVAL_HOLD_READ_MS = 500;

const logger = createLogger("langwatch:analytics:answer-cache");

type AnalyticsAnswer<Answer> = {
  /** When its read began: a removal recorded after this may be missing from it. */
  readonly readAt: number;
  readonly expiresAt: number;
  readonly answer: Answer;
};

/** One kind of answer, by whatever names the read. */
export type AnalyticsAnswers<Answer> = Map<string, AnalyticsAnswer<Answer>>;

/**
 * Which cached answers a read may use: none while held, else those read since `since`. One not
 * `checked` against the removals keeps its own answer only a few seconds.
 */
export type AnalyticsCacheTerms = {
  readonly held: boolean;
  readonly checked: boolean;
  readonly since: number;
};

/** Rejects when `read` has not settled within `ms`. */
async function settledWithin<Answer>({
  read,
  ms,
}: {
  read: Promise<Answer>;
  ms: number;
}): Promise<Answer> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([read, late]);
  } finally {
    clearTimeout(timer);
  }
}

export class AnalyticsAnswerCacheService {
  static create({
    holds,
  }: {
    /** Projects a removal just voided the answers of; absent, an answer lives its TTL. */
    holds: AnalyticsTraceRemovalHoldRepository | undefined;
  }): AnalyticsAnswerCacheService {
    return new AnalyticsAnswerCacheService(holds);
  }

  private holdsUnreadableAt = Number.NEGATIVE_INFINITY;

  private constructor(private readonly holds: AnalyticsTraceRemovalHoldRepository | undefined) {}

  /** Voids every replica's cached answers for a project whose traces were removed or restored. */
  async hold({ projectId }: { projectId: string }): Promise<void> {
    await this.holds?.hold({ projectIds: [projectId], ms: TRACE_REMOVAL_HOLD_MS });
  }

  /**
   * None while a removal holds a read project. With the holds unreadable, only an answer read a
   * few seconds ago; one from before that outage never returns once they are readable again.
   */
  async termsFor({ projectIds }: { projectIds: readonly string[] }): Promise<AnalyticsCacheTerms> {
    if (this.holds === undefined || projectIds.length === 0) {
      return { held: false, checked: true, since: Number.NEGATIVE_INFINITY };
    }
    let held = false;
    let checked = true;
    try {
      const read = this.holds.findHeld({ projectIds });
      held = (await settledWithin({ read, ms: TRACE_REMOVAL_HOLD_READ_MS })).length > 0;
    } catch (error) {
      logger.warn({ error }, "trace removal holds unreadable; serving only fresh cached answers");
      this.holdsUnreadableAt = nowInstant().epochMilliseconds;
      checked = false;
    }
    const uncheckedSince = nowInstant().epochMilliseconds - TRACE_REMOVAL_UNCHECKED_MS;
    return { held, checked, since: Math.min(this.holdsUnreadableAt, uncheckedSince) };
  }

  /** The cached answer these terms allow, else a fresh one, kept unless a removal holds. */
  async answer<Answer>({
    answers,
    key,
    terms,
    read,
  }: {
    answers: AnalyticsAnswers<Answer>;
    key: string;
    terms: AnalyticsCacheTerms;
    read: () => Promise<Answer>;
  }): Promise<Answer> {
    const readAt = nowInstant().epochMilliseconds;
    const cached = answers.get(key);
    if (cached && !terms.held && cached.expiresAt > readAt && cached.readAt >= terms.since) {
      return cached.answer;
    }
    answers.delete(key);
    const answer = await read();
    if (!terms.held) {
      const keepMs = terms.checked ? ANSWER_TTL_MS : TRACE_REMOVAL_UNCHECKED_MS;
      answers.set(key, { answer, readAt, expiresAt: nowInstant().epochMilliseconds + keepMs });
    }
    return answer;
  }
}
