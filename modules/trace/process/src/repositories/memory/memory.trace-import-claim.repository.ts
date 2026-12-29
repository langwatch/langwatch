import {
  type TraceImportClaim,
  TraceImportClaimRepository,
  type TraceImportProgress,
} from "../trace-import-claim.repository.ts";

/** The claims in this process only, without expiry. */
export class MemoryTraceImportClaimRepository extends TraceImportClaimRepository {
  static create(): MemoryTraceImportClaimRepository {
    return new MemoryTraceImportClaimRepository();
  }

  readonly #claims = new Map<string, TraceImportProgress | { owner: string }>();

  private constructor() {
    super();
  }

  async claim({
    projectId,
    claimIds,
    owner,
  }: {
    projectId: string;
    claimIds: readonly string[];
    owner: string;
  }): Promise<TraceImportClaim[]> {
    return claimIds.map((claimId) => {
      const key = `${projectId}:${claimId}`;
      const held = this.#claims.get(key);
      if (held) return typeof held === "string" ? held : "sending";
      this.#claims.set(key, { owner });
      return "free";
    });
  }

  async mark({
    projectId,
    claimIds,
    as,
  }: {
    projectId: string;
    claimIds: readonly string[];
    as: TraceImportProgress;
  }): Promise<void> {
    for (const claimId of claimIds) this.#claims.set(`${projectId}:${claimId}`, as);
  }

  async release({
    projectId,
    claimIds,
    owner,
  }: {
    projectId: string;
    claimIds: readonly string[];
    owner: string;
  }): Promise<void> {
    for (const claimId of claimIds) {
      const key = `${projectId}:${claimId}`;
      const held = this.#claims.get(key);
      if (typeof held === "object" && held.owner === owner) this.#claims.delete(key);
    }
  }

  async getMemoryUse(): Promise<number> {
    return 0;
  }
}
