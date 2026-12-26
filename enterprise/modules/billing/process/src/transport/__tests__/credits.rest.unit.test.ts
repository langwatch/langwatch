/**
 * @vitest-environment node
 * GET /api/credits (ADR-250 d. 19): an API key reads its organisation's credits with
 * organization:view at the organisation, never the card, purchases or links.
 */
import { canonicalErrorResponse, createRestRuntime } from "@langwatch/api/rest";
import type { CreditsSummary } from "@langwatch/enterprise-billing-contract";
import { HandledError } from "@langwatch/handled-error";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it, vi } from "vitest";

import { creditsRest } from "../credits.rest.ts";
import type { BillingCreditsApi } from "../credits.trpc.ts";

const ORGANIZATION_ID = "org_acme";

/** The refusal the real key door raises when a key lacks the permission (api-key contract). */
class KeyPermissionDeniedError extends HandledError {}

const SUMMARY: CreditsSummary = {
  available: true,
  balanceUsd: 18.4,
  runningLow: false,
  payer: "credits",
  currency: "USD",
  planLabel: "pay_as_you_go",
  spentFromCreditsThisMonthUsd: 6.6,
  expiringIn30DaysUsd: 0,
  purchases: [
    {
      id: "purchase_1",
      amountUsd: 25,
      chargedAmountMinor: 2500,
      chargedCurrency: "USD",
      purchasedAt: 0,
      expiresAt: 1,
      remainingUsd: 18.4,
      status: "active",
      checkoutSessionId: "cs_test_1",
      source: "purchase",
    },
  ],
  autoTopUp: {
    offered: true,
    status: "on",
    amountUsd: 25,
    charge: { currency: "USD", amountMinor: 2500 },
    thresholdUsd: 5,
    monthlyLimitUsd: 100,
    chargedThisMonthUsd: 25,
    limitReached: false,
    limitResetsAt: null,
    card: { brand: "visa", last4: "4242" },
    endReason: null,
    endedAt: null,
    confirmUrl: "https://pay.example.com/confirm",
  },
};

function mount({ permits }: { permits: (permission: string) => boolean }) {
  const creditsSummary = vi.fn<BillingCreditsApi["creditsSummary"]>(async () => SUMMARY);
  const app: BillingCreditsApi = {
    creditsSummary,
    buyCredits: () => Promise.reject(new Error("the read never buys")),
    turnOffAutoTopUp: () => Promise.reject(new Error("the read never turns auto top-up off")),
  };
  const asked: string[] = [];
  const hono = createRestRuntime({
    audit: { record: async () => {} },
    authorization: restTestAuthorization(),
    identity: {
      authenticate: () => {
        throw new Error("the credits read never asks the project door");
      },
    },
    doors: {
      // The key door decides the permission at the reach the route declares, as the real one does.
      api_key: {
        authenticate: ({ permission, reach }: { permission?: string; reach?: string }) => {
          asked.push(`${permission} at ${reach}`);
          if (!permission || !permits(permission)) {
            throw new KeyPermissionDeniedError(
              "permission_denied",
              "You do not have permission to access this organization",
              { httpStatus: 403, fault: "customer", meta: { permission } },
            );
          }
          return {
            actor: { type: "user" as const, id: "user-1" },
            scope: { tier: "organization" as const, id: ORGANIZATION_ID },
          };
        },
      },
    },
  }).mount(creditsRest.router(), { app: () => app, onError: canonicalErrorResponse });

  const get = () => hono.fetch(new Request("http://api.test/api/credits", { method: "GET" }));
  return { get, creditsSummary, asked };
}

describe("GET /api/credits", () => {
  /** @scenario A key with organization:view reads the organisation's credits */
  it("answers the balance, payer, this month's spend and auto top-up, without the purchase currency", async () => {
    const { get, creditsSummary, asked } = mount({ permits: () => true });

    const response = await get();

    expect(response.status).toBe(200);
    expect(asked).toEqual(["organization:view at organization"]);
    expect(creditsSummary).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: ORGANIZATION_ID }),
    );
    expect(await response.json()).toEqual({
      available: true,
      balanceUsd: 18.4,
      runningLow: false,
      payer: "credits",
      spentFromCreditsThisMonthUsd: 6.6,
      autoTopUp: {
        status: "on",
        amountUsd: 25,
        thresholdUsd: 5,
        monthlyLimitUsd: 100,
        chargedThisMonthUsd: 25,
        limitReached: false,
      },
    });
  });

  /** @scenario The credits read never carries the card, the purchases or a payment link */
  it("leaves out the card, the purchases and the confirmation link", async () => {
    const { get } = mount({ permits: () => true });

    const response = await get();
    expect(response.status).toBe(200);
    const text = await response.text();

    expect(text).not.toContain("4242");
    expect(text).not.toContain("purchase_1");
    expect(text).not.toContain("cs_test_1");
    expect(text).not.toContain("pay.example.com");
  });

  /** @scenario A key without organization:view at the organisation is refused by name */
  it("refuses with 403 naming organization:view and reads nothing", async () => {
    const { get, creditsSummary } = mount({ permits: () => false });

    const response = await get();

    const refusal = await response.clone().text();
    expect(response.status, refusal).toBe(403);
    expect(JSON.parse(refusal)).toMatchObject({
      code: "permission_denied",
      meta: { permission: "organization:view" },
    });
    expect(creditsSummary).not.toHaveBeenCalled();
  });
});
