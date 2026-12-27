/**
 * What the import door remembers between requests: which old traces are sent already, and whether
 * the queue has room for more. ADR-289.
 */
import { TraceImportHeldBackError } from "@langwatch/trace-contract";

import type {
  TraceImportClaim,
  TraceImportClaimRepository,
} from "../../../repositories/trace-import-claim.repository.ts";
import type { ReadyTrace } from "../rules/trace-import-admission.rules.ts";

/** Above this share of Redis' memory limit the import waits: live traces need the rest. */
const MOST_REDIS_MEMORY = 0.8;

export class TraceImportClaimService {
  static create(repository: TraceImportClaimRepository): TraceImportClaimService {
    return new TraceImportClaimService(repository);
  }

  private constructor(private readonly repository: TraceImportClaimRepository) {}

  /** Refuses while Redis is nearly full; the sender waits and goes on. */
  async assertRoom(): Promise<void> {
    if ((await this.repository.getMemoryUse()) > MOST_REDIS_MEMORY) {
      throw new TraceImportHeldBackError();
    }
  }

  /**
   * The old traces this request sends. One an earlier request queued is imported already. One that
   * another request is still sending may yet fail there, and a second version of a trace in the
   * same request waits for the first: both are answered as failed, to be sent again.
   */
  async claim({
    projectId,
    old,
  }: {
    projectId: string;
    old: readonly ReadyTrace[];
  }): Promise<Readonly<{ history: ReadyTrace[]; unevaluated: ReadyTrace[]; sending: string[] }>> {
    const byClaim = new Map(old.map((admitted) => [claimIdOf(admitted), admitted]));
    if (byClaim.size === 0) return { history: [], unevaluated: [], sending: [] };
    const claims = await this.repository.claim({ projectId, claimIds: [...byClaim.keys()] });
    const answered = (answer: TraceImportClaim) =>
      [...byClaim.values()].filter((_, index) => claims[index] === answer);
    const free = answered("free");
    const history = [...new Map(free.map((each) => [each.trace.trace_id, each])).values()];
    const later = free.filter((admitted) => !history.includes(admitted));
    await this.repository.release({ projectId, claimIds: later.map(claimIdOf) });
    const sending = [...answered("sending"), ...later].map(({ trace }) => trace.trace_id);
    return { history, unevaluated: answered("spans_queued"), sending };
  }

  /** A trace whose spans are queued is never freed: a second copy could overtake the first. */
  async noteProgress({
    projectId,
    history,
    taken,
    unrecorded,
  }: {
    projectId: string;
    history: readonly ReadyTrace[];
    taken: readonly ReadyTrace[];
    unrecorded: ReadonlySet<string>;
  }): Promise<void> {
    const whole = taken.filter(({ trace }) => !unrecorded.has(trace.trace_id));
    const partial = taken.filter(({ trace }) => unrecorded.has(trace.trace_id));
    const refused = history.filter((admitted) => !taken.includes(admitted));
    await this.repository.mark({ projectId, claimIds: whole.map(claimIdOf), as: "queued" });
    await this.repository.mark({ projectId, claimIds: partial.map(claimIdOf), as: "spans_queued" });
    await this.repository.release({ projectId, claimIds: refused.map(claimIdOf) });
  }

  /** Frees traces of which none is queued. */
  async release({
    projectId,
    history,
  }: {
    projectId: string;
    history: readonly ReadyTrace[];
  }): Promise<void> {
    await this.repository.release({ projectId, claimIds: history.map(claimIdOf) });
  }
}

/** The trace and how much it holds, so that one which grew is not taken for sent already. */
function claimIdOf({ trace }: ReadyTrace): string {
  return `${trace.trace_id}:${trace.spans.length + trace.evaluations.length + trace.events.length}`;
}
