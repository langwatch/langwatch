/**
 * @vitest-environment node
 * The `currency.*` surface: that the answer comes from the request's headers
 * rather than the input, and that the input stays as permissive as ever.
 */
import {
  bindTrpcMiddlewareContext,
  callerAddressContext,
  createTrpcRuntime,
} from "@langwatch/api/trpc";
import { Currency } from "@langwatch/enterprise-billing-contract";
import { NotFoundError } from "@langwatch/handled-error";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import { initTRPC } from "@trpc/server";
import { describe, expect, it } from "vitest";

import { CurrencyService } from "../../services/currency.service.ts";
import { currencyRequestHeadersContext, currencyTrpcTransport } from "../currency.trpc.ts";
import type { BillingTrpcTestContext } from "./billing.trpc.harness.ts";

const trpc = initTRPC.context<BillingTrpcTestContext>().create();

/** The detection service the process composes, and what the mount hands it. */
const currency = CurrencyService.create();

const router = createTrpcRuntime<BillingTrpcTestContext>({
  root: trpc,
  procedure: trpc.procedure,
  members: trpcTestMembers<BillingTrpcTestContext>(),
}).mount(
  currencyTrpcTransport,
  () => ({
    detectCurrency: (request) => currency.detect(request),
    billedCurrency: async ({ organizationId }) => ({
      currency: organizationId === "org_euro" ? Currency.EUR : null,
    }),
  }),
  {
    // The headers are the PROCESS's to read, off the transport it authenticated.
    middlewareContext: [
      bindTrpcMiddlewareContext(currencyRequestHeadersContext, (ctx) => ctx.headers ?? null),
      bindTrpcMiddlewareContext(callerAddressContext, (ctx) => ctx.callerAddress ?? null),
    ],
  },
);

function callerFor(
  headers: BillingTrpcTestContext["headers"],
  callerAddress: string | null = null,
) {
  return router.createCaller({ actor: { id: "reader" }, headers, callerAddress });
}

describe("given the mounted currency router", () => {
  describe("when its procedures are read", () => {
    it("exposes the names the pages call, as queries", () => {
      expect(Object.keys(router._def.procedures)).toEqual(["detectCurrency", "billedCurrency"]);
      expect((router._def.procedures.detectCurrency as { _def: { type: string } })._def.type).toBe(
        "query",
      );
    });
  });
});

describe("given a request the CDN stamped with a country", () => {
  describe("when the currency is detected", () => {
    it("answers with that country's currency", async () => {
      const caller = callerFor({ "x-vercel-ip-country": "US" });

      await expect(caller.detectCurrency({})).resolves.toEqual({
        currency: Currency.USD,
        country: "US",
      });
    });

    it("reads the euro countries from the same header", async () => {
      const caller = callerFor({ "cf-ipcountry": "NL" });

      await expect(caller.detectCurrency({})).resolves.toEqual({
        currency: Currency.EUR,
        country: "NL",
      });
    });
  });
});

describe("given an organization's billed currency is asked for", () => {
  /** @scenario "The billed currency is the one Stripe holds the customer to" */
  it("answers it for a member who may view the organization, and refuses anyone else", async () => {
    await expect(callerFor(null).billedCurrency({ organizationId: "org_euro" })).resolves.toEqual({
      currency: Currency.EUR,
    });

    const refused = createTrpcRuntime<BillingTrpcTestContext>({
      root: trpc,
      procedure: trpc.procedure,
      members: trpcTestMembers<BillingTrpcTestContext>({ permits: () => false }),
    }).mount(
      currencyTrpcTransport,
      () => ({
        detectCurrency: (request) => currency.detect(request),
        billedCurrency: async () => {
          throw new Error("reached past the door");
        },
      }),
      {
        middlewareContext: [
          bindTrpcMiddlewareContext(currencyRequestHeadersContext, () => null),
          bindTrpcMiddlewareContext(callerAddressContext, () => null),
        ],
      },
    );
    await expect(
      refused
        .createCaller({ actor: { id: "outsider" } })
        .billedCurrency({ organizationId: "org_euro" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("given a request with no country and a forged address header", () => {
  describe("when the currency is detected", () => {
    it("hands the detection the resolved address rather than the header", async () => {
      const seen: (string | null | undefined)[] = [];
      const spying = createTrpcRuntime<BillingTrpcTestContext>({
        root: trpc,
        procedure: trpc.procedure,
        members: trpcTestMembers<BillingTrpcTestContext>(),
      }).mount(
        currencyTrpcTransport,
        () => ({
          detectCurrency: (request) => {
            seen.push(request.callerAddress);
            return { currency: Currency.EUR, country: null };
          },
          billedCurrency: async () => ({ currency: null }),
        }),
        {
          middlewareContext: [
            bindTrpcMiddlewareContext(currencyRequestHeadersContext, (ctx) => ctx.headers ?? null),
            bindTrpcMiddlewareContext(callerAddressContext, (ctx) => ctx.callerAddress ?? null),
          ],
        },
      );

      await spying
        .createCaller({
          actor: { id: "reader" },
          headers: { "cf-connecting-ip": "9.9.9.9" },
          callerAddress: "203.0.113.9",
        })
        .detectCurrency({});

      expect(seen).toEqual(["203.0.113.9"]);
    });
  });
});

describe("given a mount that resolved no headers at all", () => {
  describe("when the currency is detected", () => {
    /**
     * The callers that build a context with no request. The answer has to be
     * the default rather than a refusal: a pricing page that cannot name a
     * country still has prices to show.
     */
    it("answers with the default currency and no country", async () => {
      const caller = callerFor(null);

      await expect(caller.detectCurrency({})).resolves.toEqual({
        currency: Currency.EUR,
        country: null,
      });
    });
  });
});

describe("when the caller sends a field the procedure names nothing about", () => {
  /**
   * The pages call `detectCurrency({})`, but the parser has always passed
   * anything through. Narrowing it would start refusing a caller that sends a
   * stray field today, and the answer is read from the headers either way.
   */
  it("accepts it rather than refusing the call", async () => {
    const caller = callerFor({ "x-vercel-ip-country": "GB" });

    await expect(
      caller.detectCurrency({ unexpected: true } as Record<string, unknown>),
    ).resolves.toEqual({ currency: Currency.USD, country: "GB" });
  });
});

describe("when the caller has no session", () => {
  it("refuses on the process's authenticated door", async () => {
    const anonymous = router.createCaller({ actor: null, headers: {} });

    await expect(anonymous.detectCurrency({})).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});

describe("given a deployment that serves no currency detection", () => {
  const selfHosted = createTrpcRuntime<BillingTrpcTestContext>({
    root: trpc,
    procedure: trpc.procedure,
    members: trpcTestMembers<BillingTrpcTestContext>(),
  }).mount(
    currencyTrpcTransport,
    () => ({
      detectCurrency: () => {
        throw new NotFoundError("not_found", {
          resource: "Currency detection",
          id: "this deployment",
        });
      },
      billedCurrency: async () => ({ currency: null }),
    }),
    {
      middlewareContext: [
        bindTrpcMiddlewareContext(currencyRequestHeadersContext, (ctx) => ctx.headers ?? null),
        bindTrpcMiddlewareContext(callerAddressContext, () => null),
      ],
    },
  );

  it("answers not found, as main's absent procedure did, rather than a server error", async () => {
    const caller = selfHosted.createCaller({ actor: { id: "reader" }, headers: {} });

    await expect(caller.detectCurrency({})).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
