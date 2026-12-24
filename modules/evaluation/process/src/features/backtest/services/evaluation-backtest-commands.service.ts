import type { EventingCommands } from "@langwatch/eventing";
import { nowInstant } from "@langwatch/time";

import type {
  EvaluationBacktestFinished,
  EvaluationBacktestPageJudged,
  EvaluationBacktestStarted,
} from "../../../eventing/evaluation-backtest.events.ts";
import type { EvaluationBacktestPipeline } from "../../../eventing/evaluation-backtest.pipeline.ts";

type InProject<Data> = Data & Readonly<{ projectId: string }>;

/** Sends a background backtest's commands on its own pipeline; each throws to be retried. */
export class EvaluationBacktestCommandsService {
  static create(): EvaluationBacktestCommandsService {
    return new EvaluationBacktestCommandsService();
  }

  #commands: EventingCommands<EvaluationBacktestPipeline> | undefined;

  private constructor() {}

  /** Binds the pipeline's own senders. Called once, by the eventing module. */
  connect(commands: EventingCommands<EvaluationBacktestPipeline>): void {
    this.#commands = commands;
  }

  async start(started: InProject<EvaluationBacktestStarted>): Promise<void> {
    await this.#senders().startBacktest.send(enveloped(started));
  }

  async pageJudged(judged: InProject<EvaluationBacktestPageJudged>): Promise<void> {
    await this.#senders().recordBacktestPage.send(enveloped(judged));
  }

  async requestStop(run: InProject<{ backtestId: string }>): Promise<void> {
    await this.#senders().requestBacktestStop.send(enveloped(run));
  }

  /** `spentBudget` is left out by every ending but a spent budget's. */
  async finished({
    spentBudget = null,
    ...ending
  }: InProject<Omit<EvaluationBacktestFinished, "spentBudget">> &
    Partial<Pick<EvaluationBacktestFinished, "spentBudget">>): Promise<void> {
    await this.#senders().recordBacktestFinished.send(enveloped({ ...ending, spentBudget }));
  }

  #senders(): EventingCommands<EvaluationBacktestPipeline> {
    if (!this.#commands) {
      throw new Error("evaluation_backtest pipeline senders are not connected yet");
    }
    return this.#commands;
  }
}

function enveloped<Data extends object>({
  projectId,
  ...data
}: InProject<Data>): Omit<InProject<Data>, "projectId"> & { tenantId: string; occurredAt: number } {
  return { ...data, tenantId: projectId, occurredAt: nowInstant().epochMilliseconds };
}
