/**
 * Only credit-paid spend queues an auto top-up check, one per organisation (ADR-253 decision 5).
 * @see enterprise/modules/billing/specs/credits-auto-top-up.feature
 */
import { PII_REDACTION_REQUEST_TYPE } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import {
  createTenantId,
  type Event,
  type EventingCommandSender,
  type EventSubscriberDefinition,
} from "@langwatch/eventing";
import { GATEWAY_SPEND_CONFIRMED_EVENT_TYPE } from "@langwatch/gateway-contract";
import {
  INSTANT_EVAL_REQUEST_TYPE,
  LANGWATCH_MODELS_REQUEST_TYPE,
} from "@langwatch/instant-eval-judge-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  buildCreditAutoTopUpPipeline,
  CheckAutoTopUpCommandHandler,
  type CheckAutoTopUpCommandData,
  CREDIT_AUTO_TOP_UP_PIPELINE_NAME,
  CREDIT_AUTO_TOP_UP_SPEND_SUBSCRIBER_NAME,
} from "../credit-auto-top-up.pipeline.ts";

const LANE = `${CREDIT_AUTO_TOP_UP_PIPELINE_NAME}.${CREDIT_AUTO_TOP_UP_SPEND_SUBSCRIBER_NAME}`;

function pipeline({ checkFails = false }: { checkFails?: boolean } = {}) {
  const sent: CheckAutoTopUpCommandData[] = [];
  const checked: string[] = [];
  const sender = createApiFixture<EventingCommandSender<CheckAutoTopUpCommandData>>({
    send: async (data) => {
      sent.push(data);
    },
  });
  const definition = buildCreditAutoTopUpPipeline({
    check: async ({ organizationId }) => {
      if (checkFails) throw new Error("agreements unreadable");
      checked.push(organizationId);
    },
    sweep: async () => ({ voided: 0, driven: 0, mailed: 0, failed: 0 }),
    send: () => sender,
    deleteDispatchedBefore: async () => 0,
  });
  const subscribers: EventSubscriberDefinition<Event>[] = [];
  const registry = createApiFixture<
    Parameters<NonNullable<typeof definition.globalProjections>[number]["register"]>[0]
  >({ registerEventSubscriber: (subscriber) => void subscribers.push(subscriber) });
  for (const projection of definition.globalProjections ?? []) projection.register(registry);
  const subscriber = subscribers.find(({ name }) => name === LANE);
  const handler = definition.commands[0]?.open<unknown>((command) => command.createHandler());
  return { sent, checked, subscriber, handler, definition };
}

function spend({
  requestType,
  organizationId = "org_acme",
  costNanoUsd = 1_000_000,
}: {
  requestType: string;
  organizationId?: string;
  costNanoUsd?: number;
}): Event {
  return {
    id: `evt_${requestType}`,
    aggregateId: "gwreq_1",
    aggregateType: "gateway_spend",
    tenantId: createTenantId("project_1"),
    createdAt: 1,
    occurredAt: 1,
    type: GATEWAY_SPEND_CONFIRMED_EVENT_TYPE,
    version: "2026-01-01",
    data: {
      gateway_request_id: "gwreq_1",
      occurred_at: 1,
      tenantId: "project_1",
      organization_id: organizationId,
      request_type: requestType,
      cost_nano_usd: costNanoUsd,
      usage: {},
    },
  };
}

describe("auto top-up's spend subscriber", () => {
  /** @scenario "Only credit-paid spend queues a check" */
  it("queues a check for a Strict check and a LangWatch model call, and none for Instant Evals", async () => {
    const { sent, subscriber } = pipeline();
    if (!subscriber) throw new Error(`no subscriber on ${LANE}`);
    const receive = (event: Event) =>
      subscriber.handle(event, { tenantId: event.tenantId, aggregateId: event.aggregateId });

    await receive(spend({ requestType: PII_REDACTION_REQUEST_TYPE }));
    await receive(spend({ requestType: LANGWATCH_MODELS_REQUEST_TYPE }));
    await receive(spend({ requestType: INSTANT_EVAL_REQUEST_TYPE }));
    await receive(spend({ requestType: PII_REDACTION_REQUEST_TYPE, organizationId: "" }));

    expect(sent).toEqual([
      { organizationId: "org_acme", tenantId: "org_acme", occurredAt: 1 },
      { organizationId: "org_acme", tenantId: "org_acme", occurredAt: 1 },
    ]);
  });

  it("runs the organisation's check from the queued command", async () => {
    const { checked, handler } = pipeline();
    if (!(handler instanceof CheckAutoTopUpCommandHandler)) throw new Error("no check handler");

    await handler.handle(
      createApiFixture<Parameters<CheckAutoTopUpCommandHandler["handle"]>[0]>({
        data: { organizationId: "org_acme", tenantId: "org_acme", occurredAt: 1 },
      }),
    );

    expect(checked).toEqual(["org_acme"]);
  });

  /** @scenario "A check that fails before charging is retried" */
  it("throws a failed check, so the queue retries it instead of dropping it", async () => {
    const { handler } = pipeline({ checkFails: true });
    if (!(handler instanceof CheckAutoTopUpCommandHandler)) throw new Error("no check handler");

    await expect(
      handler.handle(
        createApiFixture<Parameters<CheckAutoTopUpCommandHandler["handle"]>[0]>({
          data: { organizationId: "org_acme", tenantId: "org_acme", occurredAt: 1 },
        }),
      ),
    ).rejects.toThrow("agreements unreadable");
  });

  /** @scenario "Spend that debits no credit queues no check" */
  it("queues no check for a model call that cost nothing and used nothing", async () => {
    const { sent, subscriber } = pipeline();
    if (!subscriber) throw new Error(`no subscriber on ${LANE}`);
    const event = spend({ requestType: LANGWATCH_MODELS_REQUEST_TYPE, costNanoUsd: 0 });

    await subscriber.handle(event, { tenantId: event.tenantId, aggregateId: event.aggregateId });

    expect(sent).toEqual([]);
  });

  /** @scenario "Spend in a later five-second window queues a check of its own" */
  it("joins spend within one five-second window and gives the next window its own check", () => {
    const { definition } = pipeline();
    const ids = definition.commands[0]?.open((command) =>
      [5_000, 9_999, 10_000].map((occurredAt) => {
        const parsed = command.handlerClass.schema.validate({
          organizationId: "org_acme",
          tenantId: "org_acme",
          occurredAt,
        });
        if (!parsed.success) throw new Error("check payload refused");
        const deduplication = command.options?.deduplication;
        if (typeof deduplication !== "object") throw new Error("no keyed deduplication");
        return deduplication.makeId(parsed.data);
      }),
    );

    expect(ids?.[0]).toBe(ids?.[1]);
    expect(ids?.[2]).not.toBe(ids?.[1]);
  });
});
