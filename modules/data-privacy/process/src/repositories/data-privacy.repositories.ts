import type { DataPrivacyDirectoryReader } from "../app/data-privacy.app.ts";
import type { DataPrivacyProjectScopeRepository } from "./data-privacy-project-scope.repository.ts";
import type { DataPrivacyPolicyRepository } from "./data-privacy.repository.ts";
import type { PiiDailySpendRepository } from "./pii-daily-spend.repository.ts";
import type { PiiModelFinancingRepository } from "./pii-model-financing.repository.ts";
import type { PiiPieceAnswerRepository } from "./pii-piece-answer.repository.ts";
import type { PiiReadAroundCountRepository } from "./pii-read-around-count.repository.ts";
import type { PiiRedactionOutcomeRepository } from "./pii-redaction-outcome.repository.ts";
import type { PiiRedactionSpendTotalRepository } from "./pii-redaction-spend-total.repository.ts";
import type { PiiRedactionUsageBillingRepository } from "./pii-redaction-usage-billing.repository.ts";

export interface DataPrivacyRepositories {
  readonly policies: DataPrivacyPolicyRepository;
  /** Where each project sits, read through project's and organization's shares (R40). */
  readonly projectScopes: DataPrivacyProjectScopeRepository;
  /** Which organization owns a scope target, and what each scope is called. */
  readonly directory: DataPrivacyDirectoryReader;
  /** How routed Strict batches ended, per UTC day, organization and outcome. */
  readonly outcomes: PiiRedactionOutcomeRepository;
  /** Which organizations' financed PII model ended or passed its cap. */
  readonly financing: PiiModelFinancingRepository;
  /** The PII model's answers for pieces it already checked, shared by every process. */
  readonly pieceAnswers: PiiPieceAnswerRepository;
  /** Each organization's lifetime priced PII spend, folded on the spend pipeline (ADR 002). */
  readonly spendTotals: PiiRedactionSpendTotalRepository;
  /** data-privacy's copy of billing's usage-billed fact per organization (ADR 002). */
  readonly usageBilling: PiiRedactionUsageBillingRepository;
  /** What each organization's model calls around patterns cost today, shared by every process. */
  readonly dailySpend: PiiDailySpendRepository;
  /** What reading around a project's patterns would read, per UTC day. */
  readonly readAroundCounts: PiiReadAroundCountRepository;
}
