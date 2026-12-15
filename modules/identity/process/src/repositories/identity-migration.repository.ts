/** How many `Account` and `AccountCredential` rows hold, or had, a provider token. */
export interface OAuthTokenRowCounts {
  accountRows: number;
  credentialRows: number;
}

/**
 * Identity's migration steps over its own sign-in and migration state (D01, Alex 2026-10-06).
 * Each method is one step's frozen SQL (dev/docs/plans/migrations-rethink-2026-10-06.md 6.5): it
 * names every column and is never edited once released.
 */
export abstract class IdentityMigrationRepository {
  /**
   * Flips every identifier-backfill `finalized` row whose account nobody has proven to
   * `migrated`, and answers how many it flipped (or would, on a dry run). A state flip, so a
   * second run finds nothing; `rolled_back` and every other status are never touched.
   */
  abstract reopenUnprovenAccounts(args: { dryRun: boolean }): Promise<number>;

  /**
   * Copies the identifier-backfill state rows into identity's own sign-in switch where the switch
   * has no row or an older one: finalized is on, rolled back is pinned off, any newer row is
   * copied as it reads. Answers how many it copied (or would, on a dry run).
   */
  abstract carryOverSignInSwitch(args: { dryRun: boolean }): Promise<number>;

  /** Counts the `Account` and `AccountCredential` rows still holding a provider token. */
  abstract countRowsHoldingOAuthTokens(): Promise<OAuthTokenRowCounts>;

  /**
   * Nulls the access, refresh and ID tokens on up to `limit` rows of each table that still hold
   * one, leaving every other column (`updatedAt` included) as it was, and answers how many it
   * cleared. A page that clears nothing means both tables are done.
   */
  abstract clearOAuthTokensPage(args: { limit: number }): Promise<OAuthTokenRowCounts>;
}
