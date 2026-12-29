/**
 * Whether a hosted organization may run Instant Evals: usage is charged as it goes, so within its
 * free allowance, or with a paid plan, credits or the monthly bill (ADR-252). Who pays is kept a
 * minute, or ten seconds when nobody does, as the gateway does; the allowance is read fresh.
 * @see modules/instant-eval/specs/instant-eval-opt-in.feature
 */
import type { ModelCallPayer } from "@langwatch/enterprise-billing-contract";

import { isModelCallPaid } from "../rules/instant-eval-payer.rules.ts";
import type { InstantEvalPayerReader } from "./instant-eval-access.service.ts";

const PAYING_TTL_MS = 60_000;
const UNPAID_TTL_MS = 10_000;

/** The plan, billing and allowance reads the answer is made of, each one question wide. */
export interface InstantEvalPayerPeers {
  /** Whether the organization is on a plan without a subscription. */
  isFreePlan(organizationId: string): Promise<boolean>;
  /** Billing's payer for a call to LangWatch models: credits, the monthly bill, or nobody. */
  modelCallPayer(organizationId: string): Promise<ModelCallPayer>;
  /** Whether some free allowance is left; true where no allowance bounds the organization. */
  hasFreeAllowanceLeft(organizationId: string): Promise<boolean>;
}

type Kept = Readonly<{ canPay: boolean; expiresAtMs: number }>;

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

  /** Something can be charged, or the free allowance still has room; else payment is required. */
  async mayRun(organizationId: string): Promise<boolean> {
    if (await this.canPay(organizationId)) return true;
    return this.peers.hasFreeAllowanceLeft(organizationId);
  }

  /** A paid plan pays without billing being asked; a failed read throws and is not kept. */
  async canPay(organizationId: string): Promise<boolean> {
    const nowMs = this.now();
    const hit = this.#kept.get(organizationId);
    if (hit && hit.expiresAtMs > nowMs) return hit.canPay;
    const canPay =
      !(await this.peers.isFreePlan(organizationId)) ||
      isModelCallPaid(await this.peers.modelCallPayer(organizationId));
    this.#kept.set(organizationId, {
      canPay,
      expiresAtMs: nowMs + (canPay ? PAYING_TTL_MS : UNPAID_TTL_MS),
    });
    return canPay;
  }
}
