/** Spec: modules/scenario/specs/scenario-error-redaction.feature */
import { spawn } from "node:child_process";

import type { ChildProcessJobData } from "@langwatch/scenario-contract";
import { describe, expect, it } from "vitest";

import type { ScenarioExecutionRunner } from "../../app/scenario.app.ts";
import {
  type ExecutionJobData,
  ScenarioExecutionPoolService,
} from "../../services/scenario-execution-pool.service.ts";
import { superviseScenarioChild } from "../scenario-child.supervisor.channel.ts";

const MARKER = "zq7marka";
const CRASH = `Error: ${MARKER}\n`;

/** Reads its job, prints the marker on both streams and exits with an error. */
const FAILING_CHILD = `
  process.stdin.resume().on("end", () => {
    process.stdout.write("said ${MARKER}\\n");
    process.stderr.write(${JSON.stringify(CRASH)}, () => process.exit(1));
  });
`;

const RUN: ExecutionJobData = {
  projectId: "project-1",
  scenarioId: "scenario-1",
  scenarioRunId: "run-1",
  batchRunId: "batch-1",
  setId: "set-1",
  target: { type: "http", referenceId: "agent-1" },
};

const JOB: ChildProcessJobData = {
  context: {
    projectId: "project-1",
    scenarioId: "scenario-1",
    setId: "set-1",
    batchRunId: "batch-1",
  },
  scenario: { id: "scenario-1", name: "Test", situation: "Ask", criteria: [], labels: [] },
  adapterData: {
    type: "http",
    agentId: "agent-1",
    url: "https://agent.example.test",
    method: "POST",
    headers: [],
    secrets: {},
  },
  nlpServiceUrl: "http://nlp.example.test",
  target: { type: "http", referenceId: "agent-1" },
  parameters: {},
};

class HeldRunner implements ScenarioExecutionRunner {
  execute(): Promise<void> {
    return new Promise(() => {});
  }
  skipCancelled(): void {}
}

describe("superviseScenarioChild", () => {
  /** @scenario "A scenario child that exits with an error is logged without what it printed" */
  it("logs how much a failed child wrote, and answers with what it said", async () => {
    const pool = ScenarioExecutionPoolService.create({ concurrency: 1 });
    pool.connect(new HeldRunner());
    pool.submit(RUN);
    const logged: unknown[][] = [];
    const session = superviseScenarioChild({
      child: spawn(process.execPath, ["-e", FAILING_CHILD]),
      jobData: RUN,
      pool,
      log: (...entry) => logged.push(entry),
    });

    const result = await session.execute(JOB);

    expect(result.error).toContain(MARKER);
    expect(JSON.stringify(logged)).not.toContain(MARKER);
    expect(logged).toContainEqual([
      "error",
      "Child process exited with code 1",
      { exitCode: 1, stderrLength: CRASH.length },
    ]);
  });
});
