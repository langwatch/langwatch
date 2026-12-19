import {
  redactStoredErrorTexts,
  type StoredErrorRedactionReport,
} from "@langwatch/evaluation-contract";

import type { EvaluationStoredErrorRepository } from "../repositories/evaluation-stored-error.repository.ts";
import { redactedEvaluationRun } from "../rules/evaluation-stored-error.rules.ts";

/** Rewrites stored evaluation runs whose error texts still hold a key-shaped string. */
export class EvaluationStoredErrorRedactionService {
  static create({
    storedErrors,
  }: {
    storedErrors: EvaluationStoredErrorRepository;
  }): EvaluationStoredErrorRedactionService {
    return new EvaluationStoredErrorRedactionService(storedErrors);
  }

  private constructor(private readonly storedErrors: EvaluationStoredErrorRepository) {}

  redact(params: {
    dryRun: boolean;
    signal: AbortSignal;
    resumeFrom: unknown;
    save: (report: StoredErrorRedactionReport) => Promise<void>;
  }): Promise<StoredErrorRedactionReport> {
    return redactStoredErrorTexts({
      rows: this.storedErrors,
      redact: redactedEvaluationRun,
      ...params,
    });
  }
}
