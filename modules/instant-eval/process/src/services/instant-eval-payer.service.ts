/**
 * Whether a hosted organization may run Instant Evals: usage is charged as it goes, so it may
 * until the judge would refuse it for the free budget, its free dollar spent with no meter billing
 * it (ADR-174 decision 8). The judge's answer is kept ten seconds, as spend moves.
 * @see modules/instant-eval/specs/instant-eval-opt-in.feature
 */
import type { InstantEvalPayerReader } from "./instant-eval-access.service.ts";

const KEPT_MS = 10_000;

/** The judge's budget read the answer is made of. */
export interface InstantEvalPayerPeers {
  /** Whether a metered judge call would be refused for the free budget. */
  isPastFreeAllowance(organizationId: string): Promise<boolean>;
}

type Kept = Readonly<{ mayRun: boolean; expiresAtMs: number }>;

export class InstantEvalPayerService implements InstantEvalPayerReader {
  readonly #kept = new Map<string, Kept>();

  private constructor(
    private readonly peers: InstantEvalPayerPeers,
    private readonly now: () => number,
  ) {}

  static create({
    peers,
    now = Date.now,
  }: {
    peers: InstantEvalPayerPeers;
    now?: () => number;
  }): InstantEvalPayerService {
    return new InstantEvalPayerService(peers, now);
  }

  /** Within the free allowance, or billed by the meter; a failed read throws and is not kept. */
  async mayRun(organizationId: string): Promise<boolean> {
    const nowMs = this.now();
    const hit = this.#kept.get(organizationId);
    if (hit && hit.expiresAtMs > nowMs) return hit.mayRun;
    const mayRun = !(await this.peers.isPastFreeAllowance(organizationId));
    this.#kept.set(organizationId, { mayRun, expiresAtMs: nowMs + KEPT_MS });
    return mayRun;
  }
}
