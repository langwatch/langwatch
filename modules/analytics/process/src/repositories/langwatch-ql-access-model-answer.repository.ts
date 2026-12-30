/** Whether the LangWatchQL server holds an access model, as the last probe found it. */
export type LangWatchQLAccessModelAnswer = "provisioned" | "not_provisioned";

/** How long an answer the gate stores from its own probe stands, as on main. */
export const LWQL_ACCESS_MODEL_ANSWER_TTL_MS = 5 * 60_000;

/**
 * How long the worker's refreshed answer stands: three 5-minute checks, so it lapses only once
 * two checks in a row failed to store it (ADR-272 Decided 3).
 */
export const LWQL_REFRESHED_ANSWER_TTL_MS = 15 * 60_000;

/**
 * The last probe answer per LangWatchQL server origin, shared by the fleet: the worker's refresh
 * and the gate's own probe store it, each with its lifetime (ADR-200). One server's answer never
 * stands for another's. A store failure throws.
 * @see modules/analytics/specs/analytics-lwql-access-model-answer.feature
 */
export abstract class LangWatchQLAccessModelAnswerRepository {
  /** The answer still held for `origin`, or null once it expired or none was recorded. */
  abstract findAnswer(input: { origin: string }): Promise<LangWatchQLAccessModelAnswer | null>;
  abstract recordAnswer(input: {
    origin: string;
    answer: LangWatchQLAccessModelAnswer;
    ttlMs: number;
  }): Promise<void>;
}
