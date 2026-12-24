import type {
  LangWatchQLKeyReach,
  LangyKeyQueryCounts,
  LangyKeyQueryCountsInput,
} from "@langwatch/analytics-contract";
import { generate } from "@langwatch/ksuid";
import { createLogger, type Logger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type { AnalyticsLangyKeyQueryRepository } from "../repositories/analytics-langy-key-query.repository.ts";
import { countQueriesWithin } from "../rules/analytics-langy-key-query.rules.ts";

const STORE_WAIT_MS = 500;
const defaultLogger = createLogger("langwatch:analytics:langy-key-queries");

/**
 * Records each query a Langy session key runs, by the authenticated key's id, around the run.
 * The record never changes the run: a slow or failing store is logged once and the answer or
 * error goes out as it was. Spec: modules/analytics/specs/analytics-langy-key-queries.feature
 */
export class AnalyticsLangyKeyQueryService {
  private constructor(
    private readonly settings: Readonly<{
      repository: AnalyticsLangyKeyQueryRepository;
      logger: Pick<Logger, "warn">;
      waitMs: number;
      now: () => number;
    }>,
  ) {}

  static create({
    repository,
    logger = defaultLogger,
    waitMs = STORE_WAIT_MS,
    now = () => nowInstant().epochMilliseconds,
  }: {
    repository: AnalyticsLangyKeyQueryRepository;
    logger?: Pick<Logger, "warn">;
    waitMs?: number;
    now?: () => number;
  }): AnalyticsLangyKeyQueryService {
    return new AnalyticsLangyKeyQueryService({ repository, logger, waitMs, now });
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
    const queryId = generate("analytics").toString();
    let isLogged = false;
    const fault = (error: string) => {
      if (isLogged) return;
      isLogged = true;
      this.settings.logger.warn({ apiKeyId, error }, "Langy key query record not written");
    };
    const startedAt = this.settings.now();
    const start = this.settings.repository.recordStart({ apiKeyId, queryId, startedAt });
    const isStarted = await this.#within({ write: start, fault });
    let state: "ok" | "failed" = "failed";
    try {
      const answer = await run();
      state = "ok";
      return answer;
    } finally {
      if (!signal?.aborted) {
        const entry = { state, startedAt, endedAt: this.settings.now() };
        const end = this.settings.repository.recordEnd({ apiKeyId, queryId, entry });
        // One wait per query at most: after a start that took it, the end is sent unawaited.
        if (isStarted) await this.#within({ write: end, fault });
        else end.catch((error: unknown) => fault(faultName(error)));
      }
    }
  }

  /** The queries these keys started in the window; a store fault is the caller's to handle. */
  async countsFor({
    apiKeyIds,
    from,
    until,
  }: LangyKeyQueryCountsInput): Promise<LangyKeyQueryCounts> {
    const states = await this.repository.statesOf({ apiKeyIds });
    const entries = [...states.values()].flat().map((state) => ({ state }));
    return countQueriesWithin({ entries, from, until });
  }

  async #within({
    write,
    fault,
  }: {
    write: Promise<void>;
    fault: (error: string) => void;
  }): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), this.settings.waitMs);
    });
    try {
      const outcome = await Promise.race([write.then(() => "written" as const), late]);
      if (outcome === "late") fault("timeout");
      return outcome === "written";
    } catch (error) {
      fault(faultName(error));
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Only its name: a store's message may quote what was sent to it. */
function faultName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}
