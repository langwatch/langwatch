import { AuthzBraidLockRepository } from "../authz-braid-lock.repository.ts";

/** One write per reader or role at a time in this process: the memory twin of the advisory lock. */
export class MemoryAuthzBraidLockRepository extends AuthzBraidLockRepository {
  readonly #tails = new Map<string, Promise<unknown>>();

  static create(): MemoryAuthzBraidLockRepository {
    return new MemoryAuthzBraidLockRepository();
  }

  async withReaderLock<T>({
    readerProjectId,
    write,
  }: {
    readerProjectId: string;
    write: () => Promise<T>;
  }): Promise<T> {
    return this.#oneAtATime({ key: `reader:${readerProjectId}`, write });
  }

  async withRoleLocks<T>({
    roleIds,
    write,
  }: {
    roleIds: readonly string[];
    write: () => Promise<T>;
  }): Promise<T> {
    const [first, ...others] = [...new Set(roleIds)].toSorted();
    if (first === undefined) return write();
    return this.#oneAtATime({
      key: `role:${first}`,
      write: () => this.withRoleLocks({ roleIds: others, write }),
    });
  }

  async #oneAtATime<T>({ key, write }: { key: string; write: () => Promise<T> }): Promise<T> {
    const previous = this.#tails.get(key) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(write);
    this.#tails.set(key, run);
    try {
      return await run;
    } finally {
      if (this.#tails.get(key) === run) this.#tails.delete(key);
    }
  }
}
