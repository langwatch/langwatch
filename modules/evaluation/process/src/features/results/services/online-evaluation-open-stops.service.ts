/**
 * Which stopped evaluations still are: a budget raised or freed since the last trace ends a stop
 * that is still marked. A read that fails, or a judge whose model is unknown, keeps the mark.
 * Spec: modules/evaluation/specs/online-evaluation-results.feature
 */
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { z } from "zod";

import type { EvaluationProviderSpend } from "../../../channels/evaluation.channels.ts";
import { judgeModelOf } from "../../../rules/online-evaluation-budget.rules.ts";

type OnlineEvaluationOpenStopsDeps = Readonly<{
  budgets: Pick<EvaluationProviderSpend, "checkOnlineEvaluationBudget">;
}>;

const settingsSchema = z.record(z.string(), z.unknown());
const configSchema = z.object({ settings: settingsSchema });

export class OnlineEvaluationOpenStopsService {
  static create(deps: OnlineEvaluationOpenStopsDeps): OnlineEvaluationOpenStopsService {
    return new OnlineEvaluationOpenStopsService(deps);
  }

  private constructor(private readonly deps: OnlineEvaluationOpenStopsDeps) {}

  /** The ids of the marked monitors whose budgets have room again. */
  async findEnded({
    projectId,
    monitors,
    nowMs,
  }: {
    projectId: string;
    monitors: readonly MonitorWithEvaluator[];
    nowMs: number;
  }): Promise<string[]> {
    const marked = monitors.filter(({ cappedUntil }) => (cappedUntil?.getTime() ?? 0) > nowMs);
    const ended = await Promise.all(
      marked.map(async (monitor) =>
        (await this.hasRoom({ projectId, monitor })) ? [monitor.id] : [],
      ),
    );
    return ended.flat();
  }

  private async hasRoom({
    projectId,
    monitor,
  }: {
    projectId: string;
    monitor: MonitorWithEvaluator;
  }): Promise<boolean> {
    const config = configSchema.safeParse(monitor.evaluator?.config);
    const settings = config.success
      ? config.data.settings
      : settingsSchema.safeParse(monitor.parameters).data;
    const { model } = judgeModelOf(settings);
    if (model === undefined) return false;
    try {
      const check = await this.deps.budgets.checkOnlineEvaluationBudget({
        projectId,
        onlineEvaluationId: monitor.id,
        dailyCapUsd: monitor.dailyCapUsd ?? null,
        model,
        isFresh: true,
      });
      return check.decision === "allow";
    } catch {
      return false;
    }
  }
}
