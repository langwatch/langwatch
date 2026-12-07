import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { gunzipSync } from "node:zlib";

import { describe, expect, it } from "vitest";

/** @see specs/analytics/posthog-product-milestones.feature */
import type { ProductAnalyticsTarget } from "../../posthog.channel.ts";
import { HttpPostHogChannel } from "../http.posthog.channel.ts";

function countingTargets(targets: ProductAnalyticsTarget[]) {
  const reads = { count: 0 };
  const read = (): ProductAnalyticsTarget[] => {
    reads.count += 1;
    return targets;
  };

  return { reads, read };
}

/** A local stand-in for the PostHog host that keeps every event it receives. */
async function startReceiver() {
  const received: Record<string, unknown>[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const raw = Buffer.concat(chunks);
      const body = request.headers["content-encoding"] === "gzip" ? gunzipSync(raw) : raw;
      const parsed = JSON.parse(body.toString("utf8")) as { batch?: Record<string, unknown>[] };
      received.push(...(parsed.batch ?? []));
      response.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    events: () => received,
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const MILESTONE = { userId: "user_1", event: "scenario_created", properties: {} };

describe("HttpPostHogChannel", () => {
  describe("given ops names no product-analytics target", () => {
    /** @scenario "Nurturing's milestones send nothing where the deployment named no PostHog key" */
    it("builds no client, sends nothing and closes cleanly", async () => {
      const { read } = countingTargets([]);
      const channel = HttpPostHogChannel.create({ targets: read });

      channel.track(MILESTONE);

      await expect(channel.close()).resolves.toBeUndefined();
    });
  });

  describe("when nurturing composes the channel", () => {
    /** @scenario "Nurturing builds its PostHog client on its first milestone, not at boot" */
    it("asks for the targets on the first track and only once", () => {
      const { reads, read } = countingTargets([]);
      const channel = HttpPostHogChannel.create({ targets: read });
      expect(reads.count).toBe(0);

      channel.track(MILESTONE);
      channel.track(MILESTONE);

      expect(reads.count).toBe(1);
    });
  });

  describe("when a sign-up joins an earlier website visit", () => {
    it("sends the user id as the distinct id and the visitor id as the alias", async () => {
      const receiver = await startReceiver();
      const channel = HttpPostHogChannel.create({
        targets: () => [{ key: "phc_test", host: receiver.url }],
      });

      try {
        channel.alias({ userId: "user_1", alias: "019a7c2e-1b2c-7d3e-8f40-123456789abc" });
        await channel.close();

        expect(receiver.events()).toEqual([
          expect.objectContaining({
            event: "$create_alias",
            distinct_id: "user_1",
            properties: expect.objectContaining({
              distinct_id: "user_1",
              alias: "019a7c2e-1b2c-7d3e-8f40-123456789abc",
            }),
          }),
        ]);
      } finally {
        await receiver.stop();
      }
    });
  });

  describe("when the product-analytics targets cannot be read", () => {
    /** @scenario "a failing analytics call never fails the write" */
    it("returns normally", () => {
      const channel = HttpPostHogChannel.create({
        targets: () => {
          throw new Error("ops unavailable");
        },
      });

      expect(() => channel.track({ ...MILESTONE, uuid: "uuid-1" })).not.toThrow();
    });
  });
});
