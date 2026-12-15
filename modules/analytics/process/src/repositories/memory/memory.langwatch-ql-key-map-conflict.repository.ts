import { LwqlKeyMapConflictRepository } from "../langwatch-ql-key-map-conflict.repository.ts";

/** One process's markers, for the memory tier and tests. */
export class MemoryLwqlKeyMapConflictRepository extends LwqlKeyMapConflictRepository {
  readonly #marked = new Set<string>();

  static create(): MemoryLwqlKeyMapConflictRepository {
    return new MemoryLwqlKeyMapConflictRepository();
  }

  mark({ organizationId }: { organizationId: string }): Promise<void> {
    this.#marked.add(organizationId);
    return Promise.resolve();
  }

  clear({ organizationId }: { organizationId: string }): Promise<void> {
    this.#marked.delete(organizationId);
    return Promise.resolve();
  }

  findMarkedOrganizationIds(): Promise<string[]> {
    return Promise.resolve([...this.#marked].toSorted((a, b) => a.localeCompare(b)));
  }
}
