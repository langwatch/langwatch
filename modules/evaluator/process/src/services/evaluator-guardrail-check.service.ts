import { isDeepStrictEqual } from "node:util";

import { type Evaluator, EvaluatorGuardrailsStoppedError } from "@langwatch/evaluator-contract";

import type { EvaluatorChannels } from "../channels/evaluator.channels.ts";

/** An evaluator as a write leaves it: its config is the one sent, before the store reads it back. */
type WrittenEvaluator = Omit<Evaluator, "config"> & {
  config: Evaluator["config"] | Record<string, unknown>;
};

/** What a guardrail runs of an evaluator: its type, its config, its workflow and the pin on it. */
function runOf({ type, config, workflowId, workflowVersionId }: WrittenEvaluator): unknown[] {
  return [type, config, workflowId ?? null, workflowVersionId ?? null];
}

/**
 * Asks the gateway about each save, restore, push and sync that changes what an evaluator runs: a
 * guardrail that follows its latest version keeps checking calls, or the write is refused. A save
 * of the same type, config and workflow, such as a new name, asks nothing.
 * @see modules/evaluator/specs/evaluator-guardrail-check.feature
 */
export class EvaluatorGuardrailCheckService {
  static create(deps: EvaluatorChannels): EvaluatorGuardrailCheckService {
    return new EvaluatorGuardrailCheckService(deps);
  }

  private constructor(private readonly deps: EvaluatorChannels) {}

  /** @throws EvaluatorGuardrailsStoppedError naming the guardrails the save would stop. */
  async assertKeepsRunning({
    before,
    after,
  }: {
    before: Evaluator;
    after: WrittenEvaluator;
  }): Promise<void> {
    const ran = runOf(before);
    const runs = runOf(after);
    if (isDeepStrictEqual(ran, runs)) return;
    const evaluator = { ...after, config: after.config as Evaluator["config"] };
    const stopped = await this.deps.guardrails.findGuardrailsStoppedBy({ evaluator });
    if (stopped.length === 0) return;
    throw new EvaluatorGuardrailsStoppedError({
      evaluatorId: after.id,
      guardrails: stopped.map(({ name }) => name),
    });
  }
}
