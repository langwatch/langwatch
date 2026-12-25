/**
 * Supervises a spawned scenario child, Node or Go alike: registers it with the pool, writes the
 * job, enforces the timeout and reads the last result line it wrote.
 */

import type { ChildProcess } from "node:child_process";
import { clearTimeout, setTimeout } from "node:timers";

import { redactSecretFragments } from "@langwatch/evaluation-contract";
import {
  CHILD_PROCESS,
  ScenarioAgentInstanceSchema,
  redTeamRunReportSchema,
  scenarioRunHooksSchema,
  type RedTeamRunReport,
  type ChildProcessJobData,
  type ScenarioExecutionResult,
  type ScenarioRunHooks,
} from "@langwatch/scenario-contract";
import { z } from "zod";

import type { ScenarioChildExecutionSession } from "../app/scenario.app.ts";
import { childLineLog } from "../rules/scenario-child-line-log.rules.ts";
import type { ExecutionJobData } from "../services/scenario-execution-pool.service.ts";
import type { ScenarioChildRunPool } from "./scenario-child.channel.ts";

export type ChildLog = (
  level: "info" | "warn" | "error",
  message: string,
  extra?: Record<string, unknown>,
) => void;

/** Set when the processor stops a child on purpose, so its exit is not read as a failure. */
type ChildRelease = { released: boolean };

type ScenarioChildProcessResult = {
  success: boolean;
  error?: string;
  reasoning?: string;
  agentInstance?: { hostname: string; label: string | null };
  isCutAtLimit?: boolean;
  hooks?: ScenarioRunHooks;
  redTeam?: RedTeamRunReport;
};

const scenarioChildProcessResultSchema = z.object({
  success: z.boolean(),
  error: z.string().optional(),
  reasoning: z.string().optional(),
  /** The connected agent instance that answered the run's turns, when one did. */
  agentInstance: ScenarioAgentInstanceSchema.optional(),
  /** LangWatch ended the voice call at the maximum call duration. */
  isCutAtLimit: z.boolean().optional(),
  /** The setup and teardown results, on a passing and a failing line alike (ADR-180). */
  hooks: scenarioRunHooksSchema.optional(),
  /** A red team run's held or broke report. */
  redTeam: redTeamRunReportSchema.optional(),
});

/** Registers a spawned child with the pool and reads its exit, whichever runner it is. */
export function superviseScenarioChild(input: {
  child: ChildProcess;
  jobData: ExecutionJobData;
  pool: ScenarioChildRunPool;
  log: ChildLog;
}): ScenarioChildExecutionSession {
  input.pool.registerChild(input.jobData.scenarioRunId, input.child);
  const release = { released: false };
  const completion = observeChild({ ...input, release });
  return NodeScenarioChildExecutionSession.create({
    child: input.child,
    completion,
    log: input.log,
    release,
  });
}

function observeChild(input: {
  child: ChildProcess;
  jobData: ExecutionJobData;
  pool: ScenarioChildRunPool;
  log: ChildLog;
  release: ChildRelease;
}): Promise<ScenarioExecutionResult> {
  return new Promise((resolve) => {
    const { child, log, pool } = input;
    let stderr = "";
    let stdout = "";
    let settled = false;

    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      log("error", "Child process timed out", { timeoutMs: CHILD_PROCESS.TIMEOUT_MS });
      child.kill();
      endStdin({ child, log });
      resolve({ success: false, error: "Scenario execution timed out" });
    }, CHILD_PROCESS.TIMEOUT_MS);

    const stdoutLines = childLineLog({
      level: "info",
      log,
      isResult: (line) => parseResultLine(line) !== null,
    });
    const stderrLines = childLineLog({ level: "warn", log });

    child.stdout?.on("data", (data: Buffer) => {
      const chunk = data.toString();
      stdout += chunk;
      stdoutLines.write(chunk);
    });
    child.stderr?.on("data", (data: Buffer) => {
      const chunk = data.toString();
      stderr += chunk;
      stderrLines.write(chunk);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timeout);
      stdoutLines.flush();
      stderrLines.flush();
      pool.deregisterChild(input.jobData.scenarioRunId);
      if (settled) return;
      settled = true;

      resolve(
        childExitResult({
          code,
          stdout,
          stderr,
          log,
          cancelled: pool.wasCancelled(input.jobData.scenarioRunId),
          signal,
          released: input.release.released && endedByTheRelease(signal),
        }),
      );
    });
    child.on("error", (error) => {
      clearTimeout(timeout);
      pool.deregisterChild(input.jobData.scenarioRunId);
      if (settled) return;
      settled = true;
      log("error", `Child process error: ${error.message}`);
      resolve({ success: false, error: `Child process error: ${error.message}` });
    });

    child.stdin?.on("error", (error) => {
      log("warn", "Child stdin error", { error: error.message });
    });
  });
}

