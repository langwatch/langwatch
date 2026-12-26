/**
 * Unit coverage for HttpPollingPullerAdapter's pure-function contract, using a stub fetch
 * shimmed via `globalThis.fetch`.
 * Spec: specs/ai-governance/puller-framework/http-polling.feature
 */
import { createLoggerFactory } from "@langwatch/observability";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

import type {
  GovernanceHttpClient,
  GovernanceHttpResponse,
} from "../../channels/governance-http.channel.ts";
import { HttpPollingPullerAdapter } from "../../channels/http/http.polling.channel.ts";
import { silentIngestionPullDiagnostics } from "../../features/ingestion-pull/services/ingestion-pull-log.service.ts";

const VALID_CONFIG = {
  adapter: "http_polling" as const,
  url: "https://api.example.test/v1/audit-log",
  method: "GET" as const,
  headers: {
    Authorization: "Bearer ${{credentials.token}}",
    "X-Org": "${{ingestionSource.organizationId}}",
  },
  authMode: "header_template" as const,
  credentialRef: "test_creds",
  cursorJsonPath: "$.next_cursor",
  cursorQueryParam: "cursor",
  eventsJsonPath: "$.events",
  schedule: "*/5 * * * *",
  eventMapping: {
    source_event_id: "$.id",
    event_timestamp: "$.created_at",
    actor: "$.user.email",
    action: "$.event_type",
    target: "$.model",
    cost_usd: "$.usage.cost",
    tokens_input: "$.usage.input_tokens",
    tokens_output: "$.usage.output_tokens",
  },
};

interface FetchCall {
  url: string;
  init: Parameters<GovernanceHttpClient["fetch"]>[1];
}

let capturedCalls: FetchCall[] = [];
let responseQueue: {
  status: number;
  body: unknown;
  /** Extra response headers, for the answers whose meaning is in a header. */
  headers?: Record<string, string>;
}[] = [];

class TestHttp implements GovernanceHttpClient {
  async fetch(
    url: string,
    init: Parameters<GovernanceHttpClient["fetch"]>[1],
  ): Promise<GovernanceHttpResponse> {
    capturedCalls.push({ url, init });
    const next = responseQueue.shift();
    if (!next) throw new Error("test bug: no queued response");
    // Source headers carry the decrypted upstream secret, and `init` above
    // always asks not to follow a redirect. A fixture that queues one models
    // what a redirect-refusing transport does with it: refuse, rather than
    // hand the credential to wherever the redirect points.
    if (next.status >= 300 && next.status < 400) {
      const refused = new Error("Redirect refused");
      refused.name = "RedirectRefusedError";
      throw refused;
    }
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      statusText: next.status === 200 ? "OK" : "failed",
      json: async () => next.body,
      text: async () => JSON.stringify(next.body),
      headers: next.headers ? { get: (name: string) => next.headers![name] ?? null } : undefined,
    };
  }
}

function makeAdapter(): HttpPollingPullerAdapter {
  return HttpPollingPullerAdapter.create({ http: new TestHttp() });
}

