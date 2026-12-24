import { createTenantId, type Command } from "@langwatch/eventing";
import { applyOtlpReceiverPolicy } from "@langwatch/otlp";
import { type OtlpSpan } from "@langwatch/otlp/trace-request";
import {
  RECORD_SPAN_COMMAND_TYPE,
  SPAN_RECEIVED_EVENT_TYPE,
  spanReceivedEventSchema,
  type RecordSpanCommandData,
} from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import type {
  TraceSpanContentDrop,
  TraceSpanCostEnrichment,
  TraceSpanPiiRedaction,
  TraceSpanTokenEstimation,
  TraceSpanSpool,
  TraceSpanSpoolIdentity,
} from "../record-span.commands.ts";
import { EventingRecordSpanAdapter } from "../record-span.commands.ts";

class PiiRedactionFake implements TraceSpanPiiRedaction {
  readonly redact = vi.fn(async (_input: Parameters<TraceSpanPiiRedaction["redact"]>[0]) => {});
}

class CostEnrichmentFake implements TraceSpanCostEnrichment {
  readonly enrich = vi.fn(async (_span: OtlpSpan, _tenantId: string) => {});
}

class TokenEstimationFake implements TraceSpanTokenEstimation {
  readonly estimate = vi.fn(async (_span: OtlpSpan, _tenantId: string) => {});
}

class ContentDropFake implements TraceSpanContentDrop {
  readonly drop = vi.fn(async (_input: Parameters<TraceSpanContentDrop["drop"]>[0]) => ({
    droppedCount: 0,
    droppedCategories: [] as string[],
  }));
}

class SpoolFake implements TraceSpanSpool {
  readonly read = vi.fn(async (_identity: TraceSpanSpoolIdentity) => "");
  readonly delete = vi.fn(async (_identity: TraceSpanSpoolIdentity) => {});
}

function commandData(overrides: Partial<RecordSpanCommandData> = {}): RecordSpanCommandData {
  return {
    tenantId: "project-1",
    occurredAt: 1_700_000_000_000,
    span: {
      traceId: "trace-1",
      spanId: "span-1",
      name: "test-span",
      kind: 1,
      startTimeUnixNano: "1000000",
      endTimeUnixNano: "2000000",
      attributes: [],
      events: [],
      links: [],
      status: {},
      droppedAttributesCount: 0,
      droppedEventsCount: 0,
      droppedLinksCount: 0,
    },
    resource: null,
    instrumentationScope: null,
    ...overrides,
  };
}

function command(data: RecordSpanCommandData = commandData()): Command<RecordSpanCommandData> {
  return {
    type: RECORD_SPAN_COMMAND_TYPE,
    tenantId: createTenantId(data.tenantId),
    aggregateId: data.span.traceId,
    data,
  };
}

function harness(spool?: TraceSpanSpool) {
  const piiRedaction = new PiiRedactionFake();
  const costEnrichment = new CostEnrichmentFake();
  const tokenEstimation = new TokenEstimationFake();
  const contentDrop = new ContentDropFake();
  const handler = EventingRecordSpanAdapter.create({
    piiRedaction,
    costEnrichment,
    tokenEstimation,
    contentDrop,
    spool,
  });

  return {
    handler,
    piiRedaction,
    costEnrichment,
    tokenEstimation,
    contentDrop,
  };
}

