import type { LangWatchQLKeyReach } from "@langwatch/analytics-contract";
import { generate } from "@langwatch/ksuid";
import { createLogger, type Logger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type { AnalyticsLangyKeyQueryRepository } from "../repositories/analytics-langy-key-query.repository.ts";

const defaultLogger = createLogger("langwatch:analytics:langy-key-queries");

/**
 * Records each query a Langy session key runs, by the authenticated key's id, around the run.
 * The run never waits for the record; the repository keeps the end if its start lands later.
 * Spec: modules/analytics/specs/analytics-langy-key-queries.feature
 */
export class AnalyticsLangyKeyQueryService {
  private constructor(
    private readonly settings: Readonly<{
      repository: AnalyticsLangyKeyQueryRepository;
      logger: Pick<Logger, "warn">;
      now: () => number;
    }>,
  ) {}

  static create({
    repository,
    logger = defaultLogger,
    now = () => nowInstant().epochMilliseconds,
  }: {
    repository: AnalyticsLangyKeyQueryRepository;
    logger?: Pick<Logger, "warn">;
    now?: () => number;
  }): AnalyticsLangyKeyQueryService {
    return new AnalyticsLangyKeyQueryService({ repository, logger, now });
  }

  /** Runs `run`; for a Langy session key, records its start and, unless aborted, its end. */
  async track<Answer>({
    reach,
    signal,
    run,
  }: {
    reach: LangWatchQLKeyReach | undefined;
    signal?: AbortSignal;
    run: () => Promise<Answer>;
  }): Promise<Answer> {
    const apiKeyId = reach?.kind === "apiKey" && reach.isLangySessionKey ? reach.apiKeyId : null;
    if (!apiKeyId) return run();
    const { repository, logger, now } = this.settings;
    const queryId = generate("analytics").toString();
    let isLogged = false;
    const send = async (write: () => Promise<void>): Promise<void> => {
      try {
        await write();
      } catch (error) {
        if (isLogged) return;
        isLogged = true;
        logger.warn({ apiKeyId, error: faultName(error) }, "Langy key query record not written");
      }
    };
    const startedAt = now();
    void send(() => repository.recordStart({ apiKeyId, queryId, startedAt }));
    let state: "ok" | "failed" = "failed";
    try {
      const answer = await run();
      state = "ok";
      return answer;
    } finally {
      if (!signal?.aborted) {
        const entry = { state, startedAt, endedAt: now() };
        void send(() => repository.recordEnd({ apiKeyId, queryId, entry }));
      }
    }
  }
}

/** Only its name: a store's message may quote what was sent to it. */
function faultName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}
