import { createHash } from "node:crypto";

import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { RecordSpanCommandData } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

/**
 * @vitest-environment node
 * Spec: specs/trace-processing/trace-media-blob-extraction.feature
 * Fake TraceMediaStore content-addresses bytes; dedups via isDuplicate on second write.
 */
import { type EdgeMediaExtractionDeps } from "../trace-edge-media-payload.service.ts";
import { TraceMediaExtractionService } from "../trace-media-extraction.service.ts";
import type { TraceMediaStore } from "../trace-media-store.service.ts";
import {
  type EdgeMediaExtractionLogger,
  TraceSpanMediaExtractionService,
} from "../trace-span-media-extraction.service.ts";
import { fakeStoredObjects } from "./support/fake-stored-objects.support.ts";

function flags(enabled = true): FeatureFlagApi {
  return { isEnabled: async () => enabled } as never;
}

/** The real store over a Stored Objects fake that reuses by content, as ADR-002 decides. */
function fakeStore() {
  const objects = fakeStoredObjects();
  return {
    service: objects.store(),
    owners: objects.owners,
    get calls() {
      return objects.writes;
    },
  };
}

function maybeExtractSpanMedia({
  data,
  deps,
  logger,
}: {
  data: RecordSpanCommandData;
  deps: EdgeMediaExtractionDeps;
  logger: EdgeMediaExtractionLogger;
}): Promise<RecordSpanCommandData> {
  return TraceSpanMediaExtractionService.create({
    extraction: TraceMediaExtractionService.create({ store: deps.store }),
    telemetry: deps.telemetry,
    logger,
  }).extractFromSpan({ data, policy: deps });
}

function silentLogger() {
  return { info: vi.fn(), warn: vi.fn() };
}

function baseSpan(attributes: RecordSpanCommandData["span"]["attributes"] = []) {
  return {
    traceId: "trace-1",
    spanId: "span-1",
    name: "llm-call",
    kind: 1,
    startTimeUnixNano: { low: 0, high: 0 },
    endTimeUnixNano: { low: 0, high: 0 },
    attributes,
    events: [],
    links: [],
    status: { message: null, code: null },
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  } as RecordSpanCommandData["span"];
}

function baseCommand(span: RecordSpanCommandData["span"]): RecordSpanCommandData {
  return {
    tenantId: "project-1",
    span,
    resource: null,
    instrumentationScope: null,
    occurredAt: Date.now(),
  };
}

function baseDeps(overrides: Partial<EdgeMediaExtractionDeps> = {}): EdgeMediaExtractionDeps {
  return {
    featureFlags: flags(),
    hasContentDropRules: async () => false,
    telemetry: { failOpen: vi.fn() },
    store: fakeStore().service,
    ...overrides,
  };
}

function imageSpan() {
  const messages = [
    { role: "user", content: [{ type: "image_url", image_url: { url: PNG_DATA_URI } }] },
  ];
  return baseSpan([{ key: "langwatch.input", value: { stringValue: JSON.stringify(messages) } }]);
}

