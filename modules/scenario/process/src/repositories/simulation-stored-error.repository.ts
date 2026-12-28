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

/** The latest version of one simulation run, with the texts an error is stored in. */
export interface SimulationStoredErrorRow {
  /** The scenario run id. */
  key: string;
  /** The traces the row is of: an erasure of any of them deletes it. */
  traceIds: string[];
  /** The version the texts were read at, so a rewrite never copies a newer row. */
  version: string;
  error: string | null;
  /** The verdict's reasoning, which a failed run fills with the provider's refusal. */
  reasoning: string | null;
  /** The run's status: its reasoning is a judge's explanation unless the run errored. */
  status: string;
  /** Each evaluation's status and details, in the stored order. */
  evaluationStatuses: string[];
  evaluationDetails: string[];
}

/** The stored simulation runs whose error texts may hold a key-shaped string. */
export abstract class SimulationStoredErrorRepository
  implements
    StoredErrorRows<SimulationStoredErrorRow>,
    StoredErrorLeftoverRows<SimulationStoredErrorRow>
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
  }): Promise<StoredErrorPage<SimulationStoredErrorRow>>;

  abstract rewriteErrorTexts(params: {
    tenantId: string;
    week: number;
    row: SimulationStoredErrorRow;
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
  }): Promise<SimulationStoredErrorRow[]>;

  abstract deleteExpiredRows(params: {
    tenantId: string;
    week: number;
    versions: readonly { key: string; version: string }[];
    nowSeconds: number;
  }): Promise<void>;
}
