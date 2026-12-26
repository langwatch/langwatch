/**
 * Both failures a request can record, an owner's and the marking's, reach the requester's email
 * and our own alerts through the real pipeline. Spec: modules/trace/specs/trace-removal.feature
 */
import { MemoryEventing } from "@langwatch/eventing/testing";
import { createRecordingMeterProvider } from "@langwatch/observability/metrics/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { MemoryTraceErasureRequestRepository } from "../../../../repositories/memory/memory.trace-erasure-request.repository.ts";
import { TraceErasureAlertService } from "../../services/trace-erasure-alert.service.ts";
import { TraceErasureNotificationService } from "../../services/trace-erasure-notification.service.ts";
import { buildTraceErasurePipeline } from "../trace-removal.pipeline.ts";

const ORGANIZATION = "acme";
const REQUEST = "request-1";
const PROJECT = "support-agent";

const CHUNK = { projectId: PROJECT, traceIds: ["trace-1"], chunk: { index: 0, count: 1 } };

/** Ana's request over the pipeline, its owners left out; `email` is null for no live address. */
async function filed({
  email = "ana@acme.test",
  selected = [CHUNK],
}: {
  email?: string | null;
  /** Empty for a person's request, whose traces are marked page by page. */
  selected?: (typeof CHUNK)[];
} = {}) {
  const eventing = MemoryEventing.createStepped();
  const requests = MemoryTraceErasureRequestRepository.create();
  const sent: { to: string; subject: string }[] = [];
  const users = createApiFixture<UserApi>(
    { getProfiles: async () => [{ id: "user-ana", name: "Ana", email } as never] },
    "UserApi",
  );
  const pipeline = buildTraceErasurePipeline({
    store: { append: async () => {}, bulkAppend: async () => {} } as never,
    requests,
    job: { eraseMarkedMedia: async () => {} } as never,
    recovery: { eraseMarkedChunk: async () => {} },
    marking: {
      markRequested: async () => {},
      markAfter: async () => {},
      markRetried: async () => {},
    },
    notifications: TraceErasureNotificationService.create({
      requests,
      users,
      mail: {
        sendEmail: async ({ to, subject }: { to: string; subject: string }) =>
          void sent.push({ to, subject }),
      } as never,
      renderer: {
        renderTraceErasureCompleted: async () => ({ subject: "done", html: "" }),
        renderTraceErasureFailed: async () => ({ subject: "failed", html: "" }),
      },
      publicBaseUrl: "https://app.langwatch.example",
    }),
    alerts: TraceErasureAlertService.create(),
    priorEvents: async () => [],
  });
  const { commands } = eventing.runtime.register(pipeline);
  const base = { tenantId: ORGANIZATION, requestId: REQUEST, occurredAt: 1 };
  await commands.requestErasure.send({
    ...base,
    organizationId: ORGANIZATION,
    requestedByUserId: "user-ana",
    reference: null,
    subject: { kind: "user_id", userId: "cust_8812" },
    source: "settings",
    projectIds: [PROJECT],
    traceCount: 1,
    selected,
  });
  await eventing.queue.drain();

  return {
    sent,
    ownerFails: async (owner: string) => {
      await commands.recordErasureFailed.send({
        ...base,
        projectId: PROJECT,
        owner,
        chunkIndex: 0,
        traceIds: ["trace-1"],
        markedEventId: "event-1",
        reason: "ClickHouse refused the delete",
      });
      await eventing.queue.drain();
    },
    markingFails: async () => {
      await commands.recordMarkingFailed.send({
        ...base,
        projectId: PROJECT,
        nextChunkIndex: 0,
        afterTraceId: "",
        causeEventId: "event-1",
        reason: "ClickHouse refused the read",
      });
      await eventing.queue.drain();
    },
  };
}

describe("given an erasure request filed by Ana", () => {
  const metrics = createRecordingMeterProvider();
  const failuresOf = (owner: string) => metrics.valueOf("trace_erasure_failures_total", { owner });

  beforeEach(() => metrics.install());
  afterEach(() => metrics.uninstall());

  /** @scenario A failure recorded on a request reaches its requester and our alerts */
  it("emails Ana and counts the owner that gave up", async () => {
    const { sent, ownerFails } = await filed();

    await ownerFails("evaluation");

    expect(sent).toEqual([{ to: "ana@acme.test", subject: "failed" }]);
    expect(failuresOf("evaluation")).toBe(1);
  });

  /** @scenario A failure recorded on a request reaches its requester and our alerts */
  it("emails Ana and counts the marking that gave up", async () => {
    const { sent, markingFails } = await filed({ selected: [] });

    await markingFails();

    expect(sent).toEqual([{ to: "ana@acme.test", subject: "failed" }]);
    expect(failuresOf("marking")).toBe(1);
  });

  /** @scenario A failure recorded on a request reaches its requester and our alerts */
  it("counts the failure although its requester has no address", async () => {
    const { sent, ownerFails } = await filed({ email: null });

    await ownerFails("experiment");

    expect(sent).toEqual([]);
    expect(failuresOf("experiment")).toBe(1);
  });
});
