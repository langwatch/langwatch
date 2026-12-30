/**
 * Billing against paymentsim, the local Stripe stand-in built from cmd/paymentsim: real SDK
 * calls, real signed deliveries into the mounted Stripe callback, over the memory tier.
 * @vitest-environment node
 * @see specs/setup/payment-simulator.feature
 * @see enterprise/modules/billing/specs/euro-usage-prices.feature
 * @see specs/licensing/role-change-seat.feature
 * @see enterprise/modules/billing/specs/credits-auto-top-up.feature
 */
import { type ChildProcess, execFile, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { RestHost } from "@langwatch/api/rest";
import {
  PII_REDACTION_NANO_USD_PER_CHARACTER,
  PII_REDACTION_REQUEST_TYPE,
} from "@langwatch/data-privacy-contract/pii-redaction-spend";
import {
  AUTO_TOP_UP_TERMS_VERSION,
  BILLING_REPORT_COMMAND_TYPES,
  type ReportUsageForMonthCommandData,
} from "@langwatch/enterprise-billing-contract";
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import {
  type Command,
  createTenantId,
  type Event,
  type EventingCommandSender,
  type EventSubscriberDefinition,
} from "@langwatch/eventing";
import { GATEWAY_SPEND_CONFIRMED_EVENT_TYPE } from "@langwatch/gateway-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { nowInstant, Temporal } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { type ConnectedBillingPeers, BillingModule } from "../app/billing.app.ts";
import { createStripeUsageReporting } from "../billing.module.ts";
import { composeHttpBillingStripe } from "../channels/http/http.billing-stripe.channels.ts";
import { HttpStripeWebhooksChannel } from "../channels/http/http.billing.channels.ts";
import { MemoryBillingWebhookHostChannel } from "../channels/memory/memory.billing-webhook-host.channel.ts";
import {
  BILLING_SPEND_CONFIRMED_SUBSCRIBER_NAME,
  BillingReportingPipeline,
} from "../eventing/billing-reporting.pipeline.ts";
import {
  ReportUsageForMonthCommandHandler,
  type ReportUsageForMonthCommandDeps,
} from "../eventing/report-usage-for-month.commands.ts";
import {
  ProcessStripeEventCommandHandler,
  type ProcessStripeEventCommandData,
} from "../eventing/stripe-webhook.pipeline.ts";
import { MemoryBillingOrganizationRepository } from "../repositories/memory/memory.billing-account-facts.repository.ts";
import { MemoryBillingReportOrganizationRepository } from "../repositories/memory/memory.billing-report-organization.repository.ts";
import { MemoryBillingWebhookOrganizationRepository } from "../repositories/memory/memory.billing-webhook-organization.repository.ts";
import { MemoryBillingWebhookSubscriptionRepository } from "../repositories/memory/memory.billing-webhook-subscription.repository.ts";
import { MemoryBillingRepositories } from "../repositories/memory/memory.billing.repositories.ts";
import { MemoryBillingStore } from "../repositories/memory/memory.billing.store.ts";
import { MemoryCreditAutoTopUpRepository } from "../repositories/memory/memory.credit-auto-top-up.repository.ts";
import { MemoryCreditPurchaseRepository } from "../repositories/memory/memory.credit-purchase.repository.ts";
import { MemorySeatEventSubscriptionRepository } from "../repositories/memory/memory.seat-event-subscription.repository.ts";
import { MemoryBillingSubscriptionRepository } from "../repositories/memory/memory.subscription.repository.ts";
import { priceLineOf } from "../rules/price-line.rules.ts";
import { SEAT_INVOICE_LIFETIME_SECONDS } from "../rules/seat-invoice.rules.ts";
import { BillingErrorReporter } from "../services/billing-error-reporter.service.ts";
import {
  type AutoTopUpRecordInput,
  CreditAutoTopUpService,
} from "../services/credit-auto-top-up.service.ts";
import { PiiRedactionSpendQueryService } from "../services/pii-redaction-spend-query.service.ts";
import type { ResourceLimitAlertService } from "../services/resource-limit-alert.service.ts";
import type { UsageWarningService } from "../services/usage-warning.service.ts";
import { billingStripeWebhookRest } from "../transport/billing-stripe-webhook.rest.ts";

const SECRET_KEY = "sk_test_paymentsim";
const WEBHOOK_SECRET = "whsec_paymentsim";
const LAUNCH_PRICE = "price_1R9LHnIMsTw08cudoc9eO4L8";
const GROWTH_SEAT_USD_MONTHLY = "price_1SzP11IMsTw08cudRhGETYNa";
const GROWTH_EVENTS_USD_MONTHLY = "price_1T8nfzIMsTw08cudahMR8H7U";
const GROWTH_PII_REDACTION_USD = "price_1Uat9tIMsTw08cudpWWrZG4a";
const GROWTH_SEAT_EUR_MONTHLY = "price_1SyxCwIMsTw08cudPPOqniRl";
const GROWTH_INSTANT_EVAL_USD = "price_instant_eval_usd_sim";
const INSTANT_EVAL_METER = "mtr_instant_eval_usd_sim";
const GROWTH_INSTANT_EVAL_USD_REPRICED = "price_instant_eval_usd_sim_v2";
const GROWTH_INSTANT_EVAL_EUR = "price_instant_eval_eur_sim";
const NICKNAMED_LOOKALIKE = "price_instant_eval_lookalike_sim";
const REPO_ROOT = fileURLToPath(new URL("../../../../../../", import.meta.url));
const CATALOG = fileURLToPath(
  new URL("../../../contract/src/stripe-catalog.json", import.meta.url),
);
// CI's TS jobs set up no Go toolchain, so the suite skips there and runs wherever Go is present.
const goPresent = spawnSync("go", ["version"]).status === 0;

const eventList = z.object({
  events: z.array(
    z.object({
      event: z.object({
        id: z.string(),
        type: z.string(),
        data: z.object({
          object: z.looseObject({ id: z.string().optional(), customer: z.string().nullish() }),
        }),
      }),
    }),
  ),
});
const attempts = z.object({ attempts: z.array(z.object({ status: z.number() })) });
const usageTotals = z.object({
  totals: z.array(z.object({ customer: z.string(), value: z.number(), events: z.number() })),
});
const stripeObject = z.looseObject({ id: z.string() });

/** Billing's subscriber on gateway's confirmed spend, as the global registry receives it. */
function confirmedSpendSubscriber({
  reporting,
}: {
  reporting: BillingReportingPipeline;
}): EventSubscriberDefinition<Event> {
  const subscribers: EventSubscriberDefinition<Event>[] = [];
  const definition = reporting.buildProcessing({ participation: "produce" });
  for (const projection of definition.globalProjections ?? []) {
    projection.register(
      createApiFixture<Parameters<typeof projection.register>[0]>({
        registerEventSubscriber: (subscriber) => void subscribers.push(subscriber),
      }),
    );
  }
  const lane = `billing_reporting.${BILLING_SPEND_CONFIRMED_SUBSCRIBER_NAME}`;
  const subscriber = subscribers.find(({ name }) => name === lane);
  if (!subscriber) throw new Error("billing registers no confirmed-spend subscriber");
  return subscriber;
}

/** Gateway's confirmed pii_redaction spend for the organization, as the event bus delivers it. */
function piiRedactionSpendConfirmed({ organizationId }: { organizationId: string }): Event {
  const occurredAt = Date.now();
  const tenantId = `${organizationId}-project-1`;
  return {
    id: `evt_spend_${occurredAt}`,
    aggregateId: "gwreq_late",
    aggregateType: "gateway_spend",
    tenantId: createTenantId(tenantId),
    createdAt: occurredAt,
    occurredAt,
    type: GATEWAY_SPEND_CONFIRMED_EVENT_TYPE,
    version: "2026-01-01",
    data: {
      gateway_request_id: "gwreq_late",
      occurred_at: occurredAt,
      tenantId,
      organization_id: organizationId,
      request_type: PII_REDACTION_REQUEST_TYPE,
      usage: {},
    },
  };
}

/** Compiles cmd/paymentsim (the sim alone, not the dev mono-binary) and returns its path. */
async function buildPaymentsim({ dir }: { dir: string }): Promise<string> {
  const binary = join(dir, "paymentsim");
  try {
    await promisify(execFile)("go", ["build", "-o", binary, "./cmd/paymentsim"], {
      cwd: REPO_ROOT,
      timeout: 150_000,
    });
  } catch (error) {
    const { stderr } = error as { stderr?: string };
    throw new Error(`go build ./cmd/paymentsim failed: ${stderr ?? String(error)}`);
  }
  return binary;
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function waitForPaymentsim({ base }: { base: string }): Promise<void> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const up = await fetch(`${base}/healthz`).then(
      (answer) => answer.ok,
      () => false,
    );
    if (up) return;
    if (Date.now() > deadline) throw new Error("paymentsim did not answer within 15s");
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

describe.skipIf(!goPresent)(
  "billing against paymentsim (skipped where no Go toolchain is on PATH)",
  () => {
    let sim: ChildProcess;
    let receiver: Server;
    let simBase = "";
    let app: BillingModule;
    let buildDir = "";
    const store = MemoryBillingStore.create();
    const subscriptions = MemoryBillingSubscriptionRepository.create(store);
    const creditPurchases = MemoryCreditPurchaseRepository.create(store);

    async function control(path: string, init: { method?: string; body?: unknown } = {}) {
      const response = await fetch(`${simBase}/_sim/api${path}`, {
        method: init.method ?? (init.body === undefined ? "GET" : "POST"),
        headers: { "content-type": "application/json" },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
      if (!response.ok) throw new Error(`paymentsim ${path} answered ${response.status}`);
      return response.json();
    }

    async function stripe(path: string, form: Record<string, string>) {
      const response = await fetch(`${simBase}/v1${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${SECRET_KEY}` },
        body: new URLSearchParams(form),
      });
      if (!response.ok) throw new Error(`paymentsim ${path} answered ${response.status}`);
      return stripeObject.parse(await response.json());
    }

    /** An organization with a Stripe customer and a PENDING subscription at checkout. */
    async function pendingCheckout(name: string) {
      const customer = (await stripe("/customers", { name })).id;
      store.organizations.set(name, {
        id: name,
        name,
        stripeCustomerId: customer,
        pricingModel: null,
        currency: null,
        selfHostedCustomer: false,
        teamIds: [],
        signupData: {},
      });
      const pending = await subscriptions.createPending({ organizationId: name, plan: "LAUNCH" });
      const session = await stripe("/checkout/sessions", {
        mode: "subscription",
        customer,
        success_url: "http://langwatch.test/settings/subscription",
        client_reference_id: `subscription_setup_${pending.id}`,
        "line_items[0][price]": LAUNCH_PRICE,
        "line_items[0][quantity]": "1",
      });
      await control(`/checkout/${session.id}/complete`, { body: {} });
      return { customer, organizationId: name, subscriptionId: pending.id };
    }

    /** The held events of one customer, oldest first. */
    async function eventsOf(customer: string, type?: string) {
      const { events } = eventList.parse(await control(type ? `/events?type=${type}` : "/events"));
      return events
        .map(({ event }) => event)
        .filter((event) => event.data.object.customer === customer);
    }

    async function deliver(ids: string[], signingSecret?: string) {
      const answer = attempts.parse(
        await control("/events/deliver", {
          body: { ids, ...(signingSecret ? { signingSecret } : {}) },
        }),
      );
      return answer.attempts.map((attempt) => attempt.status);
    }

    async function checkoutCompleted(customer: string) {
      const [completed] = await eventsOf(customer, "checkout.session.completed");
      if (!completed) throw new Error(`no checkout.session.completed for ${customer}`);
      return completed.id;
    }

    beforeAll(async () => {
      const repositories = {
        ...MemoryBillingRepositories.create(),
        organizations: MemoryBillingOrganizationRepository.create(store),
        subscriptions,
        webhookSubscriptions: MemoryBillingWebhookSubscriptionRepository.create({
          subscriptions,
          store,
        }),
        webhookOrganizations: MemoryBillingWebhookOrganizationRepository.create(store),
        seatEventSubscriptions: MemorySeatEventSubscriptionRepository.create(store),
        creditPurchases,
      };
      const simPort = await freePort();
      simBase = `http://127.0.0.1:${simPort}`;
      app = BillingModule.assemble({
        repositories,
        config: {
          bankDetails: undefined,
          licensePaymentLinkId: undefined,
          isSaas: true,
          nodeEnvironment: "test",
        },
        peers: {
          licensing: createApiFixture<ConnectedBillingPeers["licensing"]>({}),
          authorization: { can: async () => false },
        },
        stripe: {
          channels: {
            webhooks: HttpStripeWebhooksChannel.create({
              signingSecret: WEBHOOK_SECRET,
              secretKey: SECRET_KEY,
            }),
            ...composeHttpBillingStripe({
              secretKey: SECRET_KEY,
              nodeEnvironment: "test",
              apiBase: simBase,
            }),
          },
        },
        // Composed so seat purchases run; nothing here reads its notices or facts.
        subscription: {
          notifier: { send: async () => {} },
          facts: { seatCheckoutsAbandoned: async () => {}, audited: async () => {} },
        },
        // The release flag reads on for every organisation here; billing cannot ask it itself.
        credits: { publicBaseUrl: "http://langwatch.test", released: async () => true },
        usageReporting: () =>
          createStripeUsageReporting({
            secretKey: SECRET_KEY,
            nodeEnvironment: "test",
            apiBase: simBase,
          }),
        usageWarnings: createApiFixture<UsageWarningService>({}),
        resourceLimitAlerts: createApiFixture<ResourceLimitAlertService>({}),
        webhook: {
          host: MemoryBillingWebhookHostChannel.create(),
          // paymentsim reads its own writes at once, so no handler waits for it to settle.
          stripeConsistencyDelayMs: 0,
          licenses: createApiFixture<LicensingApi>({
            getLicenseStatus: async () => ({ hasLicense: false, valid: false }),
          }),
        },
      });
      // The worker's queue, run inline, so a handler failure still reaches paymentsim as a 500.
      const queued = app;
      const processing = ProcessStripeEventCommandHandler.create({
        process: (event) => queued.processStripeEvent({ event }),
      });
      app.connectStripeEventHandOff(
        createApiFixture<EventingCommandSender<ProcessStripeEventCommandData>>({
          send: async (data) => {
            await processing.handle(
              createApiFixture<Command<ProcessStripeEventCommandData>>({ data }),
            );
          },
        }),
      );
      const closed = {
        authenticate: () => {
          throw new Error("the provider callback resolves no credential.");
        },
      };
      const host = RestHost.create({
        authz: restTestAuthorization().forRequest(),
        identities: {
          project: closed,
          organization: closed,
          api_key: closed,
          instance_admin: closed,
          browser: closed,
        },
        bearers: () => closed,
        audit: { record: async () => {} },
      });
      host.mount(billingStripeWebhookRest.router(), () => app);

      // paymentsim posts each delivery here; the mounted callback answers it.
      receiver = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
          void Promise.resolve(
            host.app.fetch(
              new Request(`http://api.test${request.url ?? "/"}`, {
                method: request.method,
                headers: {
                  "content-type": request.headers["content-type"] ?? "application/json",
                  "stripe-signature": String(request.headers["stripe-signature"] ?? ""),
                },
                body: Buffer.concat(chunks),
              }),
            ),
          ).then(async (answer) => {
            response.writeHead(answer.status).end(await answer.text());
          });
        });
      });
      await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
      const { port: receiverPort } = receiver.address() as AddressInfo;

      buildDir = mkdtempSync(join(tmpdir(), "paymentsim-"));
      sim = spawn(await buildPaymentsim({ dir: buildDir }), [], {
        cwd: REPO_ROOT,
        stdio: "ignore",
        env: {
          ...process.env,
          PAYMENTSIM_ADDR: `127.0.0.1:${simPort}`,
          PAYMENTSIM_WEBHOOK_URL: `http://127.0.0.1:${receiverPort}/api/webhooks/stripe`,
          PAYMENTSIM_WEBHOOK_SECRET: WEBHOOK_SECRET,
          PAYMENTSIM_CATALOG: CATALOG,
        },
      });
      await waitForPaymentsim({ base: simBase });
      // Every delivery is driven by hand, so each case controls its order and signature.
      await control("/webhooks/hold", { body: { held: true } });
    }, 180_000);

    afterAll(async () => {
      sim?.kill("SIGTERM");
      if (buildDir) rmSync(buildDir, { recursive: true, force: true });
      await new Promise((resolve) => (receiver ? receiver.close(resolve) : resolve(undefined)));
    });

    /** @scenario "Billing refuses a delivery with a bad signature" */
    it("answers 400 to a delivery signed with another secret and leaves the subscription pending", async () => {
      const { customer, organizationId } = await pendingCheckout("org-bad-signature");

      const statuses = await deliver([await checkoutCompleted(customer)], "whsec_not_billing");

      expect(statuses).toEqual([400]);
      expect(await subscriptions.findLastNonCancelled(organizationId)).toMatchObject({
        status: "PENDING",
        stripeSubscriptionId: null,
      });
    }, 30_000);

    /** @scenario "A duplicate Stripe event leaves the subscription unchanged" */
    it("leaves an activated subscription unchanged when checkout.session.completed comes again", async () => {
      const { customer, organizationId } = await pendingCheckout("org-duplicate");
      const completed = await checkoutCompleted(customer);
      expect(await deliver([completed])).toEqual([200]);
      const activated = await subscriptions.findLastNonCancelled(organizationId);
      expect(activated).toMatchObject({ status: "ACTIVE" });

      expect(await deliver([completed])).toEqual([200]);

      expect(await subscriptions.findLastNonCancelled(organizationId)).toEqual(activated);
    }, 30_000);

    /** @scenario "Events out of order still activate the subscription" */
    it("ends ACTIVE when the invoice events arrive before checkout.session.completed", async () => {
      const { customer, organizationId } = await pendingCheckout("org-out-of-order");
      const newestFirst = (await eventsOf(customer)).map((event) => event.id).reverse();
      expect(newestFirst.at(-1)).toBe(await checkoutCompleted(customer));

      const statuses = await deliver(newestFirst);

      expect(statuses.every((status) => status === 200)).toBe(true);
      expect(await subscriptions.findLastNonCancelled(organizationId)).toMatchObject({
        status: "ACTIVE",
      });
    }, 60_000);

    /** @scenario "Reported usage reaches the meter exactly once" */
    it("totals a month's billable events once at the meter, and a rerun adds nothing", async () => {
      const customer = (await stripe("/customers", { name: "org-usage" })).id;
      const { now } = z.object({ now: z.number() }).parse(await control("/status"));
      const usage = createStripeUsageReporting({
        secretKey: SECRET_KEY,
        nodeEnvironment: "test",
        apiBase: simBase,
      });
      const run = {
        stripeCustomerId: customer,
        organizationId: "org-usage",
        events: [
          {
            eventName: "langwatch_billable_events",
            value: 1234,
            timestamp: now,
            identifier: "org-usage:2026-09:billable_events",
            previouslyReportedValue: 0,
          },
        ],
      };

      await usage.reportUsageSet(run);
      await usage.reportUsageSet(run);

      const { totals } = usageTotals.parse(await control(`/usage?customer=${customer}`));
      expect(totals).toEqual([expect.objectContaining({ value: 1234, events: 1 })]);
    }, 30_000);

    /**
     * A usage-billed organization on a Growth subscription in dollars, with or without the PII
     * redaction line at the provider, whose ledger holds `nanoUsd` of pii_redaction rows.
     */
    async function piiRedactionCustomer({
      organizationId,
      withPiiRedactionLine,
      nanoUsd,
    }: {
      organizationId: string;
      withPiiRedactionLine: boolean;
      nanoUsd: number;
    }) {
      const customer = (await stripe("/customers", { name: organizationId })).id;
      store.organizations.set(organizationId, {
        id: organizationId,
        name: organizationId,
        stripeCustomerId: customer,
        pricingModel: "SEAT_EVENT",
        currency: "USD",
        selfHostedCustomer: false,
        teamIds: [],
        signupData: {},
        // An admin accepted the PII Redaction Model's price before any month reported here.
        piiRedactionModelAcceptedAt: Temporal.Instant.from("2020-01-01T00:00:00Z"),
      });
      const pending = await subscriptions.createPending({
        organizationId,
        plan: "GROWTH_SEAT_USD_MONTHLY",
      });
      await subscriptions.updateStatus({ id: pending.id, status: "ACTIVE" });
      const session = await stripe("/checkout/sessions", {
        mode: "subscription",
        customer,
        success_url: "http://langwatch.test/settings/subscription",
        "line_items[0][price]": GROWTH_SEAT_USD_MONTHLY,
        "line_items[0][quantity]": "1",
        ...(withPiiRedactionLine ? { "line_items[1][price]": GROWTH_PII_REDACTION_USD } : {}),
      });
      const completed = z
        .object({ subscription: z.string() })
        .parse(await control(`/checkout/${session.id}/complete`, { body: {} }));
      const stripeChannels = composeHttpBillingStripe({
        secretKey: SECRET_KEY,
        nodeEnvironment: "test",
        apiBase: simBase,
      });
      const repositories = MemoryBillingRepositories.create();
      const errors: Error[] = [];
      const errorReporter = new (class extends BillingErrorReporter {
        capture(error: Error): void {
          errors.push(error);
        }
      })();
      const ledgerReads: { requestType: string }[] = [];
      const windowStarts: (number | undefined)[] = [];
      const ledger = { nanoUsd };
      const reportOrganizations = MemoryBillingReportOrganizationRepository.create(store);
      const piiRedactionSpend = PiiRedactionSpendQueryService.create({
        isSpendSourceAvailable: () => true,
        listProjectIds: async () => [`${organizationId}-project-1`, `${organizationId}-project-2`],
        findPiiRedactionModelAcceptedAtMs: (input) =>
          reportOrganizations.findPiiRedactionModelAcceptedAtMs(input),
        sumSpendNanoUsdByRequestType: async (input) => {
          ledgerReads.push({ requestType: input.requestType });
          windowStarts.push(input.fromMs);
          return ledger.nanoUsd;
        },
        findCreditSpendInWindow: async () => ({ outcome: "no_credits" }),
      });
      const reportDeps: Omit<ReportUsageForMonthCommandDeps, "selfDispatch"> = {
        organizations: reportOrganizations,
        billingCheckpoints: repositories.checkpoints,
        organizationCache: repositories.organizationCache,
        getUsageReportingService: () =>
          createStripeUsageReporting({
            secretKey: SECRET_KEY,
            nodeEnvironment: "test",
            apiBase: simBase,
          }),
        queryInstantEvalSpendTotal: async () => ({ outcome: "unavailable" }),
        isInstantEvalMeterProvisioned: () => false,
        queryPiiRedactionSpendTotal: (input) =>
          piiRedactionSpend.queryPiiRedactionSpendTotal(input),
        isPiiRedactionMeterProvisioned: () => true,
        subscriptionPriceLine: async ({ stripeCustomerId, prices, billingMonth }) =>
          priceLineOf({
            subscriptions: await stripeChannels.subscriptions.listCustomerSubscriptions({
              customerId: stripeCustomerId,
            }),
            prices: prices.map((priceName) => ({
              priceName,
              priceId:
                priceName === "GROWTH_PII_REDACTION_USD" ? GROWTH_PII_REDACTION_USD : undefined,
            })),
            billingMonth,
          }),
        errorReporter,
        connectedUsageCeiling: async () => null,
      };
      // Every report the roll-up dispatches, from the spend subscriber or from a report itself.
      const dispatched: ReportUsageForMonthCommandData[] = [];
      const handler = ReportUsageForMonthCommandHandler.create({
        ...reportDeps,
        selfDispatch: async (data) => void dispatched.push(data),
      });
      const reporting = BillingReportingPipeline.create({
        ...reportDeps,
        usageWarnings: createApiFixture<UsageWarningService>({}),
      });
      reporting.connectSelfDispatch(async (data) => void dispatched.push(data));
      const spendSubscriber = confirmedSpendSubscriber({ reporting });
      const now = new Date();
      const billingMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
      const run = (data: ReportUsageForMonthCommandData) =>
        handler.handle({
          tenantId: createTenantId(organizationId),
          aggregateId: organizationId,
          type: BILLING_REPORT_COMMAND_TYPES.REPORT_USAGE_FOR_MONTH,
          data,
        });
      const reportMonth = () =>
        run({ organizationId, billingMonth, tenantId: organizationId, occurredAt: Date.now() });
      const confirmSpend = () =>
        spendSubscriber.handle(piiRedactionSpendConfirmed({ organizationId }), {
          tenantId: `${organizationId}-project-1`,
          aggregateId: "gwreq_late",
        });
      const piiUsage = async () =>
        usageTotals.parse(
          await control(`/usage?customer=${customer}&event_name=langwatch_pii_redaction_usd`),
        ).totals;
      const subscriptionLines = async () =>
        (
          await stripeChannels.subscriptions.getSubscription({
            subscriptionId: completed.subscription,
          })
        ).items;
      return {
        subscription: completed.subscription,
        reportMonth,
        piiUsage,
        subscriptionLines,
        windowStarts,
        errors,
        ledgerReads,
        ledger,
        dispatched,
        confirmSpend,
        run,
      };
    }

    /** @scenario "The month's PII redaction total reaches the Stripe simulator" */
    /** @scenario "Usage is held while the subscription carries no PII redaction price" */
    it("holds the month until the subscription carries the PII redaction price, then reports it once", async () => {
      // A Growth subscription at the provider bought before the PII redaction price existed,
      // with 0.60 + 0.5234 dollars of pii_redaction rows across its two projects.
      const customer = await piiRedactionCustomer({
        organizationId: "org-pii",
        withPiiRedactionLine: false,
        nanoUsd: 1_123_400_000,
      });

      await customer.reportMonth();
      expect(await customer.piiUsage()).toEqual([]);

      await stripe(`/subscriptions/${customer.subscription}`, {
        "items[0][price]": GROWTH_PII_REDACTION_USD,
      });
      await customer.reportMonth();
      await customer.reportMonth();

      expect(customer.errors).toEqual([]);
      // The held run reads the ledger too, to log what it holds.
      expect(customer.ledgerReads).toEqual([
        { requestType: "pii_redaction" },
        { requestType: "pii_redaction" },
        { requestType: "pii_redaction" },
      ]);
      expect(await customer.piiUsage()).toEqual([
        expect.objectContaining({ value: 1.1234, events: 1 }),
      ]);
      // Once the line is there, the month is read from no earlier than the provider says it was
      // added (the seat start, to the millisecond, can sit inside that second).
      const lines = await customer.subscriptionLines();
      const piiLine = lines.find(({ priceId }) => priceId === GROWTH_PII_REDACTION_USD);
      expect(piiLine).toMatchObject({ createdAt: expect.any(Number) });
      expect(Math.min(...customer.windowStarts.slice(1).map(Number))).toBeGreaterThanOrEqual(
        Number(piiLine?.createdAt) * 1000,
      );
    }, 30_000);

    /** @scenario "Spend confirmed after the month's last trace is invoiced through the Stripe simulator" */
    /** @scenario "PII redaction spend after the month's last trace reaches the Stripe simulator" */
    it("invoices PII redaction spend confirmed after the month's last trace, with no later trace", async () => {
      const customer = await piiRedactionCustomer({
        organizationId: "org-pii-late",
        withPiiRedactionLine: true,
        nanoUsd: 600_000_000,
      });
      // The month's last trace was counted and reported: 0.60 dollars so far.
      await customer.reportMonth();
      expect(await customer.piiUsage()).toEqual([expect.objectContaining({ value: 0.6 })]);
      customer.dispatched.length = 0;

      // A redaction confirmed after it; gateway has not written its ledger row yet.
      await customer.confirmSpend();
      const [spendReport] = customer.dispatched;
      expect(spendReport?.trigger).toBe("spend_confirmed");
      await customer.run(spendReport!);
      expect(await customer.piiUsage()).toEqual([expect.objectContaining({ value: 0.6 })]);

      // The row lands within the follow-up's delay, and no trace ever follows.
      customer.ledger.nanoUsd = 1_123_400_000;
      const followUps = customer.dispatched.filter(({ trigger }) => trigger === "spend_follow_up");
      expect(followUps).toHaveLength(1);
      await customer.run(followUps[0]!);

      expect(customer.errors).toEqual([]);
      expect(await customer.piiUsage()).toEqual([
        expect.objectContaining({ value: 1.1234, events: 2 }),
      ]);
      expect(
        customer.dispatched.filter(({ trigger }) => trigger === "spend_follow_up"),
      ).toHaveLength(1);
    }, 30_000);

    /** @scenario "A paying organization's month reaches Stripe at 0.50 dollars per million characters" */
    it("sends a paying organization's whole month at the published rate, nothing taken off", async () => {
      // 250 long spans of 7,900 characters and 1,000 simple ones of 120, all answered by the model.
      const characters = 2_095_000;
      const customer = await piiRedactionCustomer({
        organizationId: "org-pii-paying",
        withPiiRedactionLine: true,
        nanoUsd: characters * PII_REDACTION_NANO_USD_PER_CHARACTER,
      });

      await customer.reportMonth();

      expect(customer.errors).toEqual([]);
      expect(await customer.piiUsage()).toEqual([
        expect.objectContaining({ value: 1.0475, events: 1 }),
      ]);
    }, 30_000);

    /** @scenario "A free organization's month sends nothing to Stripe" */
    it("sends a free organization nothing when every row of its month is priced at zero", async () => {
      const customer = await piiRedactionCustomer({
        organizationId: "org-pii-free",
        withPiiRedactionLine: true,
        nanoUsd: 0,
      });

      await customer.reportMonth();

      expect(customer.errors).toEqual([]);
      expect(customer.ledgerReads).toEqual([{ requestType: "pii_redaction" }]);
      expect(await customer.piiUsage()).toEqual([]);
    }, 30_000);

    /** @scenario "Only a subscription with the Instant Evals price reaches the Stripe simulator" */
    /** @scenario "A re-priced Instant Evals line is still recognised" */
    /** @scenario "A euro subscription's Instant Evals usage is invoiced at 0.85 euros per dollar" */
    /** @scenario "An organization whose currency disagrees with its Stripe subscription is reported on the subscription's price" */
    it("reports Instant Eval usage only to the subscription that carries its price", async () => {
      // The catalog maps no Instant Evals meter or price in test mode yet, so both are seeded here.
      await control("/meters", {
        body: { id: INSTANT_EVAL_METER, event_name: "langwatch_instant_eval_usd" },
      });
      await control("/prices", {
        body: {
          id: GROWTH_INSTANT_EVAL_USD,
          currency: "usd",
          unit_amount: 100,
          interval: "month",
          usage_type: "metered",
          meter: INSTANT_EVAL_METER,
          lookup_key: "GROWTH_INSTANT_EVAL_USD",
        },
      });
      // The euro price on the same dollar meter, at 0.85 euros per dollar of usage.
      await control("/prices", {
        body: {
          id: GROWTH_INSTANT_EVAL_EUR,
          currency: "eur",
          unit_amount: 85,
          interval: "month",
          usage_type: "metered",
          meter: INSTANT_EVAL_METER,
          lookup_key: "GROWTH_INSTANT_EVAL_EUR",
        },
      });
      const instantEvalCatalogue: Record<string, string | undefined> = {
        GROWTH_INSTANT_EVAL_USD,
        GROWTH_INSTANT_EVAL_EUR,
      };
      // A re-price under the same keys with another nickname, and a price only named alike.
      await control("/prices", {
        body: {
          id: GROWTH_INSTANT_EVAL_USD_REPRICED,
          currency: "usd",
          unit_amount: 120,
          interval: "month",
          usage_type: "metered",
          meter: INSTANT_EVAL_METER,
          lookup_key: "GROWTH_INSTANT_EVAL_USD",
          nickname: "Instant Evals, renamed in the dashboard",
          metadata: { langwatch_key: "GROWTH_INSTANT_EVAL_USD" },
        },
      });
      await control("/prices", {
        body: {
          id: NICKNAMED_LOOKALIKE,
          currency: "usd",
          unit_amount: 100,
          interval: "month",
          usage_type: "metered",
          meter: INSTANT_EVAL_METER,
          nickname: "GROWTH_INSTANT_EVAL_USD",
        },
      });
      const growth = async ({
        organizationId,
        currency,
        organizationCurrency = currency,
        lines,
      }: {
        organizationId: string;
        currency: "USD" | "EUR";
        /** The organization's own currency field, which may disagree with Stripe's. */
        organizationCurrency?: "USD" | "EUR";
        lines: string[];
      }) => {
        const customer = (await stripe("/customers", { name: organizationId })).id;
        store.organizations.set(organizationId, {
          id: organizationId,
          name: organizationId,
          stripeCustomerId: customer,
          pricingModel: "SEAT_EVENT",
          currency: organizationCurrency,
          selfHostedCustomer: false,
          teamIds: [],
          signupData: {},
        });
        const pending = await subscriptions.createPending({
          organizationId,
          plan: `GROWTH_SEAT_${currency}_MONTHLY`,
        });
        await subscriptions.updateStatus({ id: pending.id, status: "ACTIVE" });
        const session = await stripe("/checkout/sessions", {
          mode: "subscription",
          customer,
          success_url: "http://langwatch.test/settings/subscription",
          ...Object.fromEntries(
            lines.map((price, index) => [`line_items[${index}][price]`, price]),
          ),
          "line_items[0][quantity]": "1",
        });
        await control(`/checkout/${session.id}/complete`, { body: {} });
        return customer;
      };
      // Bought before the Instant Evals price existed, a euro plan, and a paying dollar plan.
      const oldUsd = await growth({
        organizationId: "org-instant-old-usd",
        currency: "USD",
        lines: [GROWTH_SEAT_USD_MONTHLY],
      });
      const eur = await growth({
        organizationId: "org-instant-eur",
        currency: "EUR",
        lines: [GROWTH_SEAT_EUR_MONTHLY],
      });
      const paying = await growth({
        organizationId: "org-instant-paying",
        currency: "USD",
        lines: [GROWTH_SEAT_USD_MONTHLY, GROWTH_INSTANT_EVAL_USD],
      });
      const repriced = await growth({
        organizationId: "org-instant-repriced",
        currency: "USD",
        lines: [GROWTH_SEAT_USD_MONTHLY, GROWTH_INSTANT_EVAL_USD_REPRICED],
      });
      const lookalike = await growth({
        organizationId: "org-instant-lookalike",
        currency: "USD",
        lines: [GROWTH_SEAT_USD_MONTHLY, NICKNAMED_LOOKALIKE],
      });
      // A euro plan with the euro price, and a euro organization whose Stripe plan is in dollars.
      const eurPriced = await growth({
        organizationId: "org-instant-eur-priced",
        currency: "EUR",
        lines: [GROWTH_SEAT_EUR_MONTHLY, GROWTH_INSTANT_EVAL_EUR],
      });
      const disagreeing = await growth({
        organizationId: "org-instant-eur-org-usd-plan",
        currency: "USD",
        organizationCurrency: "EUR",
        lines: [GROWTH_SEAT_USD_MONTHLY, GROWTH_INSTANT_EVAL_USD],
      });
      // The month's Instant Eval spend in the meter's units: 0.30, 0.30, 5.0428, 0.30 and 0.30.
      const spend: Record<string, number> = {
        "org-instant-old-usd": 3_000,
        "org-instant-eur": 3_000,
        "org-instant-paying": 50_428,
        "org-instant-repriced": 3_000,
        "org-instant-lookalike": 3_000,
        "org-instant-eur-priced": 3_000,
        "org-instant-eur-org-usd-plan": 3_000,
      };
      const stripeChannels = composeHttpBillingStripe({
        secretKey: SECRET_KEY,
        nodeEnvironment: "test",
        apiBase: simBase,
      });
      const repositories = MemoryBillingRepositories.create();
      const errors: Error[] = [];
      const handler = ReportUsageForMonthCommandHandler.create({
        organizations: MemoryBillingReportOrganizationRepository.create(store),
        billingCheckpoints: repositories.checkpoints,
        organizationCache: repositories.organizationCache,
        getUsageReportingService: () =>
          createStripeUsageReporting({
            secretKey: SECRET_KEY,
            nodeEnvironment: "test",
            apiBase: simBase,
          }),
        queryInstantEvalSpendTotal: async ({ organizationId }) => ({
          outcome: "counted",
          total: spend[organizationId] ?? 0,
        }),
        isInstantEvalMeterProvisioned: () => true,
        queryPiiRedactionSpendTotal: async () => ({ outcome: "unavailable" }),
        isPiiRedactionMeterProvisioned: () => false,
        subscriptionPriceLine: async ({ stripeCustomerId, prices, billingMonth }) =>
          priceLineOf({
            subscriptions: await stripeChannels.subscriptions.listCustomerSubscriptions({
              customerId: stripeCustomerId,
            }),
            prices: prices.map((priceName) => ({
              priceName,
              priceId: instantEvalCatalogue[priceName],
            })),
            billingMonth,
          }),
        selfDispatch: async () => {},
        errorReporter: new (class extends BillingErrorReporter {
          capture(error: Error): void {
            errors.push(error);
          }
        })(),
        connectedUsageCeiling: async () => null,
      });
      const now = new Date();
      const billingMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
      const instantUsage = async (customer: string) =>
        usageTotals.parse(
          await control(`/usage?customer=${customer}&event_name=langwatch_instant_eval_usd`),
        ).totals;

      for (const organizationId of Object.keys(spend)) {
        await handler.handle({
          tenantId: createTenantId(organizationId),
          aggregateId: organizationId,
          type: BILLING_REPORT_COMMAND_TYPES.REPORT_USAGE_FOR_MONTH,
          data: { organizationId, billingMonth, tenantId: organizationId, occurredAt: Date.now() },
        });
      }

      expect(errors).toEqual([]);
      expect(await instantUsage(oldUsd)).toEqual([]);
      expect(await instantUsage(eur)).toEqual([]);
      expect(await instantUsage(paying)).toEqual([
        expect.objectContaining({ value: 5.0428, events: 1 }),
      ]);
      expect(await instantUsage(repriced)).toEqual([
        expect.objectContaining({ value: 0.3, events: 1 }),
      ]);
      expect(await instantUsage(lookalike)).toEqual([]);
      expect(await instantUsage(eurPriced)).toEqual([
        expect.objectContaining({ value: 0.3, events: 1 }),
      ]);
      const [eurSubscription] = await stripeChannels.subscriptions.listCustomerSubscriptions({
        customerId: eurPriced,
      });
      expect(eurSubscription?.items).toContainEqual(
        expect.objectContaining({ priceId: GROWTH_INSTANT_EVAL_EUR, unitAmount: 85 }),
      );
      expect(await instantUsage(disagreeing)).toEqual([
        expect.objectContaining({ value: 0.3, events: 1 }),
      ]);
    }, 30_000);

    /** @scenario "Two paid seat checkouts keep one plan" */
    it("cancels and refunds a second paid seat checkout at the provider, keeping the first plan", async () => {
      const organizationId = "org-second-checkout";
      const customer = (await stripe("/customers", { name: organizationId })).id;
      store.organizations.set(organizationId, {
        id: organizationId,
        name: organizationId,
        stripeCustomerId: customer,
        pricingModel: "SEAT_EVENT",
        currency: "USD",
        selfHostedCustomer: false,
        teamIds: [],
        signupData: {},
      });
      const live = await subscriptions.createPending({
        organizationId,
        plan: "GROWTH_SEAT_USD_MONTHLY",
      });
      await subscriptions.updateStatus({ id: live.id, status: "ACTIVE" });
      await subscriptions.linkStripeId({ id: live.id, stripeSubscriptionId: "sub_first_plan" });
      const second = await subscriptions.createPending({
        organizationId,
        plan: "GROWTH_SEAT_USD_MONTHLY",
      });
      const session = await stripe("/checkout/sessions", {
        mode: "subscription",
        customer,
        success_url: "http://langwatch.test/settings/subscription",
        client_reference_id: `subscription_setup_${second.id}`,
        "line_items[0][price]": GROWTH_SEAT_USD_MONTHLY,
        "line_items[0][quantity]": "1",
      });
      const paid = z
        .looseObject({ subscription: z.string() })
        .parse(await control(`/checkout/${session.id}/complete`, { body: {} }));

      expect(await deliver([await checkoutCompleted(customer)])).toEqual([200]);

      const atProvider = z.looseObject({ status: z.string() }).parse(
        await fetch(`${simBase}/v1/subscriptions/${paid.subscription}`, {
          headers: { authorization: `Bearer ${SECRET_KEY}` },
        }).then((answer) => answer.json()),
      );
      expect(atProvider.status).toBe("canceled");
      const { refunds } = z
        .object({ refunds: z.array(z.looseObject({ status: z.string(), amount: z.number() })) })
        .parse(await control("/refunds"));
      expect(refunds).toEqual([expect.objectContaining({ status: "succeeded" })]);
      expect(refunds[0]?.amount).toBeGreaterThan(0);
      const rows = store.subscriptions.filter((row) => row.organizationId === organizationId);
      expect(rows.filter((row) => row.status === "ACTIVE").map((row) => row.id)).toEqual([live.id]);
      expect(rows.find((row) => row.id === second.id)).toMatchObject({
        status: "CANCELLED",
        stripeSubscriptionId: paid.subscription,
      });
    }, 30_000);

    /** @scenario "An unpaid seat invoice never takes the period's usage" */
    it("bills a seat on its own invoice and leaves the period's usage to the renewal", async () => {
      const organizationId = "org-seat-unpaid";
      const customer = (await stripe("/customers", { name: organizationId })).id;
      store.organizations.set(organizationId, {
        id: organizationId,
        name: organizationId,
        stripeCustomerId: customer,
        pricingModel: "SEAT_EVENT",
        currency: "USD",
        selfHostedCustomer: false,
        teamIds: [],
        signupData: {},
      });
      const session = await stripe("/checkout/sessions", {
        mode: "subscription",
        customer,
        success_url: "http://langwatch.test/settings/subscription",
        "line_items[0][price]": GROWTH_SEAT_USD_MONTHLY,
        "line_items[0][quantity]": "2",
        "line_items[1][price]": GROWTH_EVENTS_USD_MONTHLY,
      });
      const paid = z
        .looseObject({ subscription: z.string() })
        .parse(await control(`/checkout/${session.id}/complete`, { body: {} }));
      const row = await subscriptions.createPending({
        organizationId,
        plan: "GROWTH_SEAT_USD_MONTHLY",
      });
      await subscriptions.linkStripeId({ id: row.id, stripeSubscriptionId: paid.subscription });
      await subscriptions.updateStatus({ id: row.id, status: "ACTIVE" });
      const stored = store.subscriptions.find((each) => each.id === row.id);
      if (stored) Object.assign(stored, { maxMembers: 2 });
      const metered = await fetch(`${simBase}/v1/billing/meter_events`, {
        method: "POST",
        headers: { authorization: `Bearer ${SECRET_KEY}` },
        body: new URLSearchParams({
          event_name: "langwatch_billable_events",
          "payload[stripe_customer_id]": customer,
          "payload[value]": "1500",
          identifier: "seat-unpaid-usage",
        }),
      });
      expect(metered.ok).toBe(true);
      await control("/payment-failures", { body: { customer, kind: "requires_action" } });

      const purchase = await app.addFullSeat({
        organizationId,
        baseUrl: "http://langwatch.test",
        successPath: "/settings/members",
        customerEmail: null,
      });

      expect(purchase).toMatchObject({ status: "payment_required", payment: { kind: "invoice" } });
      const invoiceId =
        purchase.status === "payment_required" && purchase.payment.kind === "invoice"
          ? purchase.payment.invoiceId
          : "";
      const read = async (path: string) =>
        fetch(`${simBase}/v1${path}`, { headers: { authorization: `Bearer ${SECRET_KEY}` } }).then(
          (answer) => answer.json(),
        );
      const seatInvoice = z
        .looseObject({
          status: z.string(),
          lines: z.object({ data: z.array(z.looseObject({ type: z.string() })) }),
        })
        .parse(await read(`/invoices/${invoiceId}`));
      expect(seatInvoice.status).toBe("open");
      expect(seatInvoice.lines.data.map((line) => line.type)).toEqual(["invoiceitem"]);
      const lineQuantity = z.object({
        pending_update: z.unknown(),
        items: z.object({
          data: z.array(
            z.object({ price: z.object({ id: z.string() }), quantity: z.number().nullish() }),
          ),
        }),
      });
      const seatLine = async () => {
        const sub = lineQuantity.parse(await read(`/subscriptions/${paid.subscription}`));
        return {
          pending: sub.pending_update ?? null,
          seats: sub.items.data.find((item) => item.price.id === GROWTH_SEAT_USD_MONTHLY)?.quantity,
        };
      };
      expect(await seatLine()).toEqual({ pending: null, seats: 2 });

      // Left unpaid past Stripe's 23h pending lifetime, then voided as billing voids a lapsed one.
      await control("/clock/advance", { body: { seconds: 24 * 60 * 60 } });
      await stripe(`/invoices/${invoiceId}/void`, {});
      expect(
        await app.settleSeatPayment({
          organizationId,
          payment: { kind: "invoice", invoiceId, seats: 3 },
        }),
      ).toEqual({ status: "failed" });
      expect(await seatLine()).toEqual({ pending: null, seats: 2 });

      await control("/clock/advance", { body: { seconds: 31 * 24 * 60 * 60 } });
      const renewals = z
        .object({
          data: z.array(
            z.looseObject({
              billing_reason: z.string(),
              lines: z.object({
                data: z.array(
                  z.looseObject({ price: z.object({ id: z.string() }), quantity: z.number() }),
                ),
              }),
            }),
          ),
        })
        .parse(await read(`/invoices?subscription=${paid.subscription}&limit=10`));
      const renewal = renewals.data.find(
        (invoice) => invoice.billing_reason === "subscription_cycle",
      );
      expect(
        renewal?.lines.data.find((line) => line.price.id === GROWTH_EVENTS_USD_MONTHLY)?.quantity,
      ).toBe(1500);
    }, 30_000);

    /** A seat-event organization on a two-seat Stripe plan whose next seat charge needs 3DS. */
    async function twoSeatPlanNeedingTheCustomer(organizationId: string) {
      const customer = (await stripe("/customers", { name: organizationId })).id;
      store.organizations.set(organizationId, {
        id: organizationId,
        name: organizationId,
        stripeCustomerId: customer,
        pricingModel: "SEAT_EVENT",
        currency: "USD",
        selfHostedCustomer: false,
        teamIds: [],
        signupData: {},
      });
      const session = await stripe("/checkout/sessions", {
        mode: "subscription",
        customer,
        success_url: "http://langwatch.test/settings/subscription",
        "line_items[0][price]": GROWTH_SEAT_USD_MONTHLY,
        "line_items[0][quantity]": "2",
      });
      const paid = z
        .looseObject({ subscription: z.string() })
        .parse(await control(`/checkout/${session.id}/complete`, { body: {} }));
      const row = await subscriptions.createPending({
        organizationId,
        plan: "GROWTH_SEAT_USD_MONTHLY",
      });
      await subscriptions.linkStripeId({ id: row.id, stripeSubscriptionId: paid.subscription });
      await subscriptions.updateStatus({ id: row.id, status: "ACTIVE" });
      const stored = store.subscriptions.find((each) => each.id === row.id);
      if (stored) Object.assign(stored, { maxMembers: 2 });
      await control("/payment-failures", { body: { customer, kind: "requires_action" } });
      const purchase = await app.addFullSeat({
        organizationId,
        baseUrl: "http://langwatch.test",
        successPath: "/settings/members",
        customerEmail: null,
      });
      if (purchase.status !== "payment_required" || purchase.payment.kind !== "invoice") {
        throw new Error(`expected a seat invoice to pay, got ${purchase.status}`);
      }
      const { payment } = purchase;
      const read = async (path: string) =>
        fetch(`${simBase}/v1${path}`, { headers: { authorization: `Bearer ${SECRET_KEY}` } }).then(
          (answer) => answer.json(),
        );
      const seatLine = async () => {
        const sub = z
          .object({
            items: z.object({
              data: z.array(
                z.object({ price: z.object({ id: z.string() }), quantity: z.number().nullish() }),
              ),
            }),
          })
          .parse(await read(`/subscriptions/${paid.subscription}`));
        return sub.items.data.find((item) => item.price.id === GROWTH_SEAT_USD_MONTHLY)?.quantity;
      };
      const invoiceStatus = async () =>
        z.looseObject({ status: z.string() }).parse(await read(`/invoices/${payment.invoiceId}`))
          .status;
      return { customer, rowId: row.id, payment, seatLine, invoiceStatus };
    }

    /** @scenario "A paid seat invoice raises the seat line with no tab and no waiting change" */
    it("raises the seat line exactly once from the paid callback alone", async () => {
      const organizationId = "org-seat-paid-no-tab";
      const { customer, rowId, payment, seatLine } =
        await twoSeatPlanNeedingTheCustomer(organizationId);
      expect(await seatLine()).toBe(2);

      // The customer pays on the hosted page; no tab, role change or approval ever asks again.
      const paidOnPage = await fetch(`${simBase}/invoice/${payment.invoiceId}`, {
        method: "POST",
        redirect: "manual",
      });
      expect(paidOnPage.status).toBe(303);
      const forTheInvoice = (await eventsOf(customer)).filter(
        (event) => event.data.object.id === payment.invoiceId,
      );
      expect(forTheInvoice.map((event) => event.type)).toContain("invoice.paid");

      const statuses = await deliver(forTheInvoice.map((event) => event.id));
      expect(statuses.every((status) => status === 200)).toBe(true);
      expect(await seatLine()).toBe(3);
      expect(store.subscriptions.find((each) => each.id === rowId)?.maxMembers).toBe(3);

      // Stripe delivering it again, then a late return, raise nothing more.
      expect(await deliver(forTheInvoice.map((event) => event.id))).toEqual(statuses);
      expect(await app.settleSeatPayment({ organizationId, payment })).toEqual({ status: "paid" });
      expect(await seatLine()).toBe(3);
    }, 30_000);

    /** @scenario "An open seat invoice past its lifetime is voided by the schedule" */
    /** @scenario "A seat invoice voided by the schedule answers over and adds no seat" */
    it("voids an open seat invoice past its lifetime, and its late return adds no seat", async () => {
      const organizationId = "org-seat-lapsed";
      const { payment, seatLine, invoiceStatus } =
        await twoSeatPlanNeedingTheCustomer(organizationId);

      await app.voidLapsedSeatInvoices();
      expect(await invoiceStatus()).toBe("open");

      const { now } = z.object({ now: z.number() }).parse(await control("/status"));
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime((now + SEAT_INVOICE_LIFETIME_SECONDS + 60) * 1000);
        expect(await app.voidLapsedSeatInvoices()).toMatchObject({ failed: 0 });
      } finally {
        vi.useRealTimers();
      }

      expect(await invoiceStatus()).toBe("void");
      expect(await app.settleSeatPayment({ organizationId, payment })).toEqual({
        status: "failed",
      });
      expect(await seatLine()).toBe(2);
    }, 30_000);

    /** A free organisation with a Stripe customer and no subscription. */
    async function freeOrganization(name: string) {
      const customer = (await stripe("/customers", { name })).id;
      store.organizations.set(name, {
        id: name,
        name,
        stripeCustomerId: customer,
        pricingModel: null,
        currency: null,
        selfHostedCustomer: false,
        teamIds: [],
        signupData: {},
      });
      return { customer, organizationId: name };
    }

    /** The held events of one type that name the payment intent, oldest first. */
    async function eventsFor(type: string, paymentIntent: string) {
      const { events } = eventList.parse(await control(`/events?type=${type}`));
      return events
        .map(({ event }) => event)
        .filter((event) => event.data.object.payment_intent === paymentIntent);
    }

    /** Buys credits through billing, pays the one-off checkout, and names what it made. */
    async function paidCredits(organizationId: string, amountUsd: number) {
      const { url } = await app.buyCredits({ organizationId, amountUsd, customerEmail: null });
      // paymentsim answers its page under its own public address, which no test sets.
      const checkoutSessionId = url.split("/").at(-1) ?? "";
      await control(`/checkout/${checkoutSessionId}/complete`, { body: {} });
      const session = z
        .looseObject({
          payment_intent: z.string(),
          invoice: z.string(),
          amount_subtotal: z.number(),
        })
        .parse(
          await fetch(`${simBase}/v1/checkout/sessions/${checkoutSessionId}`, {
            headers: { authorization: `Bearer ${SECRET_KEY}` },
          }).then((answer) => answer.json()),
        );
      const [completed] = await eventsFor("checkout.session.completed", session.payment_intent);
      if (!completed) throw new Error(`no checkout.session.completed for ${checkoutSessionId}`);
      return { checkoutSessionId, completed: completed.id, ...session };
    }

    /** @scenario "An owner buys credits through a one-off checkout" */
    it("opens a one-off checkout for $25 that leaves a paid invoice as the receipt", async () => {
      const { customer, organizationId } = await freeOrganization("org-credits-buy");

      const { invoice, amount_subtotal } = await paidCredits(organizationId, 25);

      expect(amount_subtotal).toBe(2500);
      const receipts = await app.listInvoices({ organizationId });
      expect(receipts).toMatchObject([{ id: invoice, status: "paid", currency: "usd" }]);
      expect((await eventsOf(customer, "checkout.session.completed")).length).toBe(1);
    }, 30_000);

    /** @scenario "The paid checkout webhook records one purchase" */
    it("records one purchase for the organisation with its amount and charge", async () => {
      const { organizationId } = await freeOrganization("org-credits-paid");
      const { completed, checkoutSessionId, payment_intent } = await paidCredits(
        organizationId,
        10,
      );

      expect(await deliver([completed])).toEqual([200]);

      expect(await creditPurchases.findByOrganization({ organizationId })).toMatchObject([
        {
          amountUsdCents: 1000,
          chargedAmountMinor: 1000,
          chargedCurrency: "USD",
          stripeCheckoutSessionId: checkoutSessionId,
          stripePaymentIntentId: payment_intent,
          state: "paid",
        },
      ]);
    }, 30_000);

    /** @scenario "A replayed webhook records nothing new" */
    it("keeps one purchase when the same paid checkout is delivered again", async () => {
      const { organizationId } = await freeOrganization("org-credits-replay");
      const { completed } = await paidCredits(organizationId, 10);
      expect(await deliver([completed])).toEqual([200]);

      expect(await deliver([completed, completed])).toEqual([200, 200]);

      expect(await creditPurchases.findByOrganization({ organizationId })).toHaveLength(1);
    }, 30_000);

    it("stops a disputed purchase and restores it once the dispute is won", async () => {
      const { organizationId } = await freeOrganization("org-credits-dispute");
      const { completed, payment_intent } = await paidCredits(organizationId, 10);
      expect(await deliver([completed])).toEqual([200]);

      const dispute = stripeObject.parse(
        await control(`/charges/${payment_intent}/dispute`, { body: {} }),
      );
      const created = await eventsFor("charge.dispute.created", payment_intent);
      expect(await deliver(created.map((event) => event.id))).toEqual([200]);
      expect(await creditPurchases.findByOrganization({ organizationId })).toMatchObject([
        { state: "disputed" },
      ]);

      await control(`/disputes/${dispute.id}/close`, { body: { status: "won" } });
      const closed = await eventsFor("charge.dispute.closed", payment_intent);
      expect(await deliver(closed.map((event) => event.id))).toEqual([200]);
      const [purchase] = await creditPurchases.findByOrganization({ organizationId });
      expect(purchase?.state).toBe("kept");
      expect(purchase?.keptAt).not.toBeNull();
    }, 30_000);

    /** @scenario "A second chargeback after a won dispute stops the purchase again on paymentsim" */
    it("stops the purchase again when the same payment is disputed after a won dispute", async () => {
      const { organizationId } = await freeOrganization("org-credits-second-dispute");
      const { completed, payment_intent } = await paidCredits(organizationId, 10);
      expect(await deliver([completed])).toEqual([200]);
      const first = stripeObject.parse(
        await control(`/charges/${payment_intent}/dispute`, { body: {} }),
      );
      await control(`/disputes/${first.id}/close`, { body: { status: "won" } });
      const firstEvents = [
        ...(await eventsFor("charge.dispute.created", payment_intent)),
        ...(await eventsFor("charge.dispute.closed", payment_intent)),
      ].map((event) => event.id);
      expect(await deliver(firstEvents)).toEqual([200, 200]);

      const second = stripeObject.parse(
        await control(`/charges/${payment_intent}/dispute`, { body: {} }),
      );
      expect(second.id).not.toBe(first.id);
      const opened = (await eventsFor("charge.dispute.created", payment_intent))
        .map((event) => event.id)
        .filter((id) => !firstEvents.includes(id));
      expect(await deliver([...opened, ...firstEvents])).toEqual([200, 200, 200]);

      const [purchase] = await creditPurchases.findByOrganization({ organizationId });
      expect(purchase?.state).toBe("disputed");
      expect(purchase?.disputes.map(({ keptAt }) => keptAt === null)).toEqual([false, true]);
    }, 30_000);

    /** @scenario "A refund delivered before the paid checkout still stops the purchase on paymentsim" */
    it("records a purchase refunded before its checkout landed as refunded", async () => {
      const { organizationId } = await freeOrganization("org-credits-refund-first");
      const { completed, payment_intent } = await paidCredits(organizationId, 10);
      await control(`/charges/${payment_intent}/refund`, { body: {} });
      const refunded = await eventsFor("charge.refunded", payment_intent);

      expect(await deliver(refunded.map((event) => event.id))).toEqual([200]);
      expect(await deliver([completed])).toEqual([200]);

      expect(await creditPurchases.findByOrganization({ organizationId })).toMatchObject([
        { state: "refunded_by_stripe" },
      ]);
    }, 30_000);

    it("keeps paying through an inquiry that closes without a chargeback", async () => {
      const { organizationId } = await freeOrganization("org-credits-inquiry");
      const { completed, payment_intent } = await paidCredits(organizationId, 10);
      expect(await deliver([completed])).toEqual([200]);

      const inquiry = stripeObject.parse(
        await control(`/charges/${payment_intent}/dispute`, { body: { inquiry: true } }),
      );
      await control(`/disputes/${inquiry.id}/close`, { body: { status: "warning_closed" } });
      const events = [
        ...(await eventsFor("charge.dispute.created", payment_intent)),
        ...(await eventsFor("charge.dispute.closed", payment_intent)),
      ];

      expect(await deliver(events.map((event) => event.id))).toEqual([200, 200]);
      expect(await creditPurchases.findByOrganization({ organizationId })).toMatchObject([
        { state: "paid", disputedAt: null },
      ]);
    }, 30_000);

    /** @scenario "A failed renewal payment is recorded" */
    it("records the declined renewal on the subscription", async () => {
      const { customer, organizationId } = await pendingCheckout("org-renewal-declined");
      expect(await deliver([await checkoutCompleted(customer)])).toEqual([200]);
      await control("/payment-failures", { body: { customer } });

      // Last: the clock is shared, and moving it renews every subscription paymentsim holds.
      await control("/clock/advance", { body: { seconds: 32 * 24 * 60 * 60 } });
      const failed = await eventsOf(customer, "invoice.payment_failed");
      expect(failed).toHaveLength(1);
      expect(await deliver(failed.map((event) => event.id))).toEqual([200]);

      const recorded = await subscriptions.findLastNonCancelled(organizationId);
      expect(recorded?.lastPaymentFailedDate).not.toBeNull();
    }, 30_000);

    /** Auto top-up on over paymentsim: a Dutch card saved by a $25 checkout, balance at $4. */
    async function autoTopUpOn({ organizationId }: { organizationId: string }) {
      const { invoices, payments } = composeHttpBillingStripe({
        secretKey: SECRET_KEY,
        nodeEnvironment: "test",
        apiBase: simBase,
      });
      const customer = (await stripe("/customers", { name: organizationId })).id;
      const session = await stripe("/checkout/sessions", {
        mode: "payment",
        customer,
        success_url: "http://langwatch.test/settings/subscription",
        "line_items[0][price_data][currency]": "usd",
        "line_items[0][price_data][unit_amount]": "2500",
        "line_items[0][price_data][product_data][name]": "LangWatch credits",
        "line_items[0][quantity]": "1",
        "payment_intent_data[setup_future_usage]": "off_session",
        "payment_method_types[0]": "card",
        "automatic_tax[enabled]": "true",
        "customer_update[address]": "auto",
      });
      await control(`/checkout/${session.id}/complete`, { body: { country: "NL" } });
      const paid = z.object({ payment_intent: z.string() }).parse(
        await fetch(`${simBase}/v1/checkout/sessions/${session.id}`, {
          headers: { authorization: `Bearer ${SECRET_KEY}` },
        }).then((answer) => answer.json()),
      );
      const recorded: AutoTopUpRecordInput[] = [];
      const topUpStore = MemoryBillingStore.create();
      const service = CreditAutoTopUpService.create({
        agreements: MemoryCreditAutoTopUpRepository.create(topUpStore),
        released: async () => true,
        balance: async () => ({ balanceNanoUsd: 4 * 1_000_000_000 }),
        invoices,
        payments,
        recordTopUp: async (input) => {
          recorded.push(input);
          return { reversal: "none" as const, purchasedAt: nowInstant() };
        },
        mail: async () => {},
        publicBaseUrl: "http://langwatch.test",
      });
      await service.agreementPaid({
        checkout: {
          purpose: "langwatch_credits",
          organizationId,
          amountUsdCents: 2500,
          chargedAmountMinor: 2500,
          chargedCurrency: "USD",
          returnTo: "billing",
          purchasedByUserId: "user_ana",
          autoTopUpThresholdUsdCents: 500,
          autoTopUpMonthlyLimitUsdCents: 10_000,
          autoTopUpTermsVersion: AUTO_TOP_UP_TERMS_VERSION,
        },
        checkoutSessionId: session.id,
        paymentIntentId: paid.payment_intent,
        customerId: customer,
        agreedAt: nowInstant(),
        shownTerms: null,
      });

      return { service, customer, recorded, topUpStore };
    }

    /** @scenario "A top-up invoice adds tax on top and grants the pre-tax amount" */
    it("charges an auto top-up of $25 plus Dutch tax on a paid invoice and records $25 of credit", async () => {
      const organizationId = "org_auto_top_up";
      const { service, recorded } = await autoTopUpOn({ organizationId });

      await service.check({ organizationId });

      expect(recorded).toEqual([
        expect.objectContaining({ organizationId, amountUsdCents: 2500, chargedAmountMinor: 2500 }),
      ]);
      const invoice = z
        .object({
          status: z.string(),
          collection_method: z.string(),
          subtotal: z.number(),
          tax: z.number(),
          total: z.number(),
          automatic_tax: z.object({ enabled: z.boolean() }),
        })
        .parse(
          await fetch(`${simBase}/v1/invoices/${recorded[0]?.stripeInvoiceId ?? ""}`, {
            headers: { authorization: `Bearer ${SECRET_KEY}` },
          }).then((answer) => answer.json()),
        );
      expect(invoice).toEqual({
        status: "paid",
        collection_method: "charge_automatically",
        subtotal: 2500,
        tax: 525,
        total: 3025,
        automatic_tax: { enabled: true },
      });
    }, 30_000);

    /** @scenario "A top-up that cannot be charged as agreed turns auto top-up off without trying the card" */
    it("voids a top-up Stripe would add a balance owed to, without trying the card", async () => {
      const organizationId = "org_auto_top_up_balance";
      const { service, customer, recorded, topUpStore } = await autoTopUpOn({ organizationId });
      await stripe(`/customers/${customer}`, { balance: "700" });

      await service.check({ organizationId });

      expect(recorded).toEqual([]);
      const [attempt] = topUpStore.autoTopUpAttempts;
      expect(attempt).toMatchObject({ status: "declined", failureCode: "customer_balance_debit" });
      const invoice = z
        .object({ status: z.string(), amount_paid: z.number(), attempted: z.boolean() })
        .parse(
          await fetch(`${simBase}/v1/invoices/${attempt?.stripeInvoiceId ?? ""}`, {
            headers: { authorization: `Bearer ${SECRET_KEY}` },
          }).then((answer) => answer.json()),
        );
      expect(invoice).toEqual({ status: "void", amount_paid: 0, attempted: false });
      expect(topUpStore.autoTopUpAgreements[0]).toMatchObject({
        status: "ended",
        endReason: "not_chargeable",
      });
      const owed = z.object({ balance: z.number() }).parse(
        await fetch(`${simBase}/v1/customers/${customer}`, {
          headers: { authorization: `Bearer ${SECRET_KEY}` },
        }).then((answer) => answer.json()),
      );
      expect(owed.balance).toBe(700);
    }, 30_000);
  },
);
