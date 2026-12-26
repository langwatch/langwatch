/**
 * Converts run output to Eventing payloads with model attribution pinned at start,
 * not live. Falsy outputs persist as values; only null/undefined become null.
 */

import {
  evaluatorResultErrorTextOf,
  redactedText,
  redactSecretFragments,
} from "@langwatch/evaluation-contract";
import type {
  EvaluationsV3State,
  EvaluationV3EvaluatorResult,
  EvaluationV3Event,
  RecordEvaluatorResultCommandData,
  ExperimentRunTarget,
  RecordTargetResultCommandData,
} from "@langwatch/experiment-contract";
import type { VersionedPrompt } from "@langwatch/prompt-contract";

import {
  agentLoadKey,
  promptLoadKey,
  workflowLoadKey,
} from "../rules/experiment-execution-data.rules.ts";
import type {
  LoadedAgent,
  LoadedEvaluators,
  LoadedWorkflow,
} from "./experiment-execution-data.service.ts";

export class ExperimentResultDispatchService {
  static create(): ExperimentResultDispatchService {
    return new ExperimentResultDispatchService();
  }

  private constructor() {}

  /**
   * The per-target metadata a run's start stores, with the prompt version and the agent version a
   * label resolved to at start. Model attribution: edited `localPromptConfig.llm.model` wins over
   * the loaded prompt's. Exported for unit testing: a regression here blanks the model column.
   */
  buildTargetMetadata({
    targets,
    loadedPrompts,
    loadedAgents,
    loadedEvaluators,
    loadedWorkflows,
  }: {
    targets: EvaluationsV3State["targets"];
    loadedPrompts: Map<string, VersionedPrompt>;
    loadedAgents: Map<string, LoadedAgent>;
    loadedEvaluators?: LoadedEvaluators;
    loadedWorkflows?: Map<string, LoadedWorkflow>;
  }): ExperimentRunTarget[] {
    return targets.map((t) => {
      const model = this.targetModel({ target: t, loadedPrompts, loadedEvaluators });
      const name = this.targetName({
        target: t,
        loadedPrompts,
        loadedAgents,
        loadedEvaluators,
        loadedWorkflows,
      });
      const loadedPrompt =
        t.type === "prompt" && t.promptId ? loadedPrompts.get(promptLoadKey(t)) : undefined;
      const loadedAgent =
        t.type === "agent" && t.dbAgentId ? loadedAgents.get(agentLoadKey(t)) : undefined;

      return {
        id: t.id,
        name: name ?? t.id,
        type: t.type,
        promptId: t.promptId ?? null,
        promptVersion: t.promptVersionNumber ?? loadedPrompt?.version ?? null,
        agentId: t.dbAgentId ?? null,
        ...(t.type === "agent" && t.agentLabel
          ? { agentLabel: t.agentLabel, agentVersion: loadedAgent?.version ?? null }
          : {}),
        evaluatorId: t.targetEvaluatorId ?? null,
        model,
      };
    });
  }

  private targetModel({
    target: t,
    loadedPrompts,
    loadedEvaluators,
  }: {
    target: EvaluationsV3State["targets"][number];
    loadedPrompts: Map<string, VersionedPrompt>;
    loadedEvaluators?: LoadedEvaluators;
  }): string | null {
    if (t.localPromptConfig?.llm?.model) {
      return t.localPromptConfig.llm.model;
    }

    if (t.type === "prompt" && t.promptId) {
      const loadedPrompt = loadedPrompts.get(promptLoadKey(t));
      if (loadedPrompt?.model) {
        return loadedPrompt.model;
      }
    }

    // Evaluator targets — the judge, recorded on the run for the same
    // reason a prompt target's model is: the config can be edited later,
    // and reading it live would retroactively misattribute every
    // historical run.
    if (t.type === "evaluator" && t.targetEvaluatorId) {
      // Unsaved edits first, as the prompt branch above and workflowBuilder
      // do — reading only the saved config ran on one model and recorded
      // another, breaking the leaderboard's self-preference check.
      const settings =
        (t.localEvaluatorConfig as { settings?: { model?: unknown } } | undefined)?.settings ??
        (
          loadedEvaluators?.get(t.targetEvaluatorId)?.config as
            | { settings?: { model?: unknown } }
            | undefined
        )?.settings;
      if (typeof settings?.model === "string" && settings.model) {
        return settings.model;
      }
    }

    return null;
  }