describe("EventingRecordSpanAdapter", () => {
  /** @scenario Reserved causality_depth attribute passes through strip */
  it("emits the stable span event identity after preparing a cloned span", async () => {
    const input = commandData({
      span: {
        ...commandData().span,
        attributes: [
          { key: "customer", value: { stringValue: "kept" } },
          {
            key: "langwatch.reserved.customer",
            value: { stringValue: "removed" },
          },
          {
            key: "langwatch.reserved.causality_depth",
            value: { intValue: 1 },
          },
        ],
      },
    });
    const { handler, piiRedaction, costEnrichment, tokenEstimation } = harness();

    const events = await handler.handle(command(input));
    const spanReceivedEvent = spanReceivedEventSchema.parse(
      events.find((event) => event.type === SPAN_RECEIVED_EVENT_TYPE),
    );

    expect(spanReceivedEvent).toMatchObject({
      aggregateType: "trace",
      aggregateId: "trace-1",
      tenantId: "project-1",
      type: SPAN_RECEIVED_EVENT_TYPE,
      data: { piiRedactionLevel: "ESSENTIAL" },
      metadata: { traceId: "trace-1", spanId: "span-1" },
      occurredAt: input.occurredAt,
      idempotencyKey: "project-1:trace-1:span-1",
    });
    expect(spanReceivedEvent.data.span.attributes.map(({ key }) => key)).toEqual([
      "customer",
      "langwatch.reserved.causality_depth",
    ]);
    expect(input.span.attributes).toHaveLength(3);
    expect(piiRedaction.redact).toHaveBeenCalledOnce();
    expect(costEnrichment.enrich).toHaveBeenCalledOnce();
    expect(tokenEstimation.estimate).toHaveBeenCalledOnce();
    expect(events).toHaveLength(1);
  });

  it("aborts when critical PII redaction fails", async () => {
    const test = harness();
    test.piiRedaction.redact.mockRejectedValueOnce(new Error("redaction failed"));

    await expect(test.handler.handle(command())).rejects.toThrow("redaction failed");
  });

  it("continues when cost and token enrichment fail", async () => {
    const test = harness();
    test.costEnrichment.enrich.mockRejectedValueOnce(new Error("cost failed"));
    test.tokenEstimation.estimate.mockRejectedValueOnce(new Error("token failed"));

    await expect(test.handler.handle(command())).resolves.toHaveLength(1);
  });

  it("reconstitutes a spooled span and deletes it only after durable storage", async () => {
    const spool = new SpoolFake();
    const full = commandData({
      span: {
        ...commandData().span,
        attributes: [{ key: "large", value: { stringValue: "full" } }],
      },
    });
    spool.read.mockResolvedValueOnce(JSON.stringify(full));
    const test = harness(spool);
    const queued = command(
      commandData({
        spoolRef: "sha256:abc",
        span: { ...full.span, attributes: [] },
      }),
    );

    const events = await test.handler.handle(queued);
    const event = spanReceivedEventSchema.parse(
      events.find((candidate) => candidate.type === SPAN_RECEIVED_EVENT_TYPE),
    );

    expect(event.data.span.attributes).toEqual(full.span.attributes);
    expect(spool.delete).not.toHaveBeenCalled();

    await test.handler.cleanupAfterStore(queued);
    expect(spool.delete).toHaveBeenCalledWith({
      spoolRef: "sha256:abc",
      projectId: "project-1",
      traceId: "trace-1",
      spanId: "span-1",
    });
  });

  describe("when the spool object a command names is gone", () => {
    /** @scenario "A spooled command whose spool object is gone completes without retrying" */
    it.each(["StoredObjectNotFoundError", "ObjectNotFoundError", "NoSuchKey"])(
      "records nothing and completes on %s",
      async (errorName) => {
        const spool = new SpoolFake();
        const missing = Object.assign(new Error("not found"), { name: errorName });
        spool.read.mockRejectedValueOnce(missing);
        const test = harness(spool);

        const events = await test.handler.handle(command(commandData({ spoolRef: "spool:v2" })));

        expect(events).toEqual([]);
        expect(test.piiRedaction.redact).not.toHaveBeenCalled();
      },
    );
  });

  describe("when reading the spool object fails for another reason", () => {
    /** @scenario "A spool read that fails for another reason is retried" */
    it("rethrows so the queue retries the command", async () => {
      const spool = new SpoolFake();
      const reset = Object.assign(new Error("connection reset"), { code: "ECONNRESET" });
      spool.read.mockRejectedValueOnce(reset);
      const test = harness(spool);

      await expect(
        test.handler.handle(command(commandData({ spoolRef: "spool:v2" }))),
      ).rejects.toMatchObject({ code: "ECONNRESET" });
    });
  });

  it("rejects a spool marker when spool members is absent", async () => {
    const { handler } = harness();
    const queued = command(commandData({ spoolRef: "sha256:abc" }));

    await expect(handler.handle(queued)).rejects.toThrow("no blobStore configured");
  });

  /** @scenario A turn's usage is counted once across the worker and gateway views */
  it("preserves langwatch.reserved.skip_token_accumulation on the emitted span (usage-dedup contract)", async () => {
    // The Langy telemetry relay stamps this on mediated worker model-call
    // spans: the gateway's gen_ai span in the same trace is the meter, and
    // the trace-summary fold reads the stamp to count the usage once.
    // Stripping it would silently double every Langy turn's token/cost
    // totals.
    const input = commandData({
      span: {
        ...commandData().span,
        attributes: [
          {
            key: "langwatch.reserved.skip_token_accumulation",
            value: { stringValue: "true" },
          },
        ],
      },
    });
    const { handler } = harness();

    const events = await handler.handle(command(input));
    const spanReceivedEvent = spanReceivedEventSchema.parse(
      events.find((event) => event.type === SPAN_RECEIVED_EVENT_TYPE),
    );

    const skipAttr = spanReceivedEvent.data.span.attributes.find(
      (attribute) => attribute.key === "langwatch.reserved.skip_token_accumulation",
    );
    expect(skipAttr).toBeDefined();
    expect(skipAttr!.value).toEqual({ stringValue: "true" });
  });

  describe("given the receiver has written ingest provenance", () => {
    // The receiver's output has to survive this handler intact. Both halves
    // have been broken here before: the handler strips whole attribute
    // namespaces, so a provenance name that lands in one is deleted between
    // the receiver writing it and the span being stored.
    async function emittedResourceAfterReceiver(
      apiKeyId: string | null,
      submitted: { key: string; value: { stringValue: string } }[] = [],
    ) {
      const input = commandData({ resource: { attributes: submitted } });
      const request = { resourceSpans: [{ resource: input.resource }] };
      applyOtlpReceiverPolicy({
        request: request,
        signal: "traces",
        apiKeyId: apiKeyId,
        policy: {
          resourceAttributeKeysToRemove: [],
          resourceAttributes: [
            { key: "langwatch.source", value: { stringValue: "claude_code" } },
            { key: "langwatch.organization_id", value: { stringValue: "org_1" } },
            { key: "langwatch.origin", value: { stringValue: "coding_agent" } },
          ],
        },
      });
      input.resource = request.resourceSpans[0]!.resource;

      const { handler } = harness();
      const events = await handler.handle(command(input));
      const spanReceivedEvent = spanReceivedEventSchema.parse(
        events.find((event) => event.type === SPAN_RECEIVED_EVENT_TYPE),
      );
      return spanReceivedEvent.data.resource!.attributes;
    }

    /** @scenario The receiver-written API key id survives the ingestion pipeline */
    it("keeps the API key id on the emitted resource", async () => {
      const emitted = await emittedResourceAfterReceiver("key_abc");

      const stampedId = emitted.find((attribute) => attribute.key === "langwatch.api_key.id");
      expect(stampedId?.value.stringValue).toBe("key_abc");
    });

    it("keeps the ingest-key provenance attributes alongside it", async () => {
      const emitted = await emittedResourceAfterReceiver("key_abc");

      const source = emitted.find((attribute) => attribute.key === "langwatch.source");
      expect(source?.value.stringValue).toBe("claude_code");
    });

    /** @scenario A caller cannot forge the API key id attribute */
    it("stamps the authenticated key's id over one the payload submitted", async () => {
      const emitted = await emittedResourceAfterReceiver("key_abc", [
        { key: "langwatch.api_key.id", value: { stringValue: "key_forged" } },
      ]);

      const ids = emitted.filter((attribute) => attribute.key === "langwatch.api_key.id");
      expect(ids.map((attribute) => attribute.value.stringValue)).toEqual(["key_abc"]);
    });

    /** @scenario Legacy project key auth leaves no API key id behind */
    it("drops a submitted API key id when the request had no ApiKey row", async () => {
      const emitted = await emittedResourceAfterReceiver(null, [
        { key: "langwatch.api_key.id", value: { stringValue: "key_forged" } },
      ]);

      expect(emitted.some((attribute) => attribute.key === "langwatch.api_key.id")).toBe(false);
    });

    it("emits no API key id when the request had no ApiKey row", async () => {
      const emitted = await emittedResourceAfterReceiver(null);

      expect(emitted.some((attribute) => attribute.key === "langwatch.api_key.id")).toBe(false);
    });
  });
});
