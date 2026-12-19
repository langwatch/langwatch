import type { StoredErrorRewrite, StoredErrorRows } from "@langwatch/evaluation-contract";

/** The latest version of one evaluation run, with the texts an evaluator error is stored in. */
export interface EvaluationStoredErrorRow {
  /** The evaluation id. */
  key: string;
  /** The version the texts were read at, so a rewrite never overwrites a newer row. */
  version: string;
  status: string;
  error: string | null;
  errorDetails: string | null;
  lastAttemptError: string | null;
  details: string | null;
}

/** The stored evaluation runs whose error texts may hold a key-shaped string. */
export abstract class EvaluationStoredErrorRepository implements StoredErrorRows<EvaluationStoredErrorRow> {
  abstract findTenantsWithSecretShapedErrors(params: {
    afterTenantId: string;
    limit: number;
  }): Promise<string[]>;

  abstract findRowsWithSecretShapedErrors(params: {
    tenantId: string;
    afterKey: string;
    limit: number;
  }): Promise<EvaluationStoredErrorRow[]>;

  abstract rewriteErrorTexts(params: {
    tenantId: string;
    row: EvaluationStoredErrorRow;
    signal: AbortSignal;
  }): Promise<StoredErrorRewrite>;
}