  private targetName({
    target: t,
    loadedPrompts,
    loadedAgents,
    loadedEvaluators,
    loadedWorkflows,
  }: {
    target: EvaluationsV3State["targets"][number];
    loadedPrompts: Map<string, VersionedPrompt>;
    loadedAgents: Map<string, LoadedAgent>;
    loadedEvaluators?: LoadedEvaluators;
    loadedWorkflows?: Map<string, LoadedWorkflow>;
  }): string | null {
    if (t.type === "prompt" && t.promptId) {
      return loadedPrompts.get(promptLoadKey(t))?.name ?? null;
    }

    if (t.type === "agent" && t.dbAgentId) {
      return loadedAgents.get(agentLoadKey(t))?.name ?? null;
    }

    if (t.type === "evaluator" && t.targetEvaluatorId) {
      return loadedEvaluators?.get(t.targetEvaluatorId)?.name ?? null;
    }

    if (t.type === "workflow" && t.workflowId) {
      return loadedWorkflows?.get(workflowLoadKey(t))?.name ?? null;
    }

    return null;
  }

  /**
   * Build the recordTargetResult dispatch payload for a `target_result` or
   * cell-level `error` event. Exported for unit testing: falsy outputs
   * must persist as a value, and the raw thrown message is never stored.
   */
  findTargetResultDispatch({
    tenantId,
    runId,
    experimentId,
    event,
    datasetEntry,
    occurredAt,
  }: {
    tenantId: string;
    runId: string;
    experimentId: string;
    event: EvaluationV3Event;
    datasetEntry: Record<string, unknown>;
    occurredAt: number;
  }): RecordTargetResultCommandData | null {
    if (event.type === "target_result") {
      return {
        tenantId,
        runId,
        experimentId,
        index: event.rowIndex,
        targetId: event.targetId,
        entry: datasetEntry,
        predicted:
          event.output === null || event.output === undefined ? null : { output: event.output },
        cost: event.cost ?? null,
        duration: event.duration ?? null,
        error: redactedText(event.error ?? null),
        domainError: event.domainError ?? null,
        traceId: event.traceId ?? null,
        occurredAt,
      };
    }

    if (event.type === "error" && event.rowIndex !== undefined && event.targetId) {
      return {
        tenantId,
        runId,
        experimentId,
        index: event.rowIndex,
        targetId: event.targetId,
        entry: datasetEntry,
        predicted: null,
        cost: null,
        duration: null,
        // The wire message: a handled failure's code, or the unnamed-failure
        // marker. Both are safe to read back; the thrown error's own words are
        // not, and are logged instead.
        error: event.message,
        domainError: event.domainError ?? null,
        traceId: event.traceId ?? null,
        occurredAt,
      };
    }

    return null;
  }

  /**
   * Build the recordEvaluatorResult dispatch payload. Exported for unit
   * testing: an evaluation that declines to score can still have spent
   * money, so cost is recorded even with no score.
   */
  buildEvaluatorResultDispatch({
    tenantId,
    runId,
    experimentId,
    event,
    result,
    evaluatorName,
    occurredAt,
  }: {
    tenantId: string;
    runId: string;
    experimentId: string;
    event: {
      rowIndex: number;
      targetId: string;
      evaluatorId: string;
      duration?: number | null;
      inputs?: Record<string, unknown> | null;
    };
    result: EvaluationV3EvaluatorResult;
    evaluatorName: string | null;
    occurredAt: number;
  }): RecordEvaluatorResultCommandData {
    const failed = result.status === "error" ? result : null;
    // Only an evaluation that actually scored has a verdict to report.
    const scored = result.status === "processed" ? result : null;
    // An error measured nothing and spent nothing; the other two statuses may
    // have spent without scoring.
    const billed = result.status === "error" ? null : result;

    return {
      tenantId,
      runId,
      experimentId,
      index: event.rowIndex,
      targetId: event.targetId,
      evaluatorId: event.evaluatorId,
      evaluatorName,
      status: result.status,
      score: scored?.score ?? null,
      label: scored?.label ?? null,
      passed: scored?.passed ?? null,
      details: failed ? evaluatorResultErrorTextOf(failed) : (result.details ?? null),
      cost: billed?.cost?.amount ?? null,
      inputs: event.inputs ?? null,
      duration: event.duration ?? null,
      ...(failed
        ? {
            errorType: failed.error_type,
            ...(failed.reason ? { reason: failed.reason } : {}),
            traceback: failed.traceback.map(redactSecretFragments),
          }
        : {}),
      ...(result.domainError ? { domainError: result.domainError } : {}),
      ...(scored?.raw_response !== undefined ? { rawResponse: scored.raw_response } : {}),
      ...(billed?.cost ? { costCurrency: billed.cost.currency } : {}),
      occurredAt,
    };
  }
}
