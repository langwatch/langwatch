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

/** The latest version of one experiment result row, with the texts an error is stored in. */
export interface ExperimentStoredErrorRow {
  /** The run id and the row's projection id, joined by a newline. */
  key: string;
  runId: string;
  projectionId: string;
  /** The traces the row is of: an erasure of any of them deletes it. */
  traceIds: string[];
  /** The version the texts were read at, so a rewrite never copies a newer row. */
  version: string;
  evaluationStatus: string;
  targetError: string | null;
  evaluationDetails: string | null;
}

/** The stored experiment results whose error texts may hold a key-shaped string. */
export abstract class ExperimentStoredErrorRepository
  implements
    StoredErrorRows<ExperimentStoredErrorRow>,
    StoredErrorLeftoverRows<ExperimentStoredErrorRow>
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
  }): Promise<StoredErrorPage<ExperimentStoredErrorRow>>;

  abstract rewriteErrorTexts(params: {
    tenantId: string;
    week: number;
    row: ExperimentStoredErrorRow;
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
  }): Promise<ExperimentStoredErrorRow[]>;

  abstract deleteExpiredRows(params: {
    tenantId: string;
    week: number;
    versions: readonly { key: string; version: string }[];
    nowSeconds: number;
  }): Promise<void>;
}
