/**
 * @vitest-environment node
 * The `credits.*` surface (ADR-250): buying takes subscription:manage, reading the Credits box
 * takes organization:view, and a refused caller reaches nothing.
 */
import {
  bindTrpcMiddlewareContext,
  callerAddressContext,
  createTrpcRuntime,
} from "@langwatch/api/trpc";
import type { CreditsSummary } from "@langwatch/enterprise-billing-contract";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import { initTRPC } from "@trpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { creditsTrpcTransport, type BillingCreditsApi } from "../credits.trpc.ts";
import { currencyRequestHeadersContext } from "../currency.trpc.ts";
import { billingCallerEmailContext } from "../subscription.trpc.ts";
import type { BillingTrpcTestContext } from "./billing.trpc.harness.ts";

const ORGANIZATION = "org_acme";

const SUMMARY: CreditsSummary = {
  available: true,
  balanceUsd: 12.5,
  runningLow: false,
  payer: "credits",
  planLabel: "free",
  currency: "USD",
  spentFromCreditsThisMonthUsd: 2.5,
  expiringIn30DaysUsd: 0,
  purchases: [],
  autoTopUp: {
    offered: true,
    status: "never",
    amountUsd: null,
    charge: null,
    thresholdUsd: null,
    monthlyLimitUsd: null,
    chargedThisMonthUsd: 0,
    limitReached: false,
    limitResetsAt: null,
    card: null,
    endReason: null,
    endedAt: null,
    confirmUrl: null,
  },
};

const creditsSummary = vi.fn<BillingCreditsApi["creditsSummary"]>();
const buyCredits = vi.fn<BillingCreditsApi["buyCredits"]>();
const turnOffAutoTopUp = vi.fn<BillingCreditsApi["turnOffAutoTopUp"]>();
const billing: BillingCreditsApi = { creditsSummary, buyCredits, turnOffAutoTopUp };

const trpc = initTRPC.context<BillingTrpcTestContext>().create();

function callerWith(permits: (permission: string) => boolean) {
  return createTrpcRuntime<BillingTrpcTestContext>({
    root: trpc,
    procedure: trpc.procedure,
    members: trpcTestMembers<BillingTrpcTestContext>({ permits }),
  })
    .mount(creditsTrpcTransport, () => billing, {
      middlewareContext: [
        bindTrpcMiddlewareContext(billingCallerEmailContext, (ctx) => ctx.email ?? null),
        bindTrpcMiddlewareContext(currencyRequestHeadersContext, (ctx) => ctx.headers ?? null),
        bindTrpcMiddlewareContext(callerAddressContext, (ctx) => ctx.callerAddress ?? null),
      ],
    })
    .createCaller({
      actor: { id: "user_ana" },
      email: "ana@acme.test",
      headers: { "x-vercel-ip-country": "NL" },
      callerAddress: null,
    });
}

const viewer = callerWith((permission) => permission === "organization:view");
const owner = callerWith(() => true);

beforeEach(() => {
  vi.clearAllMocks();
  creditsSummary.mockResolvedValue(SUMMARY);
  buyCredits.mockResolvedValue({ url: "https://checkout.example.test/cs_1" });
  turnOffAutoTopUp.mockResolvedValue({ status: "off" });
});

describe("given a member who may view the organisation but not manage its subscription", () => {
  /** @scenario "Buying needs subscription:manage" */
  it("refuses buying credits before anything runs", async () => {
    await expect(viewer.buy({ organizationId: ORGANIZATION, amountUsd: 25 })).rejects.toMatchObject(
      { cause: { code: "permission_denied" } },
    );
    expect(buyCredits).not.toHaveBeenCalled();
  });

  /** @scenario "Turning auto top-up off needs subscription:manage" */
  it("refuses turning auto top-up off before anything runs", async () => {
    await expect(viewer.turnOffAutoTopUp({ organizationId: ORGANIZATION })).rejects.toMatchObject({
      cause: { code: "permission_denied" },
    });
    expect(turnOffAutoTopUp).not.toHaveBeenCalled();
  });

  /** @scenario "Reading the credits summary needs organization:view" */
  it("answers the credits summary with the balance, the payer and the purchases", async () => {
    await expect(viewer.summary({ organizationId: ORGANIZATION })).resolves.toEqual(SUMMARY);
    expect(creditsSummary).toHaveBeenCalledWith({
      organizationId: ORGANIZATION,
      request: { headers: { "x-vercel-ip-country": "NL" }, callerAddress: null },
    });
  });
});

describe("given a member who may manage the subscription", () => {
  it("buys credits as the signed-in member and answers the checkout's address", async () => {
    await expect(
      owner.buy({
        organizationId: ORGANIZATION,
        amountUsd: 25,
        currency: "EUR",
        returnTo: "data_privacy",
      }),
    ).resolves.toEqual({ url: "https://checkout.example.test/cs_1" });
    expect(buyCredits).toHaveBeenCalledWith({
      organizationId: ORGANIZATION,
      amountUsd: 25,
      currency: "EUR",
      returnTo: "data_privacy",
      customerEmail: "ana@acme.test",
      purchasedByUserId: "user_ana",
    });
  });

  it("buys with auto top-up ticked, passing the threshold and the limit", async () => {
    await owner.buy({
      organizationId: ORGANIZATION,
      amountUsd: 25,
      autoTopUp: { thresholdUsd: 5, monthlyLimitUsd: 100 },
    });
    expect(buyCredits).toHaveBeenCalledWith(
      expect.objectContaining({ autoTopUp: { thresholdUsd: 5, monthlyLimitUsd: 100 } }),
    );
  });

  it("turns auto top-up off as the signed-in member", async () => {
    await expect(owner.turnOffAutoTopUp({ organizationId: ORGANIZATION })).resolves.toEqual({
      status: "off",
    });
    expect(turnOffAutoTopUp).toHaveBeenCalledWith({
      organizationId: ORGANIZATION,
      byUserId: "user_ana",
    });
  });
});
