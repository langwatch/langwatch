import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import type { TraceApi } from "@langwatch/trace-contract";

import { judgesArrivingTraces } from "../../../rules/online-evaluation-results.rules.ts";

/** A results page waits this long for the late traces, then answers without them. */
const LATE_TRACES_TIMEOUT_MS = 1_500;

const logger = createLogger("langwatch:evaluation:online-evaluation-late-traces");

type OnlineEvaluationLateTracesDeps = Readonly<{
  traces: Pick<TraceApi, "countLateTraces">;
  timeoutMs?: number | undefined;
}>;

/** How many traces reached a project too late for its online evaluations to judge them. */
export class OnlineEvaluationLateTracesService {
  static create(deps: OnlineEvaluationLateTracesDeps): OnlineEvaluationLateTracesService {
    return new OnlineEvaluationLateTracesService(deps);
  }

  private constructor(private readonly deps: OnlineEvaluationLateTracesDeps) {}

  /**
   * Per evaluation that judges arriving traces, how many arrived too late since it was created.
   * The count is optional on the wire: a failed or slow read leaves it out, not the whole page.
   */
  async countByMonitor({
    projectId,
    monitors,
    startMs,
    endMs,
  }: {
    projectId: string;
    monitors: readonly MonitorWithEvaluator[];
    startMs: number;
    endMs: number;
  }): Promise<Map<string, number>> {
    const asked = monitors
      .filter((monitor) => judgesArrivingTraces(monitor))
      .map((monitor) => ({
        monitorId: monitor.id,
        since: Math.max(startMs, monitor.createdAt.getTime()),
      }))
      .filter(({ since }) => since < endMs);
    if (asked.length === 0) return new Map();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error("the late traces were not counted in time")),
        this.deps.timeoutMs ?? LATE_TRACES_TIMEOUT_MS,
      );
    });
    try {
      const counts = await Promise.race([
        this.deps.traces.countLateTraces({
          projectId,
          since: asked.map(({ since }) => since),
          until: endMs,
        }),
        deadline,
      ]);
      return new Map(asked.map(({ monitorId }, index) => [monitorId, counts[index] ?? 0]));
    } catch (error) {
      logger.warn({ error, projectId }, "could not count the traces that arrived too late");
      return new Map();
    } finally {
      clearTimeout(timer);
    }
  }
}
