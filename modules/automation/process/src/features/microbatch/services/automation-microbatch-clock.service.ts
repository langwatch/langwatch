import type { EventingCommands } from "@langwatch/eventing";

import { RunTriggerMicrobatchCommand } from "../../../eventing/automation-microbatch.commands.ts";
import {
  buildAutomationMicrobatchPipeline,
  type AutomationMicrobatchPipeline,
} from "../../../eventing/automation-microbatch.pipeline.ts";
import type { RunTriggerMicrobatchCommandData } from "../../../eventing/automation-microbatch.process.ts";
import type { AutomationMicrobatchRunService } from "./automation-microbatch-run.service.ts";

type MicrobatchRunner = Pick<AutomationMicrobatchRunService, "runProject" | "listQueuedProjects">;

/** The trigger micro-batch's pipeline and its own sender: the clock sends each project's run. */
export class AutomationMicrobatchClockService {
  #commands: EventingCommands<AutomationMicrobatchPipeline> | undefined;

  static create(deps: { runner: MicrobatchRunner }): AutomationMicrobatchClockService {
    return new AutomationMicrobatchClockService(deps.runner);
  }

  private constructor(private readonly runner: MicrobatchRunner) {}

  pipeline({
    deleteDispatchedBefore,
  }: {
    deleteDispatchedBefore: (params: { processName: string; before: number }) => Promise<number>;
  }): AutomationMicrobatchPipeline {
    return buildAutomationMicrobatchPipeline({
      runCommand: RunTriggerMicrobatchCommand.create(this.runner),
      tick: {
        listQueuedProjects: (input) => this.runner.listQueuedProjects(input),
        sendRun: (data) => this.sendRun(data),
      },
      deleteDispatchedBefore,
    });
  }

  /** Binds the pipeline's own sender. Called once, by the eventing module. */
  connect(commands: EventingCommands<AutomationMicrobatchPipeline>): void {
    this.#commands = commands;
  }

  private async sendRun(data: RunTriggerMicrobatchCommandData): Promise<void> {
    if (!this.#commands) {
      throw new Error("automation_microbatch registered no runTriggerMicrobatch sender");
    }
    await this.#commands.runTriggerMicrobatch.send(data);
  }
}
