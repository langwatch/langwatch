import {
  redactStoredErrorTexts,
  type StoredErrorRedactionReport,
} from "@langwatch/evaluation-contract";

import type { ExperimentStoredErrorRepository } from "../repositories/experiment-stored-error.repository.ts";
import { redactedExperimentResult } from "../rules/experiment-stored-error.rules.ts";

/** Rewrites stored experiment results whose error texts still hold a key-shaped string. */
export class ExperimentStoredErrorRedactionService {
  static create({
    storedErrors,
  }: {
    storedErrors: ExperimentStoredErrorRepository;
  }): ExperimentStoredErrorRedactionService {
    return new ExperimentStoredErrorRedactionService(storedErrors);
  }

  private constructor(private readonly storedErrors: ExperimentStoredErrorRepository) {}

  redact(params: {
    dryRun: boolean;
    signal: AbortSignal;
    resumeFrom: unknown;
    save: (report: StoredErrorRedactionReport) => Promise<void>;
  }): Promise<StoredErrorRedactionReport> {
    return redactStoredErrorTexts({
      rows: this.storedErrors,
      redact: redactedExperimentResult,
      ...params,
    });
  }
}
