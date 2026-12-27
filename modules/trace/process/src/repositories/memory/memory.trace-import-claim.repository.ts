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

  readonly #claims = new Map<string, TraceImportClaim>();

  private constructor() {
    super();
  }

  async claim({
    projectId,
    claimIds,
  }: {
    projectId: string;
    claimIds: readonly string[];
  }): Promise<TraceImportClaim[]> {
    return claimIds.map((claimId) => {
      const key = `${projectId}:${claimId}`;
      const held = this.#claims.get(key);
      if (held) return held;
      this.#claims.set(key, "sending");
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
  }: {
    projectId: string;
    claimIds: readonly string[];
  }): Promise<void> {
    for (const claimId of claimIds) this.#claims.delete(`${projectId}:${claimId}`);
  }

  async getMemoryUse(): Promise<number> {
    return 0;
  }
}
