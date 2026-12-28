import dns from "node:dns/promises";

import { DispatchError } from "@langwatch/eventing";
import { Response as FenceResponse } from "undici";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@langwatch/egress", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchValidatedDestination: vi.fn(),
}));

import {
  EGRESS_DESTINATION_REFUSED_MESSAGE,
  createSsrfUrlValidator,
  fetchValidatedDestination,
  RedirectRefusedError,
  type SsrfValidationResult,
} from "@langwatch/egress";

import { HttpDestinationChannel, sendHttpDestination } from "../http.destination.channel.ts";

/**
 * Spec: modules/webhook/specs/webhook-egress.feature
 * What the sender does with the ANSWER: response caps, teardown, and
 * retry-worthy failures. Fence stubbed; real fence: network unit test.
 */

const mockedFetch = vi.mocked(fetchValidatedDestination);

const validated: SsrfValidationResult = {
  type: "resolved",
  originalUrl: "https://example.com/hook",
  hostname: "example.com",
  port: 443,
  protocol: "https:",
  path: "/hook",
  resolvedIp: "93.184.216.34",
};

const validateUrl = async () => validated;

const send = (overrides?: { maxResponseBytes?: number }) =>
  sendHttpDestination({
    url: "https://example.com/hook",
    body: "{}",
    contextLabel: "test",
    validateUrl,
    tls: { rejectUnauthorized: true },
    ...overrides,
  });

/** A REAL Response, so `body` is a real stream — the sender reads the stream, not `text()`. */
function fetchResolves(status: number, text: string, headers?: Record<string, string>) {
  mockedFetch.mockResolvedValue(new FenceResponse(text, { status, headers }));
}

/** A body that never ends — the shape a hostile receiver uses to stream forever. */
function endlessBody(): {
  stream: ReadableStream<Uint8Array>;
  wasCancelled: () => boolean;
} {
  let cancelled = false;
  const chunk = new TextEncoder().encode("x".repeat(8 * 1024));
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(chunk);
    },
    cancel() {
      cancelled = true;
    },
  });
  return { stream, wasCancelled: () => cancelled };
}

afterEach(() => vi.clearAllMocks());

