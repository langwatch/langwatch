import type { DataPrivacyRepositories } from "../data-privacy.repositories.ts";
import { MemoryDataPrivacyDirectoryRepository } from "./memory.data-privacy-directory.repository.ts";
import { MemoryDataPrivacyProjectScopeRepository } from "./memory.data-privacy-project-scope.repository.ts";
import { MemoryDataPrivacyPolicyRepository } from "./memory.data-privacy.repository.ts";
import { MemoryPiiPieceAnswerRepository } from "./memory.pii-piece-answer.repository.ts";
import { MemoryPiiRedactionOutcomeRepository } from "./memory.pii-redaction-outcome.repository.ts";
import { MemoryPiiRedactionSpendTotalRepository } from "./memory.pii-redaction-spend-total.repository.ts";
import { MemoryPiiRedactionUsageBillingRepository } from "./memory.pii-redaction-usage-billing.repository.ts";

export class MemoryDataPrivacyRepositories {
  static readonly requires = [] as const;

  static create(): DataPrivacyRepositories {
    return {
      policies: MemoryDataPrivacyPolicyRepository.create(),
      projectScopes: MemoryDataPrivacyProjectScopeRepository.create(),
      directory: MemoryDataPrivacyDirectoryRepository.create(),
      outcomes: MemoryPiiRedactionOutcomeRepository.create(),
      pieceAnswers: MemoryPiiPieceAnswerRepository.create(),
      spendTotals: MemoryPiiRedactionSpendTotalRepository.create(),
      usageBilling: MemoryPiiRedactionUsageBillingRepository.create(),
    };
  }
}