beforeEach(() => {
  capturedCalls = [];
  responseQueue = [];
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("HttpPollingPullerAdapter", () => {
  describe("when validateConfig is called", () => {
    it("accepts a complete valid config", () => {
      const adapter = makeAdapter();
      expect(() => adapter.validateConfig(VALID_CONFIG)).not.toThrow();
    });

    it("rejects a non-URL `url` field at validate time, not runtime", () => {
      const adapter = makeAdapter();
      expect(() => adapter.validateConfig({ ...VALID_CONFIG, url: "not-a-url" })).toThrow(ZodError);
    });

    it("rejects missing required eventMapping fields", () => {
      const adapter = makeAdapter();
      const noTarget = {
        ...VALID_CONFIG,
        eventMapping: { ...VALID_CONFIG.eventMapping, target: "" },
      };
      expect(() => adapter.validateConfig(noTarget)).toThrow(ZodError);
    });

    it("rejects an unknown adapter discriminator", () => {
      const adapter = makeAdapter();
      expect(() => adapter.validateConfig({ ...VALID_CONFIG, adapter: "wrong" })).toThrow(ZodError);
    });

    it("defaults method to GET when omitted", () => {
      const adapter = makeAdapter();
      const { method: _omit, ...withoutMethod } = VALID_CONFIG;
      const parsed = adapter.validateConfig(withoutMethod);
      expect(parsed.method).toBe("GET");
    });
  });

  describe("given a request that carries the source's credential", () => {
    /**
     * The request headers carry the source's decrypted upstream secret, and
     * the transport behind `GovernanceHttpClient` follows redirects by
     * default — re-sending those headers to each host it lands on. A
     * configured endpoint that starts answering with a redirect would hand
     * the credential to wherever it points, with nothing in a pull run
     * reporting it.
     *
     * Asserted on the call rather than through a redirecting fixture on
     * purpose: the inherited default is to follow, so the only thing that
     * proves this adapter opted out is the option itself being passed.
     */
    /** @scenario "A redirect never carries the credentials onward" */
    it("tells the fetch helper not to follow redirects", async () => {
      const adapter = makeAdapter();
      responseQueue.push({
        status: 200,
        body: { events: [], next_cursor: null },
      });

      await adapter.runOnce(
        { cursor: null, credentials: { token: "secret-xyz" } },
        adapter.validateConfig(VALID_CONFIG),
      );

      expect(capturedCalls).toHaveLength(1);
      expect((capturedCalls[0]!.init as { followRedirects?: boolean }).followRedirects).toBe(false);
    });

    /**
     * A configured endpoint that redirects is a permanent property of that
     * endpoint, so retrying it only delays the error the admin needs to read.
     */
    /** @scenario "A redirect never carries the credentials onward" */
    it("fails immediately on a refused redirect instead of retrying it", async () => {
      const adapter = makeAdapter();
      responseQueue.push({ status: 302, body: {} });

      const result = await adapter.runOnce(
        { cursor: null, credentials: { token: "secret-xyz" } },
        adapter.validateConfig(VALID_CONFIG),
      );

      expect(result.errorCount).toBe(1);
      expect(capturedCalls).toHaveLength(1);
    });
  });

  describe("when runOnce reads a single page", () => {
    it("returns mapped events with cursor=null when API drains in one call", async () => {
      const adapter = makeAdapter();
      responseQueue.push({
        status: 200,
        body: {
          events: [
            {
              id: "evt-1",
              created_at: "2026-05-03T10:00:00Z",
              user: { email: "alice@acme.test" },
              event_type: "completion",
              model: "gpt-5-mini",
              usage: { cost: 0.0023, input_tokens: 50, output_tokens: 12 },
            },
            {
              id: "evt-2",
              created_at: "2026-05-03T10:01:00Z",
              user: { email: "bob@acme.test" },
              event_type: "completion",
              model: "gpt-5-mini",
              usage: { cost: 0.0011, input_tokens: 28, output_tokens: 6 },
            },
          ],
          next_cursor: null,
        },
      });

      const result = await adapter.runOnce(
        { cursor: null, credentials: { token: "secret-xyz" } },
        adapter.validateConfig(VALID_CONFIG),
      );

      expect(result.errorCount).toBe(0);
      expect(result.cursor).toBeNull();
      expect(result.events).toHaveLength(2);
      expect(result.events[0]).toMatchObject({
        source_event_id: "evt-1",
        event_timestamp: "2026-05-03T10:00:00Z",
        actor: "alice@acme.test",
        action: "completion",
        target: "gpt-5-mini",
        cost_usd: "0.0023",
        tokens_input: 50,
        tokens_output: 12,
      });
      expect(result.events[0]!.raw_payload).toContain("evt-1");
    });

    it("substitutes credentials into header templates", async () => {
      const adapter = makeAdapter();
      responseQueue.push({
        status: 200,
        body: { events: [], next_cursor: null },
      });
      await adapter.runOnce(
        {
          cursor: null,
          credentials: { token: "secret-xyz" },
          context: { organizationId: "org-acme", ingestionSourceId: "src-1" },
        },
        adapter.validateConfig(VALID_CONFIG),
      );
      const headers = capturedCalls[0]!.init!.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer secret-xyz");
      expect(headers["X-Org"]).toBe("org-acme");
    });
  });

  describe("when runOnce reads multiple pages", () => {
    it("chains calls until next_cursor is null", async () => {
      const adapter = makeAdapter();
      responseQueue.push({
        status: 200,
        body: {
          events: Array.from({ length: 3 }, (_, i) => ({
            id: `pg1-${i}`,
            created_at: "2026-05-03T10:00:00Z",
            user: { email: "x@test" },
            event_type: "completion",
            model: "m",
            usage: { cost: 0, input_tokens: 0, output_tokens: 0 },
          })),
          next_cursor: "abc123",
        },
      });
      responseQueue.push({
        status: 200,
        body: {
          events: Array.from({ length: 2 }, (_, i) => ({
            id: `pg2-${i}`,
            created_at: "2026-05-03T10:01:00Z",
            user: { email: "y@test" },
            event_type: "completion",
            model: "m",
            usage: { cost: 0, input_tokens: 0, output_tokens: 0 },
          })),
          next_cursor: null,
        },
      });

      const result = await adapter.runOnce(
        { cursor: null, credentials: { token: "x" } },
        adapter.validateConfig(VALID_CONFIG),
      );

      expect(result.events).toHaveLength(5);
      expect(result.cursor).toBeNull();
      expect(capturedCalls).toHaveLength(2);
      // Second call must include cursor query param
      expect(capturedCalls[1]!.url).toContain("cursor=abc123");
    });

    it("uses absolute next_cursor URL as-is when API returns one (Microsoft Graph pattern)", async () => {
      const adapter = makeAdapter();
      const nextLink = "https://graph.microsoft.com/v1.0/auditLogs/foo?$skiptoken=ABC";
      responseQueue.push({
        status: 200,
        body: { events: [], next_cursor: nextLink },
      });
      responseQueue.push({
        status: 200,
        body: { events: [], next_cursor: null },
      });

      await adapter.runOnce(
        { cursor: null, credentials: { token: "x" } },
        adapter.validateConfig(VALID_CONFIG),
      );

      expect(capturedCalls[1]!.url).toBe(nextLink);
    });
  });

  describe("when an error path is reached", () => {
    it("4xx fails fast — single call, errorCount=1, cursor unchanged", async () => {
      const adapter = makeAdapter();
      responseQueue.push({ status: 401, body: { error: "unauthorized" } });

      const result = await adapter.runOnce(
        { cursor: "starting-cursor", credentials: { token: "x" } },
        adapter.validateConfig(VALID_CONFIG),
      );

      expect(result.errorCount).toBe(1);
      expect(result.cursor).toBe("starting-cursor");
      expect(result.events).toHaveLength(0);
      expect(capturedCalls).toHaveLength(1); // no retry on 4xx
    });

    /** @scenario "A refusal of another service is logged by its status" */
    it.each([
      [401, "HTTP 401 (https://"],
      [503, "HTTP 503"],
    ])("logs a %i by its status", async (status, sentence) => {
      const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
      const logger = createLoggerFactory({ environment: "test" }).createLogger("http-poller");
      const diagnostics = {
        ...silentIngestionPullDiagnostics,
        error: (message: string, context: Record<string, unknown>) =>
          logger.error(context, message),
      };
      const adapter = HttpPollingPullerAdapter.create({ http: new TestHttp(), diagnostics });
      responseQueue.push(...Array.from({ length: 3 }, () => ({ status, body: {} })));

      await adapter.runOnce(
        { cursor: null, credentials: { token: "x" } },
        adapter.validateConfig(VALID_CONFIG),
      );

      const line = stdout.mock.calls.map(([chunk]) => String(chunk)).join("");
      stdout.mockRestore();
      expect(line).toContain("fetch failed (all retries exhausted)");
      expect(line).toContain(`"message":"${sentence}`);
    });

    /** @scenario "A log line names an outbound address by its origin" */
    it.each([401, 429])("names the address of a %i by its origin", async (status) => {
      const sink = vi.fn();
      const diagnostics = { info: sink, warn: sink, error: sink, capture: sink };
      const adapter = HttpPollingPullerAdapter.create({ http: new TestHttp(), diagnostics });
      responseQueue.push({ status, body: {} });

      const refusal: unknown = await adapter
        .runOnce(
          { cursor: "https://api.example.test/next/zq7marka", credentials: { token: "x" } },
          adapter.validateConfig({
            ...VALID_CONFIG,
            url: "https://user:zq7marka@api.example.test/v1/zq7marka?key=zq7marka",
          }),
        )
        .catch((error: unknown) => error);

      const fields = sink.mock.calls[0]?.[1];
      expect(fields.url).toBe("https://api.example.test");
      expect(String(fields.error ?? refusal)).toContain("(https://api.example.test)");
      expect(JSON.stringify([fields, String(fields.error), String(refusal)])).not.toContain(
        "zq7marka",
      );
    });

    it("5xx retries up to twice; if all fail, errorCount=1 + cursor unchanged", async () => {
      const adapter = makeAdapter();
      responseQueue.push({ status: 503, body: { error: "down" } });
      responseQueue.push({ status: 503, body: { error: "down" } });
      responseQueue.push({ status: 503, body: { error: "down" } });

      const result = await adapter.runOnce(
        { cursor: "starting-cursor", credentials: { token: "x" } },
        adapter.validateConfig(VALID_CONFIG),
      );

      expect(result.errorCount).toBe(1);
      expect(result.cursor).toBe("starting-cursor");
      expect(capturedCalls.length).toBeGreaterThanOrEqual(3); // initial + 2 retries
    });
  });

  describe("when cursor extraction reaches an edge case", () => {
    it("treats missing next_cursor field as drained (cursor=null)", async () => {
      const adapter = makeAdapter();
      responseQueue.push({
        status: 200,
        body: { events: [] }, // next_cursor field absent
      });
      const result = await adapter.runOnce(
        { cursor: null, credentials: { token: "x" } },
        adapter.validateConfig(VALID_CONFIG),
      );
      expect(result.cursor).toBeNull();
    });
  });

  /**
   * Spec: specs/ai-gateway/governance/ingestion-sources.feature
   * A 429 used to land in the generic 4xx branch, ending the run and
   * discarding the header saying when it's safe to retry.
   */
  describe("given a provider answering that too many requests were made", () => {
    /** @scenario "A provider that says too many requests were made is asked only once in that run" */
    it("stops the run rather than asking a second time", async () => {
      const adapter = makeAdapter();
      responseQueue.push({
        status: 429,
        body: { message: "slow down" },
        headers: { "retry-after": "120" },
      });

      await expect(
        adapter.runOnce(
          { cursor: null, credentials: { token: "secret-xyz" } },
          adapter.validateConfig(VALID_CONFIG),
        ),
      ).rejects.toThrow(/429/);

      // One queued answer, one request. A second would have emptied the queue
      // and failed with the harness's own "no queued response".
      expect(capturedCalls).toHaveLength(1);
    });

    /** @scenario "A provider that says too many requests were made is asked only once in that run" */
    it("carries away the wait the provider named", async () => {
      const adapter = makeAdapter();
      responseQueue.push({
        status: 429,
        body: { message: "slow down" },
        headers: { "retry-after": "120" },
      });

      const thrown = await adapter
        .runOnce(
          { cursor: null, credentials: { token: "secret-xyz" } },
          adapter.validateConfig(VALID_CONFIG),
        )
        .then(
          () => null,
          (error: unknown) => error,
        );

      expect(Reflect.get(thrown as object, "retryAfterMs")).toBe(120_000);
    });
  });
});
