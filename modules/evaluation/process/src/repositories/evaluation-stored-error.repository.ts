import type {
  StoredErrorPage,
  StoredErrorRewrite,
  StoredErrorRows,
  StoredErrorRow,
} from "@langwatch/evaluation-contract";
import type {
  StoredErrorLeftoverRows,
  StoredErrorVersion,
} from "@langwatch/evaluation-contract/stored-error-leftovers";

/** The latest version of one evaluation run, with the texts an evaluator error is stored in. */
export interface EvaluationStoredErrorRow {
  /** The evaluation id. */
  key: string;
  /** The traces the row is of: an erasure of any of them deletes it. */
  traceIds: string[];
  /** The version the texts were read at, so a rewrite never copies a newer row. */
  version: string;
  status: string;
  error: string | null;
  errorDetails: string | null;
  lastAttemptError: string | null;
  details: string | null;
}

/** The stored evaluation runs whose error texts may hold a key-shaped string. */
export abstract class EvaluationStoredErrorRepository
  implements
    StoredErrorRows<EvaluationStoredErrorRow>,
    StoredErrorLeftoverRows<EvaluationStoredErrorRow>
{
  abstract findTenantsWithSecretShapedErrors(params: {
    afterTenantId: string;
    limit: number;
  }): Promise<string[]>;

  abstract findWeeks(params: { tenantId: string; afterWeek: number }): Promise<number[]>;

  abstract findRowsWithSecretShapedErrors(params: {
    tenantId: string;
    week: number;
    afterKey: string;
    limit: number;
  }): Promise<StoredErrorPage<EvaluationStoredErrorRow>>;

  abstract rewriteErrorTexts(params: {
    tenantId: string;
    week: number;
    row: EvaluationStoredErrorRow;
    signal: AbortSignal;
  }): Promise<StoredErrorRewrite>;

  abstract eraseRows(params: { tenantId: string; rows: StoredErrorRow[] }): Promise<void>;

  abstract findVersions(params: {
    tenantId: string;
    keys: readonly string[];
  }): Promise<StoredErrorVersion[]>;

  abstract findNewestRows(params: {
    tenantId: string;
    week: number;
    keys: readonly string[];
  }): Promise<EvaluationStoredErrorRow[]>;

  abstract deleteExpiredRows(params: {
    tenantId: string;
    week: number;
    versions: readonly { key: string; version: string }[];
    nowSeconds: number;
  }): Promise<void>;
}