function storedIdOf(data: RecordSpanCommandData): string | undefined {
  return /\/api\/files\/project-1\/([^"?]+)/.exec(data.span.attributes[0]!.value.stringValue!)?.[1];
}

const PNG_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

describe("TraceSpanMediaExtractionService.extractFromSpan", () => {
  describe("given a data-URI image inside an image_url part", () => {
    /** @scenario "A data-URI image inside an image_url part is externalized" */
    it("externalizes the PNG bytes and rewrites the part to a stored reference", async () => {
      const { service } = fakeStore();
      const messages = [
        {
          role: "user",
          content: [{ type: "image_url", image_url: { url: PNG_DATA_URI } }],
        },
      ];
      const span = baseSpan([
        { key: "langwatch.input", value: { stringValue: JSON.stringify(messages) } },
      ]);
      const command = baseCommand(span);

      const result = await maybeExtractSpanMedia({
        data: command,
        deps: baseDeps({ store: service }),
        logger: silentLogger(),
      });

      const rewritten = result.span.attributes[0]!.value.stringValue!;
      expect(rewritten).not.toContain("base64");
      const parsed = JSON.parse(rewritten);
      expect(parsed[0].content[0].image_url.url).toMatch(/^\/api\/files\/project-1\//);
    });
  });

  describe("given an AI-SDK audio file part inside a span input", () => {
    /** @scenario "An AI-SDK audio file part inside a span input is externalized before staging" */
    it("externalizes the audio bytes and rewrites to an input_audio part with no inline data", async () => {
      const { service } = fakeStore();
      const messages = [
        {
          role: "user",
          content: [{ type: "file", mediaType: "audio/pcm16", data: "UGNNMTYAAAA=" }],
        },
      ];
      const span = baseSpan([
        { key: "langwatch.input", value: { stringValue: JSON.stringify(messages) } },
      ]);
      const command = baseCommand(span);

      const result = await maybeExtractSpanMedia({
        data: command,
        deps: baseDeps({ store: service }),
        logger: silentLogger(),
      });

      const rewritten = result.span.attributes[0]!.value.stringValue!;
      expect(rewritten).not.toContain("UGNNMTYAAAA=");
      const part = JSON.parse(rewritten)[0].content[0];
      expect(part.type).toBe("input_audio");
      expect(JSON.stringify(part)).not.toMatch(/base64|"data":"[A-Za-z0-9+/=]{8,}"/);
    });
  });

  describe("given a PDF file part with a filename", () => {
    /** @scenario "A PDF file part is externalized to a binary reference preserving the filename" */
    it("keeps the filename on the staged reference and drops the base64", async () => {
      const { service } = fakeStore();
      const messages = [
        {
          role: "assistant",
          content: [
            {
              type: "file",
              file: {
                filename: "report.pdf",
                file_data: "data:application/pdf;base64,JVBERi0xLjQK",
              },
            },
          ],
        },
      ];
      const span = baseSpan([
        { key: "langwatch.output", value: { stringValue: JSON.stringify(messages) } },
      ]);
      const command = baseCommand(span);

      const result = await maybeExtractSpanMedia({
        data: command,
        deps: baseDeps({ store: service }),
        logger: silentLogger(),
      });

      const rewritten = result.span.attributes[0]!.value.stringValue!;
      expect(rewritten).not.toContain("base64");
      const part = JSON.parse(rewritten)[0].content[0];
      expect(part.filename).toBe("report.pdf");
    });
  });

  describe("given media nested inside a typed-raw JSON string", () => {
    /** @scenario "Media nested inside a typed-raw JSON string is still found" */
    it("rewrites the nested JSON string in place and preserves the envelope", async () => {
      const { service } = fakeStore();
      const nestedMessages = [
        {
          role: "user",
          content: [{ type: "image_url", image_url: { url: PNG_DATA_URI } }],
        },
      ];
      const envelope = { type: "raw", value: JSON.stringify(nestedMessages) };
      const span = baseSpan([
        { key: "langwatch.input", value: { stringValue: JSON.stringify(envelope) } },
      ]);
      const command = baseCommand(span);

      const result = await maybeExtractSpanMedia({
        data: command,
        deps: baseDeps({ store: service }),
        logger: silentLogger(),
      });

      const rewritten = JSON.parse(result.span.attributes[0]!.value.stringValue!);
      expect(rewritten.type).toBe("raw");
      const innerMessages = JSON.parse(rewritten.value);
      expect(innerMessages[0].content[0].image_url.url).toMatch(/^\/api\/files\/project-1\//);
    });
  });

  describe("given media carried on a span event", () => {
    /** @scenario "Media carried on span events is externalized like span attributes" */
    it("rewrites the event attribute to reference the stored object", async () => {
      const { service } = fakeStore();
      const messages = [
        {
          role: "user",
          content: [{ type: "image_url", image_url: { url: PNG_DATA_URI } }],
        },
      ];
      const span = baseSpan([{ key: "unrelated", value: { stringValue: "no media here" } }]);
      span.events = [
        {
          timeUnixNano: { low: 0, high: 0 },
          name: "gen_ai.content.prompt",
          attributes: [{ key: "gen_ai.prompt", value: { stringValue: JSON.stringify(messages) } }],
          droppedAttributesCount: 0,
        },
      ];
      const command = baseCommand(span);

      const result = await maybeExtractSpanMedia({
        data: command,
        deps: baseDeps({ store: service }),
        logger: silentLogger(),
      });

      const rewritten = result.span.events[0]!.attributes[0]!.value.stringValue!;
      expect(rewritten).not.toContain("base64");
      expect(JSON.parse(rewritten)[0].content[0].image_url.url).toMatch(
        /^\/api\/files\/project-1\//,
      );
    });
  });

  describe("given an Anthropic image block inside a span input", () => {
    /** @scenario "An Anthropic image block inside a span input is externalized before staging" */
    it("references a stored object with no inline base64 data", async () => {
      const { service } = fakeStore();
      const messages = [
        {
          role: "user",
          content: [
            {
              type: "image",
              source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" },
            },
          ],
        },
      ];
      const span = baseSpan([
        { key: "langwatch.input", value: { stringValue: JSON.stringify(messages) } },
      ]);
      const command = baseCommand(span);

      const result = await maybeExtractSpanMedia({
        data: command,
        deps: baseDeps({ store: service }),
        logger: silentLogger(),
      });

      const rewritten = result.span.attributes[0]!.value.stringValue!;
      expect(rewritten).not.toContain("iVBORw0KGgo=");
      expect(rewritten).toMatch(/\/api\/files\/project-1\//);
    });
  });

  describe("given a Gemini inline-data part inside a span input", () => {
    /** @scenario "A Gemini inline-data part inside a span input is externalized before staging" */
    it("references a stored object with no inline base64 data", async () => {
      const { service } = fakeStore();
      const messages = [
        {
          role: "user",
          content: [{ inline_data: { mime_type: "application/pdf", data: "JVBERi0xLjQK" } }],
        },
      ];
      const span = baseSpan([
        { key: "langwatch.input", value: { stringValue: JSON.stringify(messages) } },
      ]);
      const command = baseCommand(span);

      const result = await maybeExtractSpanMedia({
        data: command,
        deps: baseDeps({ store: service }),
        logger: silentLogger(),
      });

      const rewritten = result.span.attributes[0]!.value.stringValue!;
      expect(rewritten).not.toContain("JVBERi0xLjQK");
      expect(rewritten).toMatch(/\/api\/files\/project-1\//);
    });
  });

  describe("given a GenAI blob part inside an AI SDK 7 span input", () => {
    /** @scenario "A GenAI blob part inside an AI SDK 7 span input is externalized before staging" */
    it("references a stored object with no inline base64 data", async () => {
      const { service } = fakeStore();
      const messages = [
        {
          role: "user",
          parts: [
            { type: "text", content: "What is said in this recording?" },
            {
              type: "blob",
              modality: "audio",
              mime_type: "audio/wav",
              content: "UklGRiQAAABXQVZF",
            },
          ],
        },
      ];
      const span = baseSpan([
        { key: "gen_ai.input.messages", value: { stringValue: JSON.stringify(messages) } },
      ]);
      const command = baseCommand(span);

      const result = await maybeExtractSpanMedia({
        data: command,
        deps: baseDeps({ store: service }),
        logger: silentLogger(),
      });

      const rewritten = result.span.attributes[0]!.value.stringValue!;
      expect(rewritten).not.toContain("UklGRiQAAABXQVZF");
      expect(JSON.parse(rewritten)[0].parts[1]).toMatchObject({
        type: "audio",
        source: { type: "url", value: expect.stringMatching(/^\/api\/files\/project-1\//) },
      });
    });
  });

  describe("given a GenAI blob document the read path would not show inline", () => {
    /** @scenario "A GenAI blob document the read path would not show inline is stored as a download" */
    it("stores it as a binary part with no inline base64 data", async () => {
      const { service } = fakeStore();
      const messages = [
        {
          role: "user",
          parts: [
            { type: "text", content: "Sum the second column." },
            { type: "blob", modality: "image", mime_type: "text/csv", content: "YSxiCjEsMgo=" },
          ],
        },
      ];
      const span = baseSpan([
        { key: "gen_ai.input.messages", value: { stringValue: JSON.stringify(messages) } },
      ]);

      const result = await maybeExtractSpanMedia({
        data: baseCommand(span),
        deps: baseDeps({ store: service }),
        logger: silentLogger(),
      });

      const rewritten = result.span.attributes[0]!.value.stringValue!;
      expect(rewritten).not.toContain("YSxiCjEsMgo=");
      expect(JSON.parse(rewritten)[0].parts[1]).toMatchObject({
        type: "binary",
        mimeType: "text/csv",
        url: expect.stringMatching(/^\/api\/files\/project-1\//),
      });
    });
  });

  describe("given a GenAI blob part whose content is a data URL", () => {
    /** @scenario "A GenAI blob part inside an AI SDK 7 span input is externalized before staging" */
    it("stores the bytes inside the data URL, not the URL text", async () => {
      const { service } = fakeStore();
      const png = "iVBORw0KGgoAAAANSUhEUgAAAAE=";
      const messages = [
        {
          role: "user",
          parts: [
            {
              type: "blob",
              modality: "image",
              mime_type: "image/png",
              content: `data:image/png;base64,${png}`,
            },
          ],
        },
      ];
      const span = baseSpan([
        { key: "gen_ai.input.messages", value: { stringValue: JSON.stringify(messages) } },
      ]);

      const result = await maybeExtractSpanMedia({
        data: baseCommand(span),
        deps: baseDeps({ store: service }),
        logger: silentLogger(),
      });

      const rewritten = result.span.attributes[0]!.value.stringValue!;
      const sha256 = createHash("sha256").update(Buffer.from(png, "base64")).digest("hex");
      expect(rewritten).not.toContain(png);
      expect(rewritten).toContain(`so-${sha256.slice(0, 12)}`);
    });
  });

  describe("given a recording another trace already stored", () => {
    /** @scenario "The same recording on two traces is stored once" */
    it("resolves to the same stored object with no second write and links both traces", async () => {
      const store = fakeStore();
      const deps = baseDeps({ store: store.service });
      const first = await maybeExtractSpanMedia({
        data: baseCommand(imageSpan()),
        deps,
        logger: silentLogger(),
      });
      const otherTrace = imageSpan();
      otherTrace.traceId = "trace-2";
      const second = await maybeExtractSpanMedia({
        data: baseCommand(otherTrace),
        deps,
        logger: silentLogger(),
      });

      expect(store.calls).toBe(1);
      expect(storedIdOf(second)).toBe(storedIdOf(first));
      expect(store.owners.map((owner) => owner.ownerId)).toEqual(["trace-1", "trace-2"]);
    });
  });

  describe("given a span whose export the SDK retries", () => {
    /** @scenario "A re-exported span reuses the media it stored the first time" */
    it("resolves the retried span to the same stored object with no second write", async () => {
      const store = fakeStore();
      const deps = baseDeps({ store: store.service });
      const first = await maybeExtractSpanMedia({
        data: baseCommand(imageSpan()),
        deps,
        logger: silentLogger(),
      });
      const retried = await maybeExtractSpanMedia({
        data: baseCommand(imageSpan()),
        deps,
        logger: silentLogger(),
      });

      expect(store.calls).toBe(1);
      expect(storedIdOf(retried)).toBe(storedIdOf(first));
    });
  });

  describe("given a span with inline media", () => {
    /** @scenario "Extracted media is stored on behalf of the span's trace" */
    it("stores the bytes for the trace_content purpose with the span's trace as owner", async () => {
      const store = fakeStore();
      await maybeExtractSpanMedia({
        data: baseCommand(imageSpan()),
        deps: baseDeps({ store: store.service }),
        logger: silentLogger(),
      });

      expect(store.owners).toEqual([
        expect.objectContaining({
          purpose: "trace_content",
          ownerKind: "trace",
          ownerId: "trace-1",
        }),
      ]);
    });
  });

  describe("given a span that started 20 days before it is ingested", () => {
    /** @scenario "A late span's media is retained from the span's start" */
    it("stores the bytes with the span's start time as the retention start", async () => {
      const store = fakeStore();
      const startedAtMs = Date.now() - 20 * 86_400_000;
      const span = {
        ...imageSpan(),
        startTimeUnixNano: String(BigInt(startedAtMs) * 1_000_000n),
        endTimeUnixNano: String(BigInt(startedAtMs + 1_000) * 1_000_000n),
      };

      await maybeExtractSpanMedia({
        data: baseCommand(span),
        deps: baseDeps({ store: store.service }),
        logger: silentLogger(),
      });

      expect(store.owners).toEqual([
        expect.objectContaining({ ownerId: "trace-1", retainFromMs: startedAtMs }),
      ]);
    });
  });

  describe("given the same bytes in two attributes of one span", () => {
    /** @scenario "The same bytes in two attributes of one span are stored once" */
    it("references the same stored object id from both attributes with one write", async () => {
      const store = fakeStore();
      const { service } = store;
      const messages = [
        {
          role: "user",
          content: [{ type: "image_url", image_url: { url: PNG_DATA_URI } }],
        },
      ];
      const span = baseSpan([
        { key: "langwatch.input", value: { stringValue: JSON.stringify(messages) } },
        { key: "langwatch.prompt.variables", value: { stringValue: JSON.stringify(messages) } },
      ]);
      const command = baseCommand(span);

      const result = await maybeExtractSpanMedia({
        data: command,
        deps: baseDeps({ store: service }),
        logger: silentLogger(),
      });

      expect(store.calls).toBe(1);
      const first = result.span.attributes[0]!.value.stringValue!;
      const second = result.span.attributes[1]!.value.stringValue!;
      const firstId = /\/api\/files\/project-1\/([^"?]+)/.exec(first)?.[1];
      const secondId = /\/api\/files\/project-1\/([^"?]+)/.exec(second)?.[1];
      expect(firstId).toBeTruthy();
      expect(firstId).toBe(secondId);
    });
  });

  describe("given the object store rejects writes", () => {
    /** @scenario "A storage failure falls back to inline ingestion (fail-open)" */
    it("stages the span with its original inline payload and logs the failure", async () => {
      const failingService: TraceMediaStore = {
        purpose: "trace_content",
        ownerKind: "trace",
        storeFromBytes: async () => {
          throw new Error("store unavailable");
        },
      };
      const messages = [
        {
          role: "user",
          content: [{ type: "image_url", image_url: { url: PNG_DATA_URI } }],
        },
      ];
      const original = JSON.stringify(messages);
      const span = baseSpan([{ key: "langwatch.input", value: { stringValue: original } }]);
      const command = baseCommand(span);
      const telemetry = { failOpen: vi.fn() };
      const logger = silentLogger();

      const result = await maybeExtractSpanMedia({
        data: command,
        deps: baseDeps({ store: failingService, telemetry }),
        logger,
      });

      expect(result.span.attributes[0]!.value.stringValue).toBe(original);
      expect(telemetry.failOpen).toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalled();
    });
  });

  describe("given the project's resolved policy drops span content", () => {
    /** @scenario "A project with a content-drop policy skips edge extraction" */
    it("writes no bytes to the object store and leaves the span unchanged", async () => {
      const store = fakeStore();
      const { service } = store;
      const messages = [
        {
          role: "user",
          content: [{ type: "image_url", image_url: { url: PNG_DATA_URI } }],
        },
      ];
      const original = JSON.stringify(messages);
      const span = baseSpan([{ key: "langwatch.input", value: { stringValue: original } }]);
      const command = baseCommand(span);

      const result = await maybeExtractSpanMedia({
        data: command,
        deps: baseDeps({ store: service, hasContentDropRules: async () => true }),
        logger: silentLogger(),
      });

      expect(store.calls).toBe(0);
      expect(result.span.attributes[0]!.value.stringValue).toBe(original);
    });
  });

  describe("given the feature flag is disabled for the project", () => {
    /** @scenario "The flag disabled keeps ingestion byte-identical to today" */
    it("stages the original inline payload and creates no stored object", async () => {
      const store = fakeStore();
      const { service } = store;
      const messages = [
        {
          role: "user",
          content: [{ type: "image_url", image_url: { url: PNG_DATA_URI } }],
        },
      ];
      const original = JSON.stringify(messages);
      const span = baseSpan([{ key: "langwatch.input", value: { stringValue: original } }]);
      const command = baseCommand(span);

      const result = await maybeExtractSpanMedia({
        data: command,
        deps: baseDeps({ store: service, featureFlags: flags(false) }),
        logger: silentLogger(),
      });

      expect(store.calls).toBe(0);
      expect(result.span.attributes[0]!.value.stringValue).toBe(original);
      expect(result).toBe(command);
    });
  });

  describe("given a span whose media was already externalized at the edge", () => {
    /** @scenario "A queue retry after extraction re-stages the already-rewritten command" */
    it("is a no-op the second time extraction runs over it", async () => {
      const store = fakeStore();
      const { service } = store;
      const messages = [
        {
          role: "user",
          content: [{ type: "image_url", image_url: { url: PNG_DATA_URI } }],
        },
      ];
      const span = baseSpan([
        { key: "langwatch.input", value: { stringValue: JSON.stringify(messages) } },
      ]);
      const command = baseCommand(span);
      const deps = baseDeps({ store: service });

      const firstPass = await maybeExtractSpanMedia({
        data: command,
        deps,
        logger: silentLogger(),
      });
      expect(store.calls).toBe(1);

      // Simulates a group-queue retry re-running the hook over the
      // already-rewritten command (idempotent PUT, no marker left to find).
      const secondPass = await maybeExtractSpanMedia({
        data: firstPass,
        deps,
        logger: silentLogger(),
      });

      expect(store.calls).toBe(1);
      expect(secondPass.span.attributes[0]!.value.stringValue).toBe(
        firstPass.span.attributes[0]!.value.stringValue,
      );
    });
  });
});
