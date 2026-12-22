/**
 * The releases this installation's upgrade ledger recorded, read through the upgrade framework's
 * reader: the evaluator move asks which release the install would roll back to.
 */
export interface UpgradeHistoryRepository {
  /** Releases of the succeeded upgrade runs, newest run first; empty when the ledger has none. */
  findSucceededReleases(): Promise<readonly string[]>;
}
