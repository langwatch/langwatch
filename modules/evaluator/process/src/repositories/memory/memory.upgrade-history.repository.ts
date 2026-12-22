import type { UpgradeHistoryRepository } from "../upgrade-history.repository.ts";

/** A ledger a test hands its succeeded releases, newest first; none by default. */
export class MemoryUpgradeHistoryRepository implements UpgradeHistoryRepository {
  private constructor(private releases: readonly string[] | Error) {}

  static create({
    releases = [],
  }: { releases?: readonly string[] | Error } = {}): MemoryUpgradeHistoryRepository {
    return new MemoryUpgradeHistoryRepository(releases);
  }

  /** Records a later upgrade, or makes the ledger unreadable when handed an error. */
  record(releases: readonly string[] | Error): void {
    this.releases = releases;
  }

  async findSucceededReleases(): Promise<readonly string[]> {
    if (this.releases instanceof Error) throw this.releases;
    return this.releases;
  }
}
