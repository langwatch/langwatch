import type { ChildProcess } from "node:child_process";

import type {
  JudgeTracePinOutcome,
  JudgeTraceReadOutcome,
} from "@langwatch/scenario-contract/judge-trace-child-messages";

import type {
  ScenarioChildEnvironment,
  ScenarioChildExecutionSession,
} from "../app/scenario.app.ts";
import type { VoicePublicUrl } from "../features/voice/services/voice-public-url.service.ts";
import type { ExecutionJobData } from "../services/scenario-execution-pool.service.ts";

/** The pool a spawned child registers with, so a cancel or a drain can stop it. */
export interface ScenarioChildRunPool {
  registerChild(scenarioRunId: string, child: ChildProcess): void;
  deregisterChild(scenarioRunId: string): void;
  wasCancelled(scenarioRunId: string): boolean;
}

/** Where a voice child registers the media nonce the worker's door will be dialled with. */
export interface ScenarioChildNonceRegistry {
  register(input: { nonce: string; child: ChildProcess }): Promise<void>;
}

/** One run child's judge reads of its own run's trace (ADR-229). */
export interface ScenarioChildJudgeTraceRun {
  /** Pins the run's trace id; only the first pin of a fresh id holds. */
  pin(traceId: string): Promise<JudgeTracePinOutcome>;
  /** The pinned trace's spans, or a refusal for any other id. */
  read(traceId: string): Promise<JudgeTraceReadOutcome>;
}

/** Opens a run's judge trace session in the run's own project. */
export type ScenarioChildJudgeTraces = (run: { projectId: string }) => ScenarioChildJudgeTraceRun;

/**
 * Starts one scenario run in a child process the module does not own, writes the job to its
 * stdin and reads the result line it writes last. Node and Go children speak the same protocol.
 */
export interface ScenarioChildChannel {
  start(input: {
    jobData: ExecutionJobData;
    environment: ScenarioChildEnvironment;
    pool: ScenarioChildRunPool;
    nonces: ScenarioChildNonceRegistry;
    /** Answers an http or connected run's judge for the run's own trace. */
    judgeTraces: ScenarioChildJudgeTraces;
    /** Acquires the worker's public media origin, asked only when a voice child starts. */
    voicePublicUrl?: () => Promise<VoicePublicUrl>;
  }): Promise<ScenarioChildExecutionSession>;
}

/** The Go runner, and where its binary is: absent when the deployment names none. */
export interface ScenarioGoChildChannel extends ScenarioChildChannel {
  readonly binaryPath: string | undefined;
}