class NodeScenarioChildExecutionSession implements ScenarioChildExecutionSession {
  static create(options: {
    child: ChildProcess;
    completion: Promise<ScenarioExecutionResult>;
    log: (
      level: "info" | "warn" | "error",
      message: string,
      extra?: Record<string, unknown>,
    ) => void;
    release: ChildRelease;
  }): NodeScenarioChildExecutionSession {
    return new NodeScenarioChildExecutionSession(options);
  }

  private started = false;

  private constructor(
    private readonly options: {
      child: ChildProcess;
      completion: Promise<ScenarioExecutionResult>;
      log: (
        level: "info" | "warn" | "error",
        message: string,
        extra?: Record<string, unknown>,
      ) => void;
      release: ChildRelease;
    },
  ) {}

  execute(data: ChildProcessJobData): Promise<ScenarioExecutionResult> {
    if (this.started) {
      throw new Error("Scenario child execution has already started");
    }
    this.started = true;
    try {
      this.options.child.stdin?.write(JSON.stringify(data));
      this.options.child.stdin?.end();
    } catch (error) {
      this.options.log("warn", "Child stdin write failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return this.options.completion;
  }

  async abort(): Promise<void> {
    this.options.release.released = this.options.child.kill("SIGTERM");
    endStdin({ child: this.options.child, log: this.options.log });
    await this.options.completion;
  }
}

// A child still reading its job blocks on stdin and ignores SIGTERM, so a
// stop closes it too. Ending an already-ended stream must not throw.
function endStdin({ child, log }: { child: ChildProcess; log: ChildLog }): void {
  try {
    child.stdin?.end();
  } catch (error) {
    log("warn", "Child stdin end failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** The last result line a child wrote, Node or Go alike, or null when it wrote none. */
export function parseChildProcessResult(stdout: string): ScenarioChildProcessResult | null {
  for (const line of stdout.split("\n").reverse()) {
    const result = parseResultLine(line);
    if (result) return result;
  }
  return null;
}

function parseResultLine(line: string): ScenarioChildProcessResult | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;

  try {
    const parsed: unknown = JSON.parse(trimmed);
    return scenarioChildProcessResultSchema.safeParse(parsed).data ?? null;
  } catch {
    return null;
  }
}

// The Node child dies of SIGTERM; the Go runner traps it and exits with a
// code, so its signal is null. Any other signal (SIGKILL, SIGSEGV) is no release.
function endedByTheRelease(signal: NodeJS.Signals | null): boolean {
  return signal === null || signal === "SIGTERM";
}

function childExitResult({
  code,
  stdout,
  stderr,
  log,
  cancelled,
  released,
  signal,
}: {
  code: number | null;
  stdout: string;
  stderr: string;
  log: ChildLog;
  cancelled: boolean;
  released: boolean;
  signal: NodeJS.Signals | null;
}): ScenarioExecutionResult {
  if (cancelled) {
    log("info", "Job cancelled via cancel broadcast");
    return { success: false, error: "Job was cancelled", cancelled: true };
  }
  // A released Go child that got no job exits 0, which is a release, not a completed run.
  if (released) {
    log("info", "Child process stopped after its run was released", {
      exitCode: code,
      signal,
      stderr: redactSecretFragments(stderr),
    });
  } else if (code !== 0) {
    log("error", `Child process exited with code ${code}`, {
      exitCode: code,
      signal,
      stderr: redactSecretFragments(stderr),
    });
  } else {
    log("info", "Scenario completed successfully", { exitCode: code });
  }

  if (code !== 0) {
    const childResult = parseChildProcessResult(stdout);
    const error = childResult?.error?.trim()
      ? childResult.error
      : `Child process exited with code ${code}: ${stderr}`;
    // A failed run still ran its teardown, and its record matters most then.
    return { success: false, error, ...(childResult?.hooks ? { hooks: childResult.hooks } : {}) };
  }

  // The last JSON line the child wrote is the only place the connected
  // agent instance that answered the run is named; without reading it
  // here a finished run records no instance at all.
  const childResult = parseChildProcessResult(stdout);
  return {
    success: true,
    ...(childResult?.reasoning ? { reasoning: childResult.reasoning } : {}),
    ...(childResult?.agentInstance ? { agentInstance: childResult.agentInstance } : {}),
    ...(childResult?.isCutAtLimit ? { isCutAtLimit: true } : {}),
    ...(childResult?.hooks ? { hooks: childResult.hooks } : {}),
    ...(childResult?.redTeam ? { redTeam: childResult.redTeam } : {}),
  };
}
