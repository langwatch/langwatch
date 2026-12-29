/**
 * @vitest-environment node
 * `POST /api/rum/v1/traces` over the installed app, the collector stubbed at `fetch`.
 */
import {
  bindMiddlewareContext,
  callerAddressContext,
  canonicalErrorResponse,
  createRestRuntime,
} from "@langwatch/api/rest";
import { RUM_MAX_BODY_BYTES, RUM_SERVICE_NAME } from "@langwatch/react-rum/constants";
import { RumApi } from "@langwatch/rum-contract";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  APP_BASE_URL,
  COLLECTOR_ENDPOINT,
  exportWith,
  rumInstallation,
} from "../../app/__tests__/rum.fixture.ts";
import { RUM_PER_CALLER_PER_MINUTE } from "../../rules/rum-ingest.rules.ts";
import { rumRest } from "../rum.rest.ts";

async function door({
  hasCollector = true,
  collectorHeaders,
  callerAddress = null,
  appBaseUrl = APP_BASE_URL,
}: Readonly<{
  hasCollector?: boolean;
  collectorHeaders?: string;
  callerAddress?: string | null;
  appBaseUrl?: string;
}> = {}) {
  const collector = vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 200 }),
  );
  vi.stubGlobal("fetch", collector);
  const runtime = await rumInstallation({
    collectorEndpoint: hasCollector ? COLLECTOR_ENDPOINT : undefined,
    collectorHeaders,
    appBaseUrl,
  }).boot();
  const api = runtime.service(RumApi);
  const hono = createRestRuntime({
    authorization: restTestAuthorization(),
    identity: {
      authenticate: () => {
        throw new Error("The ingest door is public.");
      },
      identify: () => ({ actor: null, scope: null }),
    },
  }).mount(rumRest.router(), {
    app: () => api,
    onError: canonicalErrorResponse,
    middlewareContext: [bindMiddlewareContext(callerAddressContext, () => callerAddress)],
  });

  return {
    collector,
    post: (body: string, headers: Record<string, string> = {}) =>
      hono.fetch(
        new Request("http://api.test/api/rum/v1/traces", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: new URL(appBaseUrl).origin,
            ...headers,
          },
          body,
        }),
      ),
  };
}

function urlOf(input: RequestInfo | URL | undefined): string | undefined {
  if (input instanceof URL) return input.href;
  if (typeof input === "string") return input;
  return input?.url;
}

function forwarded(
  collector: ReturnType<
    typeof vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>
  >,
) {
  const [input, init] = collector.mock.calls[0] ?? [];
  const body = init?.body;
  return {
    url: urlOf(input),
    headers: new Headers(init?.headers),
    body: typeof body === "string" ? JSON.parse(body) : undefined,
  };
}

