import type { IdentityMigrationRepository } from "../repositories/identity-migration.repository.ts";

/** Rows per table one page clears: small enough that a page never holds sign-in rows for long. */
const PAGE_SIZE = 500;

export type OAuthTokenClearReport =
  | { wouldClearAccountRows: number; wouldClearCredentialRows: number }
  | { clearedAccountRows: number; clearedCredentialRows: number };

/** What a run has cleared so far, carried in its checkpoint. */
export interface OAuthTokenClearProgress {
  clearedAccountRows: number;
  clearedCredentialRows: number;
}

/**
 * Clears the provider tokens older releases stored on sign-in rows
 * (modules/identity/specs/oauth-tokens-not-stored.feature). Level-triggered: each page takes the
 * rows that still hold a token, so a rerun or a resumed run finds only what is left.
 */
export class IdentityOAuthTokenClearService {
  static create({
    migration,
  }: {
    migration: IdentityMigrationRepository;
  }): IdentityOAuthTokenClearService {
    return new IdentityOAuthTokenClearService(migration);
  }

  private constructor(private readonly migration: IdentityMigrationRepository) {}

  async clearStoredTokens({
    dryRun,
    signal,
    resumeFrom,
    onPage,
  }: {
    dryRun: boolean;
    signal: AbortSignal;
    resumeFrom: OAuthTokenClearProgress;
    onPage: (progress: OAuthTokenClearProgress) => Promise<void>;
  }): Promise<OAuthTokenClearReport> {
    if (dryRun) {
      const holding = await this.migration.countRowsHoldingOAuthTokens();
      return {
        wouldClearAccountRows: holding.accountRows,
        wouldClearCredentialRows: holding.credentialRows,
      };
    }
    const progress: OAuthTokenClearProgress = { ...resumeFrom };
    while (!signal.aborted) {
      const page = await this.migration.clearOAuthTokensPage({ limit: PAGE_SIZE });
      if (page.accountRows === 0 && page.credentialRows === 0) break;
      progress.clearedAccountRows += page.accountRows;
      progress.clearedCredentialRows += page.credentialRows;
      await onPage({ ...progress });
    }
    return { ...progress };
  }

  /** A checkpoint report read back as progress; no report, or a foreign one, starts at zero. */
  static resumedProgress(report: Record<string, unknown> | null): OAuthTokenClearProgress {
    const clearedAccountRows = report?.clearedAccountRows;
    const clearedCredentialRows = report?.clearedCredentialRows;
    if (typeof clearedAccountRows !== "number" || typeof clearedCredentialRows !== "number") {
      return { clearedAccountRows: 0, clearedCredentialRows: 0 };
    }
    return { clearedAccountRows, clearedCredentialRows };
  }
}
