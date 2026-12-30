import { createLogger } from "@langwatch/observability";
import { Task } from "@langwatch/task";

import type {
  RunMetricsRecomputeOutcome,
  RunMetricsRecomputeService,
  RunMetricsRecomputeTarget,
} from "../services/run-metrics-recompute.service.ts";

const logger = createLogger("langwatch:scenario:run-metrics-recompute");

const USAGE =
  "scenario-run-metrics-recompute [--apply] <tenantId>:<scenarioRunId>[:<traceId>] [more targets]";

type Recompute = RunMetricsRecomputeService;

const FAILED: ReadonlySet<RunMetricsRecomputeOutcome["outcome"]> = new Set([
  "read_failed",
  "send_failed",
]);

/** `tenantId:scenarioRunId[:traceId]`; the trace id is the rest, so a colon in it survives. */
function parseTarget(arg: string): RunMetricsRecomputeTarget | null {
  const [tenantId, scenarioRunId, ...trace] = arg.split(":");
  if (!tenantId || !scenarioRunId) return null;
  if (trace.length === 0) return { tenantId, scenarioRunId };
  const traceId = trace.join(":");
  return traceId ? { tenantId, scenarioRunId, traceId } : null;
}

/**
 * Asks again for the trace metrics of finished runs whose pull gave up before the trace summary
 * arrived. A dry run unless `--apply`.
 * Spec: modules/scenario/specs/run-metrics-recompute-task.feature
 */
export class RunMetricsRecomputeTask extends Task {
  readonly name = "scenario-run-metrics-recompute";
  readonly description =
    "Sends computeRunMetrics again for finished scenario runs whose trace metrics are missing.";

  private constructor(private readonly service: Recompute) {
    super();
  }

  static create({ recompute }: { recompute: Recompute }): RunMetricsRecomputeTask {
    return new RunMetricsRecomputeTask(recompute);
  }

  async run({ args }: { args: readonly string[]; signal: AbortSignal }): Promise<void> {
    const apply = args.includes("--apply");
    const targets = args.filter((arg) => arg !== "--apply").map(parseTarget);
    if (targets.length === 0 || targets.some((target) => target === null)) {
      throw new Error(`Usage: ${USAGE}`);
    }

    const { outcomes } = await this.service.recompute({
      targets: targets.filter((target) => target !== null),
      apply,
    });
    for (const outcome of outcomes) logger.info(outcome, "Run metrics recompute outcome");
    const failed = outcomes.filter(({ outcome }) => FAILED.has(outcome)).length;
    logger.info(
      { apply, targets: targets.length, outcomes: countByOutcome(outcomes) },
      apply ? "Run metrics recompute sent" : "Run metrics recompute dry run: nothing sent",
    );
    if (failed > 0) {
      throw new Error(
        `${failed} of ${outcomes.length} targets failed to read or send; run the task again`,
      );
    }
  }
}

function countByOutcome(outcomes: readonly { outcome: string }[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { outcome } of outcomes) counts[outcome] = (counts[outcome] ?? 0) + 1;
  return counts;
}
