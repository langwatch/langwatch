/**
 * Who pays for an API call to LangWatch models, once credits are released for its organisation
 * (ADR-252 decisions 2, 3 and 7): a paying answer is kept a minute, a refusal ten seconds.
 * Specs: specs/ai-gateway/credits-required.feature, specs/ai-gateway/credits-exhausted.feature
 */
import {
  type BillingApi,
  MODEL_CREDITS_FLAG,
  type ModelCallPayer,
} from "@langwatch/enterprise-billing-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";

/** The release flag and a paying answer are each read once a minute per organisation. */
const PAYING_TTL_MS = 60_000;
/** A refusal is read again soon, so a purchase is honoured within seconds. */
const REFUSED_TTL_MS = 10_000;

/** How long each answer is kept; an unreadable balance is asked again on the next call. */
const TTL_MS_BY_KIND = {
  not_released: PAYING_TTL_MS,
  paid: PAYING_TTL_MS,
  refused: REFUSED_TTL_MS,
  unreadable: 0,
} as const;

/**
 * `not_released`: the flag is off, admitted as before. `paid`: someone pays, so the call is billed
 * as a model call. `refused`: nobody pays. `unreadable`: the balance could not be read, never free.
 */
export type ModelCallPayment =
  | Readonly<{ kind: "not_released" }>
  | Readonly<{ kind: "paid"; payer: ModelCallPayer }>
  | Readonly<{ kind: "refused"; code: "credits_required" | "credits_exhausted" }>
  | Readonly<{ kind: "unreadable" }>;

type Kept<T> = Readonly<{ value: T; expiresAtMs: number }>;

type PayerDependencies = {
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  billing: Pick<BillingApi, "getModelCallPayer">;
  now?: () => number;
};

export class LangwatchModelsPayerService {
  static create(deps: PayerDependencies): LangwatchModelsPayerService {
    return new LangwatchModelsPayerService(deps);
  }

  readonly #released = new Map<string, Kept<boolean>>();
  readonly #payments = new Map<string, Kept<ModelCallPayment>>();
  readonly #now: () => number;

  private constructor(private readonly deps: PayerDependencies) {
    this.#now = deps.now ?? Date.now;
  }

  /**
   * The organisation's payment for its next model call. An unreadable flag row reads as the
   * flag's default, off until launch: today's path, never a refusal (ADR-252 v3). A failed
   * billing read throws.
   */
  async paymentOf({ organizationId }: { organizationId: string }): Promise<ModelCallPayment> {
    const released = await this.#keep(this.#released, organizationId, async () => ({
      value: await this.deps.featureFlags.isEnabled(MODEL_CREDITS_FLAG, {
        kind: "organization",
        organizationId,
      }),
      ttlMs: PAYING_TTL_MS,
    }));
    if (!released) return { kind: "not_released" };

    return this.#keep(this.#payments, organizationId, async () => {
      const payment = paymentOfRead(await this.deps.billing.getModelCallPayer({ organizationId }));
      return { value: payment, ttlMs: TTL_MS_BY_KIND[payment.kind] };
    });
  }

  async #keep<T>(
    kept: Map<string, Kept<T>>,
    organizationId: string,
    read: () => Promise<{ value: T; ttlMs: number }>,
  ): Promise<T> {
    const nowMs = this.#now();
    const hit = kept.get(organizationId);
    if (hit && hit.expiresAtMs > nowMs) return hit.value;
    const { value, ttlMs } = await read();
    if (ttlMs > 0) kept.set(organizationId, { value, expiresAtMs: nowMs + ttlMs });
    else kept.delete(organizationId);
    return value;
  }
}

function paymentOfRead({
  payer,
  hasPurchased,
}: {
  payer: ModelCallPayer;
  hasPurchased: boolean;
}): ModelCallPayment {
  switch (payer) {
    case "credits":
    case "monthly_bill":
    case "licence":
      return { kind: "paid", payer };
    case "none":
      return { kind: "refused", code: hasPurchased ? "credits_exhausted" : "credits_required" };
    case "unknown":
      return { kind: "unreadable" };
  }
}
