import type { EventingCommands } from "@langwatch/eventing";

import { RunOnlineEvaluationMicrobatchCommand } from "../../../eventing/evaluation-microbatch.commands.ts";
import {
  buildEvaluationMicrobatchPipeline,
  type EvaluationMicrobatchPipeline,
} from "../../../eventing/evaluation-microbatch.pipeline.ts";
import type { RunOnlineEvaluationMicrobatchCommandData } from "../../../eventing/evaluation-microbatch.process.ts";
import type { EvaluationMicrobatchRunService } from "./evaluation-microbatch-run.service.ts";

/** The micro-batch's pipeline and its own sender: the clock sends each project's run. ADR-246. */
export class EvaluationMicrobatchClockService {
  #commands: EventingCommands<EvaluationMicrobatchPipeline> | undefined;

  static create(deps: {
    runner: Pick<EvaluationMicrobatchRunService, "runProject" | "listQueuedProjects">;
  }): EvaluationMicrobatchClockService {
    return new EvaluationMicrobatchClockService(deps.runner);
  }

  private constructor(
    private readonly runner: Pick<
      EvaluationMicrobatchRunService,
      "runProject" | "listQueuedProjects"
    >,
  ) {}

  pipeline({
    deleteDispatchedBefore,
  }: {
    deleteDispatchedBefore: (params: { processName: string; before: number }) => Promise<number>;
  }): EvaluationMicrobatchPipeline {
    return buildEvaluationMicrobatchPipeline({
      runCommand: RunOnlineEvaluationMicrobatchCommand.create(this.runner),
      tick: {
        listQueuedProjects: (input) => this.runner.listQueuedProjects(input),
        sendRun: (data) => this.sendRun(data),
      },
      deleteDispatchedBefore,
    });
  }

  /** Binds the pipeline's own sender. Called once, by the eventing module. */
  connect(commands: EventingCommands<EvaluationMicrobatchPipeline>): void {
    this.#commands = commands;
  }

  private async sendRun(data: RunOnlineEvaluationMicrobatchCommandData): Promise<void> {
    if (!this.#commands) {
      throw new Error("evaluation_microbatch registered no runOnlineEvaluationMicrobatch sender");
    }
    await this.#commands.runOnlineEvaluationMicrobatch.send(data);
  }
}
