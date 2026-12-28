/**
 * The read behind the Models Usage page: confirmed ledger rows of LangWatch's own models, grouped
 * by UTC day, ledger model name, request type and project. One statement, so the total, the chart
 * and both tables fold from one snapshot.
 */

/** The figures of one group of ledger rows; `costNanoUsd` is what the customer is charged. */
export type LangWatchModelsSpendGroup = Readonly<{
  /** The UTC day, `YYYY-MM-DD`. */
  day: string;
  /** The model name as the ledger wrote it. */
  model: string;
  requestType: string;
  /** The ledger's tenant, which is the project. */
  projectId: string;
  calls: number;
  inputTokens: number;
  characters: number;
  costNanoUsd: bigint;
}>;

export abstract class GatewayLangWatchModelsSpendRepository {
  /** Rows that occurred in `[fromMs, toMs)` in these projects, never beyond them. */
  abstract findGroups(input: {
    tenantIds: readonly string[];
    fromMs: number;
    toMs: number;
  }): Promise<LangWatchModelsSpendGroup[]>;
}