describe("POST /api/rum/v1/traces", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("given a collector that expects a bearer token", () => {
    /** @scenario "An accepted report is forwarded with the collector's headers" */
    it("answers 202 and forwards to the traces address with the configured headers", async () => {
      const { collector, post } = await door({
        collectorHeaders: "Authorization=Bearer abc123,x-scope=team",
      });

      const response = await post(exportWith(1));

      expect(response.status).toBe(202);
      expect(await response.text()).toBe("");
      await vi.waitFor(() => expect(collector).toHaveBeenCalledOnce());
      const sent = forwarded(collector);
      expect(sent.url).toBe(`${COLLECTOR_ENDPOINT}/v1/traces`);
      expect(sent.headers.get("authorization")).toBe("Bearer abc123");
      expect(sent.headers.get("x-scope")).toBe("team");
      expect(sent.headers.get("content-type")).toBe("application/json");
      expect(sent.body.resourceSpans[0].resource.attributes).toContainEqual({
        key: "service.name",
        value: { stringValue: RUM_SERVICE_NAME },
      });
    });
  });

  describe("given a deployment that names no collector", () => {
    it("answers 404 rum_ingest_disabled", async () => {
      const { collector, post } = await door({ hasCollector: false });

      const response = await post(exportWith(1));

      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: "rum_ingest_disabled" });
      expect(collector).not.toHaveBeenCalled();
    });
  });

  describe("when the body is over the byte cap", () => {
    /** @scenario "A report over the byte cap is refused before it is read whole" */
    it("answers 413 rum_payload_too_large and forwards nothing", async () => {
      const { collector, post } = await door();

      const response = await post("x".repeat(RUM_MAX_BODY_BYTES + 1_000));

      expect(response.status).toBe(413);
      expect(await response.json()).toMatchObject({ code: "rum_payload_too_large" });
      expect(collector).not.toHaveBeenCalled();
    });
  });

  describe("when one address sends a new session header on every report", () => {
    /** @scenario "A new session header each time does not reset the address's budget" */
    it("refuses every report past the address's budget", async () => {
      const { post } = await door({ callerAddress: "203.0.113.9" });
      const session = (index: number) => ({ "x-langwatch-rum-session": `visit-${index}` });

      const statuses: number[] = [];
      for (let index = 0; index < 305; index++) {
        statuses.push((await post(exportWith(1), session(index))).status);
      }

      expect(statuses.slice(300)).toEqual([429, 429, 429, 429, 429]);
      expect(statuses.slice(0, 300).every((status) => status === 202)).toBe(true);
      expect(RUM_PER_CALLER_PER_MINUTE).toBe(300);
    });
  });

  describe("when an office behind one address loads pages together", () => {
    /** @scenario "An office behind one address loading pages together is not refused" */
    it("accepts the boot report and the exporter batch of 150 page loads", async () => {
      const { post } = await door({ callerAddress: "203.0.113.9" });
      const statuses: number[] = [];

      for (let page = 0; page < 150; page++) {
        const beacon = {
          "content-type": "text/plain;charset=UTF-8",
          origin: "null",
          "sec-fetch-site": "same-origin",
        };
        statuses.push((await post(exportWith(1), beacon)).status);
        statuses.push(
          (await post(exportWith(20), { origin: "null", "sec-fetch-site": "same-origin" })).status,
        );
      }

      expect(statuses).toHaveLength(300);
      expect(statuses.every((status) => status === 202)).toBe(true);
    });
  });

  describe("when a span's trace id is all zeros", () => {
    /** @scenario "A report with a malformed id answers 400 before anything is forwarded" */
    it("answers 400 rum_payload_invalid and forwards nothing", async () => {
      const { collector, post } = await door();
      const body = JSON.stringify({
        resourceSpans: [
          { scopeSpans: [{ spans: [{ traceId: "0".repeat(32), spanId: "b7ad6b7169203331" }] }] },
        ],
      });

      const response = await post(body);

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "rum_payload_invalid" });
      expect(collector).not.toHaveBeenCalled();
    });
  });

  describe("when a report names another site as its origin", () => {
    /** @scenario "A report from another site is refused" */
    it("answers 403 cross_origin_refused and forwards nothing", async () => {
      const { collector, post } = await door();

      const response = await post(exportWith(1), { origin: "https://elsewhere.example" });

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "cross_origin_refused" });
      expect(collector).not.toHaveBeenCalled();
    });
  });

  describe("given a deployment on its own domain", () => {
    /** @scenario "A deployment on its own domain accepts reports from its own pages" */
    it("accepts its own pages and refuses the default local address", async () => {
      const { post } = await door({ appBaseUrl: "https://langwatch.acme.example" });

      const own = await post(exportWith(1), { origin: "https://langwatch.acme.example" });
      const local = await post(exportWith(1), { origin: "http://localhost:5560" });

      expect(own.status).toBe(202);
      expect(local.status).toBe(403);
      expect(await local.json()).toMatchObject({ code: "cross_origin_refused" });
    });
  });

  describe("when the app's beacon arrives under the shell's referrer policy", () => {
    /** @scenario "The app's own beacon is accepted under the shell's referrer policy" */
    it("accepts Origin null with no Referer when the browser says same-origin", async () => {
      const { collector, post } = await door();

      const response = await post(exportWith(1), {
        "content-type": "text/plain;charset=UTF-8",
        origin: "null",
        "sec-fetch-site": "same-origin",
      });

      expect(response.status).toBe(202);
      await vi.waitFor(() => expect(collector).toHaveBeenCalledOnce());
    });
  });

  describe("when callers with no session forge a different forwarded-for chain each time", () => {
    /** @scenario "Browser telemetry ingest counts the resolved address" */
    /** @scenario "A caller is named by its resolved address, not by its headers" */
    it("counts every report against the one resolved address", async () => {
      const { post } = await door({ callerAddress: "203.0.113.9" });
      const forged = (index: number) => ({ "x-forwarded-for": `198.51.100.${index % 250}` });

      for (let index = 0; index < RUM_PER_CALLER_PER_MINUTE; index++) {
        expect((await post(exportWith(1), forged(index))).status).toBe(202);
      }
      const refused = await post(exportWith(1), forged(RUM_PER_CALLER_PER_MINUTE));

      expect(refused.status).toBe(429);
      expect(await refused.json()).toMatchObject({ code: "rum_rate_limited" });
    });
  });

  describe("when the body is not an OTLP export", () => {
    it("answers 400 rum_payload_invalid", async () => {
      const { post } = await door();

      const response = await post("<html>");

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "rum_payload_invalid" });
    });
  });
  describe("when the loading screen's boot report arrives as a beacon", () => {
    /** @scenario "A boot report sent as plain text is accepted" */
    it("accepts a text/plain body without a session header and forwards the boot span", async () => {
      const { collector, post } = await door({ callerAddress: "203.0.113.9" });
      const bootReport = JSON.stringify({
        resourceSpans: [
          {
            resource: { attributes: [] },
            scopeSpans: [
              {
                scope: { name: "@langwatch/boot-report" },
                spans: [
                  {
                    traceId: "46c1a37d1eba313ce84da784108d3881",
                    spanId: "ac69be760518574e",
                    name: "boot",
                    kind: 1,
                    startTimeUnixNano: "1795023586913000000",
                    endTimeUnixNano: "1795023594913000000",
                    attributes: [
                      { key: "langwatch.boot.outcome", value: { stringValue: "stalled" } },
                    ],
                    status: { code: 2 },
                  },
                ],
              },
            ],
          },
        ],
      });

      const response = await post(bootReport, { "content-type": "text/plain;charset=UTF-8" });

      expect(response.status).toBe(202);
      await vi.waitFor(() => expect(collector).toHaveBeenCalledOnce());
      const sent = forwarded(collector);
      expect(sent.body.resourceSpans[0].scopeSpans[0].spans[0].name).toBe("boot");
      expect(sent.body.resourceSpans[0].resource.attributes).toContainEqual({
        key: "service.name",
        value: { stringValue: RUM_SERVICE_NAME },
      });
    });
  });
});
