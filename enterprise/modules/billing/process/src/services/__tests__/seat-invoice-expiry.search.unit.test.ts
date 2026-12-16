/**
 * @vitest-environment node
 * The expiry pass finds seat invoices by search, so an account full of other open invoices
 * never hides a stale one past a listing cap.
 * @see ../../../../../../../specs/licensing/role-change-seat.feature
 */
import Stripe from "stripe";
import { describe, expect, it } from "vitest";

import { HttpStripeInvoicesChannel } from "../../channels/http/http.stripe-invoices.channel.ts";
import {
  SEAT_INVOICE_LIFETIME_SECONDS,
  seatInvoiceMetadata,
} from "../../rules/seat-invoice.rules.ts";
import { SeatInvoiceExpiryService } from "../seat-invoice-expiry.service.ts";

const NOW = 1_800_000_000;
const PAGE = 100;

function openInvoice({
  id,
  created,
  metadata = {},
}: {
  id: string;
  created: number;
  metadata?: Record<string, string>;
}): Stripe.Invoice {
  return {
    id,
    object: "invoice",
    customer: `cus_${id}`,
    created,
    status: "open",
    metadata,
    number: null,
    amount_due: 519,
    currency: "usd",
    invoice_pdf: null,
    hosted_invoice_url: null,
  } as Stripe.Invoice;
}

/** The account as Stripe keeps it, behind the real SDK: search by status and metadata, paged. */
function accountOf({ held }: { held: Stripe.Invoice[] }) {
  const voided: string[] = [];
  const queries: string[] = [];
  const pages: (string | undefined)[] = [];
  const clause = /^(status|metadata\['([^']+)'\]):'([^']*)'$/;
  const matches = (invoice: Stripe.Invoice, query: string) =>
    query.split(" AND ").every((part) => {
      const [, field, key, want] = clause.exec(part.trim()) ?? [];
      if (field === "status") return invoice.status === want;
      return key !== undefined && invoice.metadata?.[key] === want;
    });
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  const answer = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const voiding = /^\/v1\/invoices\/([^/]+)\/void$/.exec(url.pathname);
    if (voiding?.[1]) {
      voided.push(voiding[1]);
      return json({ ...openInvoice({ id: voiding[1], created: 0 }), status: "void" });
    }
    if (url.pathname !== "/v1/invoices/search") return new Response("not found", { status: 404 });
    const query = url.searchParams.get("query") ?? "";
    const page = url.searchParams.get("page") ?? undefined;
    queries.push(query);
    pages.push(page);
    const found = held
      .toSorted((a, b) => b.created - a.created)
      .filter((invoice) => matches(invoice, query));
    const from = page ? Number(page) : 0;
    const more = from + PAGE < found.length;
    return json({
      object: "search_result",
      url: "/v1/invoices/search",
      data: found.slice(from, from + PAGE),
      has_more: more,
      next_page: more ? String(from + PAGE) : null,
    });
  };
  const stripe = new Stripe("sk_test_search_account", {
    httpClient: Stripe.createFetchHttpClient(answer),
    maxNetworkRetries: 0,
  });
  return { channel: HttpStripeInvoicesChannel.create({ stripe }), voided, queries, pages };
}

describe("SeatInvoiceExpiryService over Stripe's search", () => {
  describe("given more open invoices of other customers than one listing page", () => {
    /** @scenario "A stale seat invoice is voided however many other open invoices the account holds" */
    it("searches open seat invoices and voids the stale one, touching no other invoice", async () => {
      const others = Array.from({ length: PAGE + 50 }, (_, index) =>
        openInvoice({ id: `in_renewal_${index}`, created: NOW - index * 60 }),
      );
      const stale = openInvoice({
        id: "in_stale_seat",
        created: NOW - SEAT_INVOICE_LIFETIME_SECONDS - (PAGE + 60) * 60,
        metadata: seatInvoiceMetadata({
          subscriptionId: "sub_acme",
          seats: 3,
          periodEnd: NOW + 10 * 24 * 60 * 60,
        }),
      });
      const account = accountOf({ held: [...others, stale] });

      const outcome = await SeatInvoiceExpiryService.create({
        stripeInvoices: account.channel,
        now: () => NOW,
      }).voidLapsed();

      expect(outcome).toEqual({ voided: 1, failed: 0 });
      expect(account.voided).toEqual(["in_stale_seat"]);
      expect(account.queries).toEqual([
        "status:'open' AND metadata['langwatch_seat_invoice']:'true'",
      ]);
      expect(account.pages).toEqual([undefined]);
    });
  });

  describe("given more stale seat invoices than one search page", () => {
    /** @scenario "Stale seat invoices across several search pages are all voided" */
    it("asks for every page and voids each stale seat invoice across them", async () => {
      const stale = Array.from({ length: PAGE * 2 + 30 }, (_, index) =>
        openInvoice({
          id: `in_stale_${index}`,
          created: NOW - SEAT_INVOICE_LIFETIME_SECONDS - (index + 1) * 60,
          metadata: seatInvoiceMetadata({
            subscriptionId: `sub_${index}`,
            seats: 2,
            periodEnd: NOW + 10 * 24 * 60 * 60,
          }),
        }),
      );
      const account = accountOf({ held: stale });

      const outcome = await SeatInvoiceExpiryService.create({
        stripeInvoices: account.channel,
        now: () => NOW,
      }).voidLapsed();

      expect(outcome).toEqual({ voided: stale.length, failed: 0 });
      expect(account.voided.toSorted()).toEqual(stale.map(({ id }) => id).toSorted());
      expect(account.pages).toEqual([undefined, String(PAGE), String(PAGE * 2)]);
    });
  });
});
