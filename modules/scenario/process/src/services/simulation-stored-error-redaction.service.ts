import {
  redactStoredErrorTexts,
  type StoredErrorRedactionReport,
} from "@langwatch/evaluation-contract";

import type { SimulationStoredErrorRepository } from "../repositories/simulation-stored-error.repository.ts";
import { redactedSimulationRun } from "../rules/simulation-stored-error.rules.ts";

/** Rewrites stored simulation runs whose error texts still hold a key-shaped string. */
export class SimulationStoredErrorRedactionService {
  static create({
    storedErrors,
  }: {
    storedErrors: SimulationStoredErrorRepository;
  }): SimulationStoredErrorRedactionService {
    return new SimulationStoredErrorRedactionService(storedErrors);
  }

  private constructor(private readonly storedErrors: SimulationStoredErrorRepository) {}

  redact(params: {
    dryRun: boolean;
    signal: AbortSignal;
    resumeFrom: unknown;
    save: (report: StoredErrorRedactionReport) => Promise<void>;
  }): Promise<StoredErrorRedactionReport> {
    return redactStoredErrorTexts({
      rows: this.storedErrors,
      redact: redactedSimulationRun,
      ...params,
    });
  }
}
