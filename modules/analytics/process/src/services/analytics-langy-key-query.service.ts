import type { LangWatchQLKeyReach } from "@langwatch/analytics-contract";
import { generate } from "@langwatch/ksuid";
import { createLogger, type Logger } from "@langwatch/observability";

import type { AnalyticsLangyKeyQueryRepository } from "../repositories/analytics-langy-key-query.repository.ts";

const STORE_WAIT_MS = 500;
const defaultLogger = createLogger("langwatch:analytics:langy-key-queries");

/**
 * Records each query a Langy session key runs, by the authenticated key's id, around the run.
 * The record never changes the run: a slow or failing store is logged once and the answer or
 * error goes out as it was. Spec: modules/analytics/specs/analytics-langy-key-queries.feature
 */
export class AnalyticsLangyKeyQueryService {
  private constructor(
    private readonly repository: AnalyticsLangyKeyQueryRepository,
    private readonly logger: Pick<Logger, "warn">,
    private readonly waitMs: number,
  ) {}

  static create({
    repository,
    logger = defaultLogger,
    waitMs = STORE_WAIT_MS,
  }: {
    repository: AnalyticsLangyKeyQueryRepository;
    logger?: Pick<Logger, "warn">;
    waitMs?: number;
  }): AnalyticsLangyKeyQueryService {
    return new AnalyticsLangyKeyQueryService(repository, logger, waitMs);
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
      this.logger.warn({ apiKeyId, error }, "Langy key query record not written");
    };
    await this.#within({ write: this.repository.recordStart({ apiKeyId, queryId }), fault });
    let state: "ok" | "failed" = "failed";
    try {
      const answer = await run();
      state = "ok";
      return answer;
    } finally {
      if (!signal?.aborted) {
        await this.#within({
          write: this.repository.recordEnd({ apiKeyId, queryId, state }),
          fault,
        });
      }
    }
  }

  async #within({
    write,
    fault,
  }: {
    write: Promise<void>;
    fault: (error: string) => void;
  }): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), this.waitMs);
    });
    try {
      const outcome = await Promise.race([write.then(() => "written" as const), late]);
      if (outcome === "late") fault("timeout");
    } catch (error) {
      // Only its name: a store's message may quote what was sent to it.
      fault(error instanceof Error ? error.name : "unknown");
    } finally {
      clearTimeout(timer);
    }
  }
}
