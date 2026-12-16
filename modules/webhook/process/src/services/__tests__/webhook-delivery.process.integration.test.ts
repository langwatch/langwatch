// SPDX-License-Identifier: Apache-2.0

/**
 * @vitest-environment node
 *
 * The delivery process manager end to end against real Postgres: spend
 * pipeline events consumed through the transactional inbox, the deliver
 * fan-out committing per-endpoint send messages, and the send executor
 * recording the receiver's answers. The last hop is the injected
 * `dispatch` port; the definition under test is the EXACT one the worker
 * mounts, built through the pipeline's own applier.
 *
 * Ported from platform/app/ee/webhooks/__tests__/webhookDelivery.process.integration.test.ts.
 */

import { randomBytes } from "node:crypto";

import {
  buildIntentHandlers,
  buildProcessDefinition,
  buildProcessManager,
  InMemoryProcessStore,
  OutboxDispatcherService,
  ProcessManagerService,
  type JsonValue,
  type ProcessDefinition,
  type ProcessEventEnvelope,
} from "@langwatch/eventing";
import {
  GATEWAY_SPEND_ADMITTED_EVENT_TYPE,
  GATEWAY_SPEND_CONFIRMED_EVENT_TYPE,
  GATEWAY_SPEND_FAILED_EVENT_TYPE,
  GATEWAY_SPEND_SETTLED_EVENT_TYPE,
} from "@langwatch/gateway-contract";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { WEBHOOK_SPEND_DELIVERY_REQUESTED_EVENT_TYPE } from "@langwatch/webhook-contract";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { ErasedTraces } from "../../__tests__/fixtures/erased-traces.fixture.ts";
import { WebhookModule, type WebhookId, type WebhookSecret } from "../../app/webhook.app.ts";
import { PrismaWebhookEndpointRepository } from "../../repositories/prisma/prisma.webhook-endpoint.repository.ts";
import type { WebhookEndpointRepository } from "../../repositories/webhook-endpoint.repository.ts";
import {
  WEBHOOK_DELIVERY_PROCESS_NAME,
  type WebhookDeliveryState,
} from "../../rules/webhook-delivery-contract.rules.ts";
import {
  WebhookDeliveryService,
  type WebhookDeliveryProcessDeps,
} from "../webhook-delivery.service.ts";
import { WebhookEndpointStreamService } from "../webhook-endpoint-stream.service.ts";
import { WebhookHealthService } from "../webhook-health.service.ts";

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createLogger("webhook-test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;
const prisma = connection?.client as PrismaClient;

const ids: WebhookId = {
  newEndpointId: () => `whep_${randomBytes(6).toString("hex")}`,
};
const secrets: WebhookSecret = {
  encrypt: (value: string) => `enc:${value}`,
  decrypt: (value: string) => value.replace(/^enc:/, ""),
};

const ns = `webhook-pm-${randomBytes(4).toString("hex")}`;
const T0 = Date.UTC(2026, 6, 20, 12, 0, 0);
/** The prices the ingest seam stamped on the outcome events. The delivery
 *  path copies them into the envelope; it never prices anything itself. */
const CONFIRMED_COST_NANO_USD = 4_262_500;
const FAILED_COST_NANO_USD = 1_086_250;

let organizationId: string;
let teamId: string;
let projectId: string;
let endpointId: string;

let endpoints: WebhookEndpointRepository;
let store: InMemoryProcessStore;
let service: ProcessManagerService<WebhookDeliveryState>;
let dispatcher: OutboxDispatcherService;
let deps: WebhookDeliveryProcessDeps;
let clock: number;

type DispatchInput = Parameters<WebhookDeliveryProcessDeps["dispatch"]>[0];
const dispatchMock = vi.fn<WebhookDeliveryProcessDeps["dispatch"]>();

function buildDefinition(d: WebhookDeliveryProcessDeps) {
  return buildProcessDefinition(
    buildProcessManager({
      name: WEBHOOK_DELIVERY_PROCESS_NAME,
      applier: WebhookDeliveryService.create(d).processManager(),
    }).config,
  ) as ProcessDefinition<WebhookDeliveryState>;
}

function envelopeFor({
  requestId,
  eventType,
  data,
  occurredAt,
  inProject,
}: {
  requestId: string;
  eventType: string;
  data: { [key: string]: JsonValue };
  occurredAt: number;
  inProject?: string;
}): ProcessEventEnvelope {
  const tenant = inProject ?? projectId;
  const sourceEventId = `${eventType}:${requestId}`;
  return {
    eventId: sourceEventId,
    eventType: WEBHOOK_SPEND_DELIVERY_REQUESTED_EVENT_TYPE,
    occurredAt,
    tenantId: tenant,
    projectId: tenant,
    processKey: requestId,
    payload: {
      sourceEventId,
      tenantId: tenant,
      spend: { type: eventType, data },
    },
  };
}

function admittedEnvelope(requestId: string, inProject?: string): ProcessEventEnvelope {
  return envelopeFor({
    requestId,
    inProject,
    eventType: GATEWAY_SPEND_ADMITTED_EVENT_TYPE,
    occurredAt: T0,
    data: {
      gateway_request_id: requestId,
      occurred_at: T0,
      organization_id: organizationId,
      tenantId: inProject ?? projectId,
      virtual_key_id: "vk-test",
      principal_user_id: "",
      end_user_id: "end-user-1",
      model: "openai/gpt-5",
      model_provider_id: "provider-1",
      trace_id: `trace-${requestId}`,
      request_type: "chat",
      labels: ["team:acme"],
      metadata: '{"call_site":"summary"}',
      pod_id: "pod-1",
      pod_seq: 1,
    },
  });
}

function confirmedEnvelope(requestId: string, inProject?: string): ProcessEventEnvelope {
  return envelopeFor({
    requestId,
    inProject,
    eventType: GATEWAY_SPEND_CONFIRMED_EVENT_TYPE,
    occurredAt: T0 + 3000,
    data: {
      gateway_request_id: requestId,
      occurred_at: T0 + 3000,
      tenantId: inProject ?? projectId,
      model: "openai/gpt-5",
      model_provider_id: "provider-1",
      usage: {
        input_tokens: 869,
        output_tokens: 207,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        reasoning_tokens: 0,
        cache_creation_1h_tokens: 0,
        input_audio_tokens: 0,
        output_audio_tokens: 0,
        input_chars: 0,
        audio_ms: 0,
      },
      cost_nano_usd: CONFIRMED_COST_NANO_USD,
      rate_version: "catalog@2026-07-26",
      duration_ms: 3878,
    },
  });
}

function failedEnvelope(requestId: string): ProcessEventEnvelope {
  return envelopeFor({
    requestId,
    eventType: GATEWAY_SPEND_FAILED_EVENT_TYPE,
    occurredAt: T0 + 1500,
    data: {
      gateway_request_id: requestId,
      occurred_at: T0 + 1500,
      tenantId: projectId,
      model: "openai/gpt-5",
      model_provider_id: "provider-1",
      error: { type: "provider_timeout", http_status: 504 },
      usage: {
        input_tokens: 869,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        reasoning_tokens: 0,
        cache_creation_1h_tokens: 0,
        input_audio_tokens: 0,
        output_audio_tokens: 0,
        input_chars: 0,
        audio_ms: 0,
      },
      cost_nano_usd: FAILED_COST_NANO_USD,
      rate_version: "catalog@2026-07-26",
      duration_ms: 1509,
    },
  });
}

function settledEnvelope(requestId: string): ProcessEventEnvelope {
  return envelopeFor({
    requestId,
    eventType: GATEWAY_SPEND_SETTLED_EVENT_TYPE,
    occurredAt: T0 + 600_000,
    data: {
      gateway_request_id: requestId,
      occurred_at: T0 + 600_000,
      tenantId: projectId,
      reason: "confirmation_deadline_expired",
    },
  });
}

/** A revision conflict here means the test raced its own setup, not that
 *  the subject misbehaved, so it fails on the spot with the event that hit
 *  it rather than as a puzzling assertion further down. */
async function consume(envelope: ProcessEventEnvelope): Promise<void> {
  const result = await service.handleEvent({ envelope, now: clock });
  if (result.outcome === "revisionConflict") {
    throw new Error(
      `process manager hit a revision conflict consuming ${envelope.eventType} for ${envelope.processKey}`,
    );
  }
}

async function drainOutbox(passes = 6): Promise<void> {
  for (let i = 0; i < passes; i++) {
    clock += 1000;
    await dispatcher.runOnce({ now: clock, limit: 50 });
  }
}

/** The endpoint's one stream row, keyed by the organization that owns it. */
function endpointStreamRef(endpoint: string) {
  return {
    processName: WEBHOOK_DELIVERY_PROCESS_NAME,
    projectId: organizationId,
    processKey: `endpoint:${endpoint}`,
  };
}

async function endpointStream(endpoint: string) {
  return store.findByRef<{ pending: { appendedAtMs: number }[] }>({
    ref: endpointStreamRef(endpoint),
  });
}

async function wakeEndpoint(endpoint: string) {
  const instance = await endpointStream(endpoint);
  if (!instance || instance.nextWakeAt === null) return false;
  const result = await service.handleWake({
    wake: {
      ref: endpointStreamRef(endpoint),
      revision: instance.revision,
      wakeAt: instance.nextWakeAt,
    },
    now: clock,
  });
  return result.outcome === "committed";
}

async function sendMessagesFor(endpoint: string) {
  const messages = await store.findMessagesByRef({ ref: endpointStreamRef(endpoint) });
  return messages.filter((m) => m.intentType === "sendBatch");
}

function batchOf(call: DispatchInput) {
  return (
    JSON.parse(call.body) as {
      batch: { id: string; type: string; data: Record<string, unknown> }[];
    }
  ).batch;
}

describe.skipIf(!databaseUrl)("webhook delivery via the transactional inbox", () => {
  beforeAll(async () => {
    const organization = await prisma.organization.create({
      data: { name: "Webhook PM Org", slug: `--test-org-${ns}` },
    });
    organizationId = organization.id;
    const team = await prisma.team.create({
      data: {
        name: "Webhook PM Team",
        slug: `--test-team-${ns}`,
        organizationId,
      },
    });
    teamId = team.id;
    const project = await prisma.project.create({
      data: {
        name: "Webhook PM Project",
        slug: `--test-project-${ns}`,
        teamId,
        language: "other",
        framework: "other",
        apiKey: `test-key-${ns}`,
      },
    });
    projectId = project.id;
    endpoints = PrismaWebhookEndpointRepository.create({ prisma, ids, secrets });
    const created = await endpoints.create({
      organizationId,
      url: "https://receiver.example.com/hooks",
      enabledEvents: ["gateway.request.completed"],
      // The suite pins immediate mode; coalescing tests override per test.
      maxBatchDelayMs: 0,
    });
    endpointId = created.endpoint.id;
  });

  afterAll(async () => {
    await cleanupTestRows(prisma, [
      ["webhookEndpointDelivery", { organizationId }],
      ["webhookEndpoint", { organizationId }],
      ["project", { teamId }],
    ]);
    await prisma.team.delete({ where: { id: teamId } });
    await prisma.organization.delete({ where: { id: organizationId } });
    await connection?.closeOnce();
  });

  beforeEach(() => {
    store = InMemoryProcessStore.createForTesting();
    clock = Date.now();
    deps = {
      processStore: store,
      endpoints,
      pruneExpiredIdempotencyReceipts: async () => 0,
      erasedCallers: new ErasedTraces().erasedCallers,
      erasure: new ErasedTraces().erasure,
      dispatch: dispatchMock,
      getPlan: async () => ({ webhookEndpointsEnabled: true }),
      now: () => clock,
    };
    service = new ProcessManagerService({ definition: buildDefinition(deps), store });
    dispatcher = new OutboxDispatcherService({
      store,
      handlers: buildIntentHandlers(
        buildProcessManager({
          name: WEBHOOK_DELIVERY_PROCESS_NAME,
          applier: WebhookDeliveryService.create(deps).processManager(),
        }).config,
      ),
      processNames: [WEBHOOK_DELIVERY_PROCESS_NAME],
      // The production ladder, so retry timing under test is the shipped one.
      retryDelayMs: (input) => WebhookDeliveryService.retryDelayMs(input),
    });
    dispatchMock.mockReset();
    dispatchMock.mockResolvedValue({ verdict: "success", status: 200, body: "ok" });
  });

  /** @scenario A confirmed spend event becomes exactly one delivery per endpoint */
  it("joins admission attribution with the outcome into one send per endpoint", async () => {
    const requestId = `req-${randomBytes(4).toString("hex")}`;
    await consume(admittedEnvelope(requestId));
    await consume(confirmedEnvelope(requestId));
    await drainOutbox();

    const sends = await sendMessagesFor(endpointId);
    expect(sends).toHaveLength(1);
    expect(sends[0]!.status).toBe("dispatched");

    expect(dispatchMock).toHaveBeenCalledTimes(1);
    const call = dispatchMock.mock.calls[0]![0];
    expect(call.signingSecrets[0]).toMatch(/^whsec_/);
    const batch = batchOf(call);
    expect(batch).toHaveLength(1);
    expect(batch[0]!.id).toBe(`${requestId}:completed`);
    expect(batch[0]!.data.gateway_request_id).toBe(requestId);
    expect(batch[0]!.data.organization_id).toBe(organizationId);
    expect(batch[0]!.data.end_user_id).toBe("end-user-1");
    expect(batch[0]!.data.status).toBe("success");
    const cost = batch[0]!.data.cost as { nano_usd: number };
    expect(cost.nano_usd).toBe(CONFIRMED_COST_NANO_USD);
    expect(Number.isInteger(cost.nano_usd)).toBe(true);
  });

  /** @scenario A redelivered event never queues a second envelope */
  it("absorbs a redelivered confirmed event in the inbox", async () => {
    const requestId = `req-${randomBytes(4).toString("hex")}`;
    await consume(admittedEnvelope(requestId));
    await consume(confirmedEnvelope(requestId));

    const redelivery = await service.handleEvent({
      envelope: confirmedEnvelope(requestId),
      now: clock + 10,
    });
    expect(redelivery.outcome).toBe("duplicateEvent");

    await drainOutbox();
    expect(await sendMessagesFor(endpointId)).toHaveLength(1);
    expect(dispatchMock).toHaveBeenCalledTimes(1);
  });

  /** @scenario A settled request goes out as its own event type */
  it("delivers a settlement as gateway.request.settled with unknown cost", async () => {
    await endpoints.update({ organizationId, endpointId, enabledEvents: ["gateway.*"] });
    try {
      const requestId = `req-${randomBytes(4).toString("hex")}`;
      await consume(admittedEnvelope(requestId));
      await consume(settledEnvelope(requestId));
      await drainOutbox();

      expect(dispatchMock).toHaveBeenCalledTimes(1);
      const batch = batchOf(dispatchMock.mock.calls[0]![0]);
      expect(batch[0]!.type).toBe("gateway.request.settled");
      expect(batch[0]!.id).toBe(`${requestId}:settled`);
      expect(batch[0]!.data.cost).toBeNull();
      expect(batch[0]!.data.usage).toBeNull();
      expect(batch[0]!.data.needs_reconciliation).toBe(true);
      expect(batch[0]!.data.settle_reason).toBe("confirmation_deadline_expired");
    } finally {
      await endpoints.update({
        organizationId,
        endpointId,
        enabledEvents: ["gateway.request.completed"],
      });
    }
  });

  /** @scenario A late confirmation supersedes the settled event */
  it("delivers the real completed envelope after a settlement, distinct ids, same join key", async () => {
    await endpoints.update({ organizationId, endpointId, enabledEvents: ["gateway.*"] });
    try {
      const requestId = `req-${randomBytes(4).toString("hex")}`;
      await consume(admittedEnvelope(requestId));
      await consume(settledEnvelope(requestId));
      await drainOutbox();
      await consume(confirmedEnvelope(requestId));
      await drainOutbox();

      expect(dispatchMock).toHaveBeenCalledTimes(2);
      const bodies = dispatchMock.mock.calls.map((call) => batchOf(call[0])[0]!);
      const settled = bodies.find((b) => b.type === "gateway.request.settled")!;
      const completed = bodies.find((b) => b.type === "gateway.request.completed")!;
      expect(settled).toBeDefined();
      expect(completed).toBeDefined();
      expect(settled.id).not.toBe(completed.id);
      expect(settled.data.gateway_request_id).toBe(requestId);
      expect(completed.data.gateway_request_id).toBe(requestId);
      const cost = completed.data.cost as { nano_usd: number };
      expect(cost.nano_usd).toBe(CONFIRMED_COST_NANO_USD);
    } finally {
      await endpoints.update({
        organizationId,
        endpointId,
        enabledEvents: ["gateway.request.completed"],
      });
    }
  });

  /** @scenario A completed-only subscription never receives settlements */
  it("skips settled delivery for an endpoint subscribed only to completed", async () => {
    const completedOnly = await endpoints.create({
      organizationId,
      url: "https://receiver-completed-only.example.com/hooks",
      maxBatchDelayMs: 0,
      enabledEvents: ["gateway.request.completed"],
    });
    const allGateway = await endpoints.update({
      organizationId,
      endpointId,
      enabledEvents: ["gateway.*"],
    });
    expect(allGateway.enabledEvents).toEqual(["gateway.*"]);
    try {
      const requestId = `req-${randomBytes(4).toString("hex")}`;
      await consume(admittedEnvelope(requestId));
      await consume(settledEnvelope(requestId));
      await drainOutbox();

      expect(await sendMessagesFor(completedOnly.endpoint.id)).toHaveLength(0);
      expect(await sendMessagesFor(endpointId)).toHaveLength(1);
    } finally {
      await endpoints.update({
        organizationId,
        endpointId,
        enabledEvents: ["gateway.request.completed"],
      });
      await endpoints.archive({ organizationId, endpointId: completedOnly.endpoint.id });
    }
  });

  /** @scenario An outcome that outruns its admission is delivered once admission arrives */
  it("holds an outcome that arrived before its admission and delivers it on admission", async () => {
    const requestId = `req-${randomBytes(4).toString("hex")}`;
    await consume(confirmedEnvelope(requestId));
    await drainOutbox();
    // Nothing can ship yet: the envelope needs the attribution only the
    // admission carries.
    expect(await sendMessagesFor(endpointId)).toHaveLength(0);
    expect(dispatchMock).not.toHaveBeenCalled();

    await consume(admittedEnvelope(requestId));
    await drainOutbox();

    expect(await sendMessagesFor(endpointId)).toHaveLength(1);
    expect(dispatchMock).toHaveBeenCalledTimes(1);
    const batch = batchOf(dispatchMock.mock.calls[0]![0]);
    expect(batch).toHaveLength(1);
    expect(batch[0]!.id).toBe(`${requestId}:completed`);
    expect(batch[0]!.data.organization_id).toBe(organizationId);
    expect(batch[0]!.data.end_user_id).toBe("end-user-1");
    expect(batch[0]!.data.status).toBe("success");

    // The release rides one admission, so a redelivered admitted event
    // queues nothing further.
    const redelivery = await service.handleEvent({
      envelope: admittedEnvelope(requestId),
      now: clock + 10,
    });
    expect(redelivery.outcome).toBe("duplicateEvent");
    await drainOutbox();
    expect(await sendMessagesFor(endpointId)).toHaveLength(1);
    expect(dispatchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the confirmation, not the settlement, when both outran the admission", async () => {
    await endpoints.update({ organizationId, endpointId, enabledEvents: ["gateway.*"] });
    try {
      const requestId = `req-${randomBytes(4).toString("hex")}`;
      await consume(settledEnvelope(requestId));
      await consume(confirmedEnvelope(requestId));
      await consume(admittedEnvelope(requestId));
      await drainOutbox();

      // The endpoint subscribes to both families, so a settlement winning
      // the slot would have shipped a settled envelope here.
      expect(dispatchMock).toHaveBeenCalledTimes(1);
      const batch = batchOf(dispatchMock.mock.calls[0]![0]);
      expect(batch).toHaveLength(1);
      expect(batch[0]!.type).toBe("gateway.request.completed");
      expect(batch[0]!.id).toBe(`${requestId}:completed`);
    } finally {
      await endpoints.update({
        organizationId,
        endpointId,
        enabledEvents: ["gateway.request.completed"],
      });
    }
  });

  /** @scenario Failed requests are delivered as completed with their error class */
  it("delivers a failed request with its error class", async () => {
    const requestId = `req-${randomBytes(4).toString("hex")}`;
    await consume(admittedEnvelope(requestId));
    await consume(failedEnvelope(requestId));
    await drainOutbox();

    expect(dispatchMock).toHaveBeenCalledTimes(1);
    const batch = batchOf(dispatchMock.mock.calls[0]![0]);
    expect(batch[0]!.data.status).toBe("error");
    expect(batch[0]!.data.error).toEqual({ class: "provider_timeout", http_status: 504 });
  });

  /** @scenario The receiver's status code is stored on every attempt */
  it("records the receiver's 5xx per attempt and leaves the message pending", async () => {
    dispatchMock.mockResolvedValue({
      verdict: "retryable",
      status: 503,
      body: "upstream down",
      retryAfterMs: 30_000,
    });
    const requestId = `req-${randomBytes(4).toString("hex")}`;
    await consume(admittedEnvelope(requestId));
    await consume(confirmedEnvelope(requestId));
    await drainOutbox(2);

    const sends = await sendMessagesFor(endpointId);
    expect(sends[0]!.status).toBe("pending");
    expect(sends[0]!.attempts).toBeGreaterThanOrEqual(1);

    const deliveries = await endpoints.getDeliveries({ organizationId, endpointId });
    // Batch ids are content hashes now; the newest row is this test's batch.
    const row = deliveries.deliveries[0];
    expect(row).toMatchObject({ outcome: "retryable", responseStatus: 503, eventCount: 1 });
  });

  /** @scenario A disabled endpoint keeps its queued batches unsent */
  it("keeps the batch queued without posting when the endpoint is disabled", async () => {
    const requestId = `req-${randomBytes(4).toString("hex")}`;
    await consume(admittedEnvelope(requestId));
    await consume(confirmedEnvelope(requestId));
    // Level 1 fans out while the endpoint is ACTIVE; the disable lands
    // between fan-out and the send, which is the case a pause covers.
    await drainOutbox(1);

    await endpoints.disable({ organizationId, endpointId });
    try {
      await drainOutbox();
      expect(dispatchMock).not.toHaveBeenCalled();
      // The receiver is expected back: the batch waits on the ladder
      // instead of draining, so nothing the customer queued is lost.
      const sends = await sendMessagesFor(endpointId);
      expect(sends[0]!.status).toBe("pending");
      expect(sends[0]!.attempts).toBeGreaterThanOrEqual(1);
    } finally {
      await endpoints.enable({ organizationId, endpointId });
    }
  });

  /** @scenario A deleted endpoint discards its queued batches */
  it("drains the batch without posting when the endpoint is deleted", async () => {
    const doomed = await endpoints.create({
      organizationId,
      url: "https://receiver.example.com/hooks",
      enabledEvents: ["gateway.request.completed"],
      maxBatchDelayMs: 0,
    });
    const requestId = `req-${randomBytes(4).toString("hex")}`;
    await consume(admittedEnvelope(requestId));
    await consume(confirmedEnvelope(requestId));
    await drainOutbox(1);

    await endpoints.archive({ organizationId, endpointId: doomed.endpoint.id });
    await drainOutbox();

    // The customer asked us to stop: acknowledging the batch honours that.
    const sends = await sendMessagesFor(doomed.endpoint.id);
    expect(sends.length).toBeGreaterThanOrEqual(1);
    for (const send of sends) expect(send.status).toBe("dispatched");
    const posted = dispatchMock.mock.calls.filter(
      (call) => call[0].endpointId === doomed.endpoint.id,
    );
    expect(posted).toHaveLength(0);
  });

  /** @scenario Re-enabling an endpoint revives its parked batches */
  it("requeues an endpoint's dead batches with a fresh budget on enable", async () => {
    // Enabled through the app, over the process manager's own store, so the
    // revival reads the dead rows the ladder parked there.
    const app = WebhookModule.fromDependencies({
      endpoints,
      events: undefined,
      assertEndpointsEntitled: async () => undefined,
      dispatch: () => {
        throw new Error("The test fire is not exercised here");
      },
      testFireBounds: { assertTestFireWithinBounds: async () => undefined },
      endpointStream: WebhookEndpointStreamService.create({
        processStore: store,
        now: () => clock,
      }),
    });
    const requestId = `req-${randomBytes(4).toString("hex")}`;
    await consume(admittedEnvelope(requestId));
    await consume(confirmedEnvelope(requestId));
    await drainOutbox(1);

    await endpoints.disable({ organizationId, endpointId });
    try {
      // The pause outlives the ladder: the batch parks as dead.
      const [leased] = await store.leaseDueMessages({
        now: clock + 120_000,
        limit: 10,
        leaseDurationMs: 30_000,
        processNames: [WEBHOOK_DELIVERY_PROCESS_NAME],
      });
      await store.markFailed({
        identity: {
          processName: leased!.processName,
          projectId: leased!.projectId,
          messageKey: leased!.messageKey,
        },
        leaseToken: leased!.leaseToken,
        now: clock + 120_000,
        nextAttemptAt: clock + 120_000,
        dead: true,
      });
      expect((await sendMessagesFor(endpointId))[0]!.status).toBe("dead");
    } finally {
      await app.enable({ organizationId, endpointId });
    }

    const sends = await sendMessagesFor(endpointId);
    expect(sends[0]!.status).toBe("pending");
    expect(sends[0]!.attempts).toBe(0);
  });

  /** @scenario Envelopes coalesce into one signed batch up to the endpoint's size */
  it("coalesces held envelopes and ships a full batch immediately at the cap", async () => {
    await endpoints.update({
      organizationId,
      endpointId,
      maxBatchSize: 2,
      maxBatchDelayMs: 60_000,
      maxInFlight: 4,
    });
    try {
      const first = `req-${randomBytes(4).toString("hex")}`;
      await consume(admittedEnvelope(first));
      await consume(confirmedEnvelope(first));
      await drainOutbox(1);
      // One envelope, delay holding, nothing on the wire yet.
      expect(dispatchMock).not.toHaveBeenCalled();
      expect((await endpointStream(endpointId))?.state.pending).toHaveLength(1);

      const second = `req-${randomBytes(4).toString("hex")}`;
      await consume(admittedEnvelope(second));
      await consume(confirmedEnvelope(second));
      await drainOutbox();

      // The batch filled: it ships without waiting for the delay, one POST,
      // one signature, both event ids inside.
      expect(dispatchMock).toHaveBeenCalledTimes(1);
      const call = dispatchMock.mock.calls[0]![0];
      expect(call.signingSecrets[0]).toMatch(/^whsec_/);
      expect(
        batchOf(call)
          .map((e) => e.id)
          .toSorted(),
      ).toEqual([`${first}:completed`, `${second}:completed`].toSorted());
    } finally {
      await endpoints.update({
        organizationId,
        endpointId,
        maxBatchSize: 100,
        maxBatchDelayMs: 0,
        maxInFlight: 4,
      });
    }
  });

  /** @scenario A partial batch ships once its delay elapses */
  it("the armed wake flushes a partial batch after the coalescing delay", async () => {
    await endpoints.update({
      organizationId,
      endpointId,
      maxBatchSize: 100,
      maxBatchDelayMs: 5_000,
      maxInFlight: 4,
    });
    try {
      const requestId = `req-${randomBytes(4).toString("hex")}`;
      await consume(admittedEnvelope(requestId));
      await consume(confirmedEnvelope(requestId));
      await drainOutbox(1);
      expect(dispatchMock).not.toHaveBeenCalled();
      expect((await endpointStream(endpointId))?.nextWakeAt).not.toBeNull();

      clock += 6_000;
      expect(await wakeEndpoint(endpointId)).toBe(true);
      await drainOutbox();

      expect(dispatchMock).toHaveBeenCalledTimes(1);
      const batch = batchOf(dispatchMock.mock.calls[0]![0]);
      expect(batch).toHaveLength(1);
      expect(batch[0]!.id).toBe(`${requestId}:completed`);
    } finally {
      await endpoints.update({ organizationId, endpointId, maxBatchDelayMs: 0 });
    }
  });

  /** @scenario Under backpressure batches grow toward the size cap */
  it("accumulates while in-flight is capped and flushes one larger batch", async () => {
    await endpoints.update({
      organizationId,
      endpointId,
      maxBatchSize: 100,
      maxBatchDelayMs: 0,
      maxInFlight: 1,
    });
    try {
      dispatchMock.mockResolvedValue({
        verdict: "retryable",
        status: 503,
        body: "slow receiver",
      });
      const first = `req-${randomBytes(4).toString("hex")}`;
      await consume(admittedEnvelope(first));
      await consume(confirmedEnvelope(first));
      await drainOutbox(1);
      // The single in-flight slot is burning retries on the first batch.
      expect((await sendMessagesFor(endpointId))[0]!.status).toBe("pending");

      const later = [1, 2, 3].map(() => `req-${randomBytes(4).toString("hex")}`);
      for (const id of later) {
        await consume(admittedEnvelope(id));
        await consume(confirmedEnvelope(id));
      }
      await drainOutbox(1);
      // Capped: the three newcomers buffered instead of new POSTs.
      const capped = await endpointStream(endpointId);
      expect(capped?.state.pending).toHaveLength(3);
      // And the wake is armed for when the laddered retry next becomes due
      // (60s ± jitter), not a short-recheck poll that rewrites the row every
      // few hundred milliseconds for the whole wait.
      const laddered = (await sendMessagesFor(endpointId))[0]!;
      expect(capped?.nextWakeAt).toBe(laddered.nextAttemptAt);
      expect(capped!.nextWakeAt! - clock).toBeGreaterThan(30_000);

      // The receiver recovers; the retry ladder's next attempt succeeds and
      // frees the slot, and the wake flushes the accumulated three as ONE
      // batch: the climb toward the cap.
      dispatchMock.mockResolvedValue({ verdict: "success", status: 200, body: "ok" });
      // Past the ladder step at its full +20% jitter, so the retry is due.
      clock += 80_000;
      await drainOutbox(2);
      expect(await wakeEndpoint(endpointId)).toBe(true);
      await drainOutbox();

      const bodies = dispatchMock.mock.calls.map((call) => batchOf(call[0]));
      const flushed = bodies[bodies.length - 1]!;
      expect(flushed).toHaveLength(3);
    } finally {
      await endpoints.update({
        organizationId,
        endpointId,
        maxBatchDelayMs: 0,
        maxInFlight: 4,
      });
    }
  });

  /** @scenario The in-flight cap is the endpoint's own, across every project */
  it("holds the second project's envelope in the same stream when in-flight is capped", async () => {
    const secondProject = await prisma.project.create({
      data: {
        name: "Webhook PM Project Two",
        slug: `--test-project-${ns}-two`,
        teamId,
        language: "other",
        framework: "other",
        apiKey: `test-key-${ns}-two`,
      },
    });
    await endpoints.update({
      organizationId,
      endpointId,
      maxBatchSize: 100,
      maxBatchDelayMs: 0,
      maxInFlight: 1,
    });
    try {
      dispatchMock.mockResolvedValue({
        verdict: "retryable",
        status: 503,
        body: "slow receiver",
      });
      const first = `req-${randomBytes(4).toString("hex")}`;
      await consume(admittedEnvelope(first));
      await consume(confirmedEnvelope(first));
      await drainOutbox(1);
      expect((await sendMessagesFor(endpointId))[0]!.status).toBe("pending");

      // A different project in the same organization feeds the SAME
      // endpoint while its one in-flight slot is busy.
      const second = `req-${randomBytes(4).toString("hex")}`;
      await consume(admittedEnvelope(second, secondProject.id));
      await consume(confirmedEnvelope(second, secondProject.id));
      await drainOutbox(1);

      // One send outstanding and the newcomer buffered beside it: the cap
      // is the endpoint's, not one cap per project pointed at it.
      expect(await sendMessagesFor(endpointId)).toHaveLength(1);
      expect((await endpointStream(endpointId))?.state.pending).toHaveLength(1);

      // And there is exactly one stream row: neither project holds one of
      // its own to buffer or count sends in.
      for (const perProject of [projectId, secondProject.id]) {
        expect(
          await store.findByRef({
            ref: {
              processName: WEBHOOK_DELIVERY_PROCESS_NAME,
              projectId: perProject,
              processKey: `endpoint:${endpointId}`,
            },
          }),
        ).toBeNull();
      }
    } finally {
      await endpoints.update({
        organizationId,
        endpointId,
        maxBatchDelayMs: 0,
        maxInFlight: 4,
      });
      await prisma.project.delete({ where: { id: secondProject.id } });
    }
  });

  /** @scenario The health report leads with the oldest undelivered age */
  it("reports lag from the stalest buffered envelope and counts the DLQ", async () => {
    await endpoints.update({
      organizationId,
      endpointId,
      maxBatchSize: 100,
      maxBatchDelayMs: 60_000,
      maxInFlight: 4,
    });
    try {
      const requestId = `req-${randomBytes(4).toString("hex")}`;
      await consume(admittedEnvelope(requestId));
      await consume(confirmedEnvelope(requestId));
      await drainOutbox(1);

      clock += 30_000;
      const healthService = WebhookHealthService.create({
        endpoints,
        processStore: store,
        now: () => clock,
      });
      const report = await healthService.health({ organizationId, endpointId });
      expect(report.oldestUndeliveredAgeMs).not.toBeNull();
      expect(report.oldestUndeliveredAgeMs!).toBeGreaterThanOrEqual(30_000);
      expect(report.dlqDepth).toBe(0);

      // Fabricate a dead batch: it counts as DLQ depth.
      const ref = endpointStreamRef(endpointId);
      const instance = await store.findByRef({ ref });
      await store.commit({
        ref,
        tenantId: organizationId,
        sourceEventId: null,
        expectedRevision: instance?.revision ?? 0,
        state: instance?.state ?? { pending: [] },
        nextWakeAt: instance?.nextWakeAt ?? null,
        messages: [
          {
            messageKey: "send:fabricated-dead",
            intentType: "sendBatch",
            payload: {},
            traceCarrier: {},
          },
        ],
        now: clock,
      });
      const [leased] = (
        await store.leaseDueMessages({
          now: clock + 1,
          limit: 10,
          leaseDurationMs: 1000,
          processNames: [WEBHOOK_DELIVERY_PROCESS_NAME],
        })
      ).filter((m) => m.messageKey === "send:fabricated-dead");
      if (!leased) {
        throw new Error(
          "send:fabricated-dead was not in the leased page; raise the lease limit or drain the buffered messages first",
        );
      }
      await store.markFailed({
        identity: {
          processName: WEBHOOK_DELIVERY_PROCESS_NAME,
          projectId: organizationId,
          messageKey: "send:fabricated-dead",
        },
        leaseToken: leased.leaseToken,
        now: clock + 1,
        nextAttemptAt: clock + 1000,
        dead: true,
      });
      const after = await healthService.health({ organizationId, endpointId });
      expect(after.dlqDepth).toBe(1);
    } finally {
      await endpoints.update({ organizationId, endpointId, maxBatchDelayMs: 0 });
    }
  });

  /** @scenario Each endpoint retries independently on its own ladder */
  it("a dead endpoint's retries never block the healthy endpoint", async () => {
    const second = await endpoints.create({
      organizationId,
      url: "https://receiver-two.example.com/hooks",
      maxBatchDelayMs: 0,
      enabledEvents: ["gateway.request.completed"],
    });
    try {
      dispatchMock.mockImplementation(async ({ destination }) => {
        const isReceiverTwo = JSON.stringify(destination).includes("receiver-two");
        return isReceiverTwo
          ? { verdict: "success", status: 200, body: "ok" }
          : { verdict: "retryable", status: 503, body: "down" };
      });
      const requestId = `req-${randomBytes(4).toString("hex")}`;
      await consume(admittedEnvelope(requestId));
      await consume(confirmedEnvelope(requestId));
      await drainOutbox(2);

      const healthy = await sendMessagesFor(second.endpoint.id);
      const dead = await sendMessagesFor(endpointId);
      expect(healthy[0]!.status).toBe("dispatched");
      expect(dead[0]!.status).toBe("pending");
    } finally {
      await endpoints.archive({ organizationId, endpointId: second.endpoint.id });
    }
  });
});
import { createLogger } from "@langwatch/observability";
