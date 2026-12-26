import type {
  BatchWindowRecord,
  EvaluationBatchWindowRepository,
} from "../../../repositories/evaluation-batch-window.repository.ts";
import type { OnlineEvaluationResultsRepository } from "../../../repositories/online-evaluation-results.repository.ts";
import { batchCountsConversations } from "../../../rules/evaluation-batch-item.rules.ts";

/** The most of a window's late items one read names. */
const LATE_ITEMS_PER_READ = 1_000;

type EvaluationBatchRefusedTracesDeps = Readonly<{
  windows: Pick<EvaluationBatchWindowRepository, "findLateItems" | "findEndsWithLateItems">;
  results: Pick<OnlineEvaluationResultsRepository, "findBatchCounts" | "findBatchCappedTraceIds">;
}>;

/** A window with late traces a spent limit refused, and every late item its counts hold. */
export type RefusedWindow = Readonly<{
  window: BatchWindowRecord;
  held: Set<string>;
  refused: readonly string[];
}>;

/**
 * Finds the late traces that were sent and then skipped on a spent cap or budget. What a window's
 * own run sent is left out. ADR-261 §11.
 * @see modules/evaluation/specs/online-evaluation-late-traces.feature
 */
export class EvaluationBatchRefusedTracesService {
  static create(deps: EvaluationBatchRefusedTracesDeps): EvaluationBatchRefusedTracesService {
    return new EvaluationBatchRefusedTracesService(deps);
  }

  private constructor(private readonly deps: EvaluationBatchRefusedTracesDeps) {}

  /** Among one evaluation's windows, given oldest first. */
  async findWindows(windows: readonly BatchWindowRecord[]): Promise<RefusedWindow[]> {
    const [oldest] = windows;
    if (!oldest) return [];
    const { projectId, monitorId } = oldest;
    const afterMs = oldest.periodEndMs - 1;
    const ends = new Set(
      await this.deps.windows.findEndsWithLateItems({ projectId, monitorId, afterMs }),
    );
    const withLate = windows.filter(({ periodEndMs }) => ends.has(periodEndMs));
    if (withLate.length === 0) return [];
    const counts = await this.deps.results.findBatchCounts({
      tenantId: projectId,
      monitorId,
      periodEndsMs: withLate.map(({ periodEndMs }) => periodEndMs),
      conversationEndsMs: withLate
        .filter(batchCountsConversations)
        .map(({ periodEndMs }) => periodEndMs),
    });
    const found: RefusedWindow[] = [];
    for (const window of withLate.filter((_, index) => (counts[index]?.capped ?? 0) > 0)) {
      const items = await this.deps.windows.findLateItems(window);
      found.push({
        window,
        held: new Set(items),
        refused: await this.refusedAmong({ window, items }),
      });
    }
    return found;
  }

  private async refusedAmong({
    window,
    items,
  }: {
    window: BatchWindowRecord;
    items: readonly string[];
  }): Promise<string[]> {
    const { projectId, monitorId, periodEndMs } = window;
    const refused: string[] = [];
    for (let from = 0; from < items.length; from += LATE_ITEMS_PER_READ) {
      refused.push(
        ...(await this.deps.results.findBatchCappedTraceIds({
          tenantId: projectId,
          monitorId,
          periodEndMs,
          byConversation: batchCountsConversations(window),
          items: items.slice(from, from + LATE_ITEMS_PER_READ),
        })),
      );
    }
    return refused;
  }
}
