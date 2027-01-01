/**
 * Whether a hosted organization may run Instant Evals: a paid plan always may, as main's free-plan
 * rule for runs keeps it (ADR-174 decision 12); a free plan may until its free dollar is spent.
 * The answer is kept ten seconds, as spend moves.
 * @see modules/instant-eval/specs/instant-eval-opt-in.feature
 */
import type { InstantEvalPayerReader } from "./instant-eval-access.service.ts";

const KEPT_MS = 10_000;

/** The plan and budget reads the answer is made of, each one question wide. */
export interface InstantEvalPayerPeers {
  /** Whether the organization is on a plan without a subscription. */
  isFreePlan(organizationId: string): Promise<boolean>;
  /** Whether the organization has spent its free dollar, as the judge counts it. */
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

  /** A paid plan, or a free one within its dollar; a failed read throws and is not kept. */
  async mayRun(organizationId: string): Promise<boolean> {
    const nowMs = this.now();
    const hit = this.#kept.get(organizationId);
    if (hit && hit.expiresAtMs > nowMs) return hit.mayRun;
    const mayRun =
      !(await this.peers.isFreePlan(organizationId)) ||
      !(await this.peers.isPastFreeAllowance(organizationId));
    this.#kept.set(organizationId, { mayRun, expiresAtMs: nowMs + KEPT_MS });
    return mayRun;
  }
}
