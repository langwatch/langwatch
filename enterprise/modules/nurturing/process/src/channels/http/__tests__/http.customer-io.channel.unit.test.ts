// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * @see enterprise/modules/nurturing/specs/email-verified-sync.feature
 * @see enterprise/modules/nurturing/specs/nurturing.feature
 */
import { describe, expect, it, vi } from "vitest";

import { HttpCustomerIoChannel } from "../http.customer-io.channel.ts";

describe("the Customer.io person update", () => {
  describe("given a call Customer.io does not take", () => {
    /** @scenario "A person Customer.io refuses is skipped and the people after them are sent" */
    it.each([
      { answer: "a 400", respond: async () => new Response("a@b.example", { status: 400 }) },
      { answer: "no answer", respond: () => Promise.reject(new Error("timed out")) },
    ])("on $answer rejects and leaves the logging to its caller", async ({ respond }) => {
      // Injected: with isolate off, a module mock misses a channel another file already loaded.
      const logError = vi.fn();
      const channel = HttpCustomerIoChannel.create({
        config: { customerIoApiKey: "sk_test" },
        fetchFn: vi.fn<typeof fetch>(respond),
        logger: { error: logError },
      });

      await expect(
        channel.updatePersonOrThrow({ userId: "refused", traits: { email_verified: true } }),
      ).rejects.toThrow("Customer.io /api/v1/customers failed");

      expect(logError).not.toHaveBeenCalled();
    });

    /** @scenario "Customer.io's refusal is logged by its length" */
    it("logs the length of the answer, never its text", async () => {
      const logError = vi.fn();
      const channel = HttpCustomerIoChannel.create({
        config: { customerIoApiKey: "sk_test" },
        fetchFn: vi.fn<typeof fetch>(async () => new Response("zq7marka", { status: 400 })),
        logger: { error: logError },
      });

      await expect(channel.batchOrThrow([])).rejects.toThrow("Customer.io /batch failed");

      expect(logError.mock.calls[0]?.[0]).toEqual({
        path: "/batch",
        status: 400,
        responseLength: 8,
      });
    });

    it("still logs one line for a batch, on the injected logger", async () => {
      const logError = vi.fn();
      const channel = HttpCustomerIoChannel.create({
        config: { customerIoApiKey: "sk_test" },
        fetchFn: vi.fn<typeof fetch>(async () => new Response("refused", { status: 400 })),
        logger: { error: logError },
      });

      await expect(channel.batchOrThrow([])).rejects.toThrow("Customer.io /batch failed");

      expect(logError).toHaveBeenCalledOnce();
    });
  });
});

/**
 * A stand-in for Customer.io's Pipelines API: without `X-Strict-Mode: 1` it answers 200.
 * Assumed, not checked against real Customer.io: a strict call with a refused key answers 401 or 403.
 */
function customerIoRefusingTheKey(status = 401): ReturnType<typeof vi.fn<typeof fetch>> {
  return vi.fn<typeof fetch>(async (_url, init) => {
    const strict = new Headers(init?.headers).get("X-Strict-Mode") === "1";
    return strict
      ? new Response(JSON.stringify({ errors: [{ reason: "unauthorized" }] }), { status })
      : new Response(JSON.stringify({ success: true }), { status: 200 });
  });
}

describe("a Customer.io key that Customer.io does not accept", () => {
  /** @scenario "A Customer.io key that Customer.io refuses fails the call instead of looking delivered" */
  it.each([
    {
      call: "batchOrThrow",
      send: (channel: HttpCustomerIoChannel) =>
        channel.batchOrThrow([{ type: "track", userId: "u1", event: "signed_up" }]),
    },
    {
      call: "trackEventOrThrow",
      send: (channel: HttpCustomerIoChannel) =>
        channel.trackEventOrThrow({ userId: "u1", event: "signed_up" }),
    },
  ])("rejects $call with the refusal, logs it and reports it", async ({ send }) => {
    const logError = vi.fn();
    const capture = vi.fn();
    const channel = HttpCustomerIoChannel.create({
      config: { customerIoApiKey: "sk_not_accepted" },
      fetchFn: customerIoRefusingTheKey(),
      logger: { error: logError },
      errorReporter: { capture },
    });

    await expect(send(channel)).rejects.toMatchObject({ status: 401 });

    expect(logError).toHaveBeenCalledWith(
      expect.objectContaining({ status: 401 }),
      expect.stringContaining("refused the API key"),
    );
    expect(capture).toHaveBeenCalledWith(
      expect.objectContaining({ status: 401 }),
      expect.objectContaining({ status: 401 }),
    );
  });

  it.each([401, 403])("logs an HTTP %i answer as a refused API key", async (status) => {
    const logError = vi.fn();
    const channel = HttpCustomerIoChannel.create({
      config: { customerIoApiKey: "sk_not_accepted" },
      fetchFn: customerIoRefusingTheKey(status),
      logger: { error: logError },
    });

    await expect(channel.batchOrThrow([])).rejects.toMatchObject({ status });

    expect(logError).toHaveBeenCalledWith(
      expect.objectContaining({ status }),
      expect.stringContaining(`refused the API key (HTTP ${status})`),
    );
  });

  it("resolves a fire-and-forget identify, but still logs and reports the refusal", async () => {
    const logError = vi.fn();
    const capture = vi.fn();
    const fetchFn = customerIoRefusingTheKey();
    const channel = HttpCustomerIoChannel.create({
      config: { customerIoApiKey: "sk_not_accepted" },
      fetchFn,
      logger: { error: logError },
      errorReporter: { capture },
    });

    await expect(
      channel.identifyUser({ userId: "u1", traits: { email: "u1@example.com" } }),
    ).resolves.toBeUndefined();

    expect(fetchFn).toHaveBeenCalledOnce();
    expect(logError).toHaveBeenCalledOnce();
    expect(capture).toHaveBeenCalledOnce();
  });

  it("asks for strict mode on every Pipelines call, and not on the Track API person update", async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => new Response("{}", { status: 200 }));
    const channel = HttpCustomerIoChannel.create({
      config: { customerIoApiKey: "sk_test" },
      fetchFn,
    });

    await channel.identifyUser({ userId: "u1", traits: {} });
    await channel.trackEvent({ userId: "u1", event: "signed_up" });
    await channel.groupUser({ userId: "u1", groupId: "o1" });
    await channel.batch([{ type: "track", userId: "u1", event: "signed_up" }]);
    await channel.updatePersonOrThrow({ userId: "u1", traits: { email_verified: true } });

    const strictByUrl = fetchFn.mock.calls.map(([url, init]) => [
      new Request(url).url.replace(/^https:\/\/[^/]+/, ""),
      new Headers(init?.headers).get("X-Strict-Mode"),
    ]);
    expect(strictByUrl).toEqual([
      ["/v1/identify", "1"],
      ["/v1/track", "1"],
      ["/v1/group", "1"],
      ["/v1/batch", "1"],
      ["/api/v1/customers/u1", null],
    ]);
  });
});
