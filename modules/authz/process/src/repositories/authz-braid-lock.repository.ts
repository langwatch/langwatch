/**
 * ADR-201 §1: every braid write into one reader runs one at a time, so the live-row checks
 * (identical braid, distinct-condition limit, the braid a change names) hold for its write.
 */
export abstract class AuthzBraidLockRepository {
  abstract withReaderLock<T>(input: {
    readerProjectId: string;
    write: () => Promise<T>;
  }): Promise<T>;

  /**
   * Held by whoever gives these custom roles to a person on the whole organization, and by whoever
   * edits one: whether a role carries the right to look inside personal projects, and who holds
   * it, is then one decision (ADR-272).
   */
  abstract withRoleLocks<T>(input: {
    roleIds: readonly string[];
    write: () => Promise<T>;
  }): Promise<T>;
}
