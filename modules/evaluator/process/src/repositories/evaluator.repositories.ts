import type { EvaluatorRepository } from "./evaluator.repository.ts";
import type { UpgradeHistoryRepository } from "./upgrade-history.repository.ts";

/** The rows this feature owns (one table, one repository), and the upgrade ledger it reads. */
export interface EvaluatorRepositories {
  readonly evaluators: EvaluatorRepository;
  readonly upgradeHistory: UpgradeHistoryRepository;
}