describe("sendHttpDestination", () => {
  describe("when the receiver answers", () => {
    /** @scenario "The response body is read only as far as the cap and then cancelled" */
    it("returns the status and the body", async () => {
      fetchResolves(200, "ok-body");

      await expect(send()).resolves.toMatchObject({ status: 200, body: "ok-body" });
    });

    /** @scenario "A failed attempt keeps the receiver's response for debugging" */
    it("keeps the name but redacts the value of a credential-bearing response header", async () => {
      fetchResolves(401, "nope", {
        "WWW-Authenticate": 'Bearer realm="x", nonce="secret-nonce"',
        "x-request-id": "req-1",
      });

      const result = await send();

      // The name is the debugging signal; the value can be a live credential,
      // and the delivery log shows stored headers to every drawer reader.
      expect(result.responseHeaders).toMatchObject({
        "www-authenticate": "[redacted]",
        "x-request-id": "req-1",
      });
    });

    /** @scenario "A failed attempt keeps the receiver's response for debugging" */
    it("redacts a legacy Set-Cookie2 value the same as Set-Cookie", async () => {
      fetchResolves(401, "nope", {
        "Set-Cookie2": 'session="live-session-value"; Version="1"',
        "x-request-id": "req-2",
      });

      const result = await send();

      expect(result.responseHeaders).toMatchObject({
        "set-cookie2": "[redacted]",
        "x-request-id": "req-2",
      });
    });

    /** @scenario "The response body is read only as far as the cap and then cancelled" */
    it("caps an oversized response body at sixty-four kibibytes", async () => {
      fetchResolves(200, "x".repeat(100_000));

      await expect(send()).resolves.toMatchObject({ body: "x".repeat(64 * 1024) });
    });

    /** @scenario "A slow receiver is abandoned at the timeout, retryably" */
    it("bounds the request with a deadline and socket-level backstops", async () => {
      fetchResolves(200, "ok");

      await send();

      const init = mockedFetch.mock.calls[0]![1]!;
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(init.headersTimeoutMs).toBe(10_000);
      expect(init.bodyTimeoutMs).toBe(10_000);
      expect(init.followRedirects).toBe(false);
    });

    /** @scenario "Server errors retry, everything else that is not success is terminal" */
    it("reports the receiver's own back-off when it sent one", async () => {
      fetchResolves(429, "slow down", { "retry-after": "120" });

      await expect(send()).resolves.toMatchObject({ status: 429, retryAfterMs: 120_000 });
    });

    /** @scenario "The response body is read only as far as the cap and then cancelled" */
    it("keeps an empty snippet when the body cannot be read at all", async () => {
      const failing = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(new Error("stream error"));
        },
      });
      mockedFetch.mockResolvedValue(new FenceResponse(failing, { status: 200 }));

      await expect(send()).resolves.toMatchObject({ status: 200, body: "" });
    });

    /** @scenario "The response body is read only as far as the cap and then cancelled" */
    it("keeps an empty snippet when there is no body at all", async () => {
      mockedFetch.mockResolvedValue(new FenceResponse(null, { status: 204 }));

      await expect(send()).resolves.toMatchObject({ status: 204, body: "" });
    });
  });

  describe("when the receiver streams a body that never ends", () => {
    /** @scenario "The response body is read only as far as the cap and then cancelled" */
    it("stops at the cap and tears the transfer down instead of draining it", async () => {
      const { stream, wasCancelled } = endlessBody();
      mockedFetch.mockResolvedValue(new FenceResponse(stream, { status: 200 }));

      const result = await send();

      expect(result.body.length).toBe(64 * 1024);
      expect(wasCancelled()).toBe(true);
    });
  });

  describe("when the caller raises the cap to parse a large body", () => {
    /** @scenario "The response body is read only as far as the cap and then cancelled" */
    it("keeps the whole body up to the raised cap and truncates past it", async () => {
      const payload = JSON.stringify({ items: "y".repeat(200_000) });
      fetchResolves(200, payload);

      const parsed = await send({ maxResponseBytes: 1024 * 1024 });
      expect(parsed.body).toBe(payload);

      mockedFetch.mockClear();
      fetchResolves(200, "z".repeat(300_000));
      const truncated = await send({ maxResponseBytes: 128 * 1024 });
      expect(truncated.body.length).toBe(128 * 1024);
    });
  });

  describe("when the request fails before an answer exists", () => {
    /** @scenario "A slow receiver is abandoned at the timeout, retryably" */
    it("classifies a connection failure as retryable", async () => {
      mockedFetch.mockRejectedValue(new Error("ECONNRESET"));

      const error = (await send().catch((err: unknown) => err)) as DispatchError;

      expect(error).toBeInstanceOf(DispatchError);
      expect(error.retryable).toBe(true);
      expect(error.message).toContain("test");
    });

    /** @scenario "A slow receiver is abandoned at the timeout, retryably" */
    it("keeps a connection failure retryable when the host's own name reads like a refusal", async () => {
      mockedFetch.mockRejectedValue(
        new Error(
          "Connection refused - is the server running at private-metadata.example.com:443?",
        ),
      );

      const error = (await sendHttpDestination({
        url: "https://private-metadata.example.com/hook",
        body: "{}",
        contextLabel: "test",
        validateUrl,
        tls: { rejectUnauthorized: true },
      }).catch((err: unknown) => err)) as DispatchError;

      expect(error.retryable).toBe(true);
    });

    /** @scenario "A send refuses a fenced address before it opens a connection" */
    it("keeps a refused redirect terminal whatever the host is called", async () => {
      mockedFetch.mockRejectedValue(
        new RedirectRefusedError(
          "Redirects are not followed for this destination — the endpoint must answer directly.",
        ),
      );

      const error = (await sendHttpDestination({
        url: "https://followed/hook",
        body: "{}",
        contextLabel: "test",
        validateUrl,
        tls: { rejectUnauthorized: true },
      }).catch((err: unknown) => err)) as DispatchError;

      expect(error.retryable).toBe(false);
    });

    /** @scenario "A send refuses a fenced address before it opens a connection" */
    it.each([
      "URL blocked: resolves to a private IP",
      "Access to cloud metadata endpoints is not allowed for security reasons",
      "Redirects are not followed for this destination — the endpoint must answer directly.",
      "Too many redirects (max 10)",
      "This hostname resolves to a private or localhost IP address, which is not allowed for security reasons",
      EGRESS_DESTINATION_REFUSED_MESSAGE,
    ])(
      "classifies the fence refusal %#, which never becomes valid on retry, as terminal",
      async (message) => {
        mockedFetch.mockRejectedValue(new Error(message));

        const error = (await send().catch((err: unknown) => err)) as DispatchError;

        expect(error.retryable).toBe(false);
      },
    );
  });
});

describe("the live HTTP channel over the packaged fence", () => {
  describe("when the resolver fails to answer for the endpoint's name", () => {
    afterEach(() => vi.restoreAllMocks());

    /** @scenario "A resolver that fails to answer is not a refusal" */
    it.each(["hooks.example.com", "private-hooks.example.com"])(
      "fails retryably for %s, so the delivery is tried again",
      async (host) => {
        mockedFetch.mockClear();
        vi.spyOn(dns, "resolve").mockRejectedValue(
          Object.assign(new Error(`queryA ETIMEOUT ${host}`), { code: "ETIMEOUT" }),
        );

        const error = (await HttpDestinationChannel.create({ permitsSelfSignedOptIn: false })
          .send({
            url: `https://${host}/spend`,
            body: "{}",
            contextLabel: "test",
            validateUrl: createSsrfUrlValidator({ blockLocal: true, allowedHosts: [] }),
          })
          .catch((err: unknown) => err)) as DispatchError;

        expect(error).toBeInstanceOf(DispatchError);
        expect(error.retryable).toBe(true);
        expect(mockedFetch).not.toHaveBeenCalled();
      },
    );
  });

  describe("when asked to send to a private address", () => {
    /** @scenario "The live HTTP channel refuses a private address terminally" */
    it("refuses it permanently before any connection", async () => {
      mockedFetch.mockClear();

      const error = (await HttpDestinationChannel.create({ permitsSelfSignedOptIn: false })
        .send({
          url: "https://10.0.0.1/hooks/spend",
          body: "{}",
          contextLabel: "test",
          validateUrl: createSsrfUrlValidator({ blockLocal: true, allowedHosts: [] }),
        })
        .catch((err: unknown) => err)) as DispatchError;

      expect(error).toBeInstanceOf(DispatchError);
      expect(error.retryable).toBe(false);
      expect(mockedFetch).not.toHaveBeenCalled();
    });
  });
});
