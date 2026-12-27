import {
  type Evaluator,
  evaluatorConfigSchema,
  EvaluatorGuardrailsStoppedError,
} from "@langwatch/evaluator-contract";

import type { EvaluatorChannels } from "../channels/evaluator.channels.ts";

type Check = Pick<Evaluator, "type" | "config">;

function checkTypeOf({ config }: Check): unknown {
  const read = evaluatorConfigSchema.safeParse(config);
  return read.success ? read.data.evaluatorType : undefined;
}

/** Whether a save can change what the evaluator reads: it is code after it, or another check. */
function changesWhatItReads({ before, after }: { before: Check; after: Check }): boolean {
  if (after.type === "code" || after.type !== before.type) return true;
  return checkTypeOf(before) !== checkTypeOf(after);
}

/**
 * The one check every save of an evaluator passes: a gateway guardrail that follows its latest
 * version keeps checking calls, or the save is refused.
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
    after: Evaluator;
  }): Promise<void> {
    if (!changesWhatItReads({ before, after })) return;
    const stopped = await this.deps.guardrails.findGuardrailsStoppedBy({ evaluator: after });
    if (stopped.length === 0) return;
    throw new EvaluatorGuardrailsStoppedError({
      evaluatorId: after.id,
      guardrails: stopped.map(({ name }) => name),
    });
  }
}
