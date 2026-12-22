/**
 * The releases this installation's upgrade ledger recorded, read through the upgrade framework's
 * reader: the evaluator move asks which release the install would roll back to.
 */
export interface UpgradeHistoryRepository {
  /**
   * Releases of every succeeded upgrade run, newest run first; empty when the ledger has none.
   * Throws rather than answer from part of the ledger.
   */
  findSucceededReleases(): Promise<readonly string[]>;
}
