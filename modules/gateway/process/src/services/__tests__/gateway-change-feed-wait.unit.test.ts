import { nowInstant } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import type {
  GatewayChangeEventsRepository,
  GatewayChangeHead,
} from "../../repositories/gateway-change-event.repository.ts";
import { MemoryGatewayChangeEventsRepository } from "../../repositories/memory/memory.gateway-change-event.repository.ts";
import { GatewayChangeFeedWatchService } from "../gateway-change-feed-watch.service.ts";

type ScanReads = Pick<GatewayChangeEventsRepository, "latestRevision" | "headsAfter">;

/** The memory feed, counting baseline reads and the scans that have finished. */
function observedFeed() {
  const feed = MemoryGatewayChangeEventsRepository.create();
  const seen = { latest: 0, scansDone: 0 };
  const changes: ScanReads = {
    latestRevision: () => {
      seen.latest += 1;
      return feed.latestRevision();
    },
    headsAfter: async (input) => {
      const heads = await feed.headsAfter(input);
      seen.scansDone += 1;
      return heads;
    },
  };
  return { feed, changes, seen };
}

/** Scan reads over rows the test commits by hand, in any revision order, failing on request. */
function handFedFeed() {
  const rows: GatewayChangeHead[] = [];
  const seen = { latest: 0, scansDone: 0 };
  const failNext = { latest: 0, scans: 0 };
  const changes: ScanReads = {
    latestRevision: async () => {
      seen.latest += 1;
      if (failNext.latest > 0) {
        failNext.latest -= 1;
        throw new Error("feed head unavailable");
      }
      return rows.reduce((high, row) => (row.revision > high ? row.revision : high), 0n);
    },
    headsAfter: async ({ after, limit }) => {
      seen.scansDone += 1;
      if (failNext.scans > 0) {
        failNext.scans -= 1;
        throw new Error("feed scan unavailable");
      }
      return rows
        .filter((row) => row.revision > after)
        .toSorted((a, b) => (a.revision < b.revision ? -1 : 1))
        .slice(0, limit);
    },
  };
  return { rows, changes, seen, failNext };
}

const soon = () => nowInstant().add({ seconds: 2 });

describe("the change feed watch", () => {
  /** @scenario "A change scanned before the poll started waiting still wakes it" */
  it("answers at once for a revision the scan already saw", async () => {
    const { feed, changes, seen } = observedFeed();
    const watch = GatewayChangeFeedWatchService.create({ changes, intervalMs: 10 });

    const other = watch.waitForChange({ organizationId: "org-b", after: 0n, deadline: soon() });
    await feed.append({ organizationId: "org-a", kind: "VK_REVOKED", virtualKeyId: "vk_1" });
    const scansBefore = seen.scansDone;
    // A scan that started after the append has finished, so revision 1 is in the cached heads.
    await vi.waitFor(() => expect(seen.scansDone).toBeGreaterThanOrEqual(scansBefore + 2));

    const started = nowInstant().epochMilliseconds;
    const wait = await watch.waitForChange({
      organizationId: "org-a",
      after: 0n,
      deadline: soon(),
    });

    expect(wait).toEqual({ outcome: "moved", head: 1n });
    expect(nowInstant().epochMilliseconds - started).toBeLessThan(50);
    await feed.append({ organizationId: "org-b", kind: "VK_REVOKED", virtualKeyId: "vk_2" });
    expect(await other).toEqual({ outcome: "moved", head: 2n });
  });

  /** @scenario "A waiter on an idle watch anchors the scan at once" */
  it("reads the baseline at once instead of after a scan interval", async () => {
    const { feed, changes, seen } = observedFeed();
    const watch = GatewayChangeFeedWatchService.create({ changes, intervalMs: 60_000 });

    const pending = watch.waitForChange({ organizationId: "org-a", after: 0n, deadline: soon() });
    await vi.waitFor(() => expect(seen.scansDone).toBe(1), { timeout: 500 });
    expect(seen.latest).toBe(1);

    await feed.append({ organizationId: "org-b", kind: "VK_REVOKED", virtualKeyId: "vk_1" });
    expect(await pending).toEqual({ outcome: "timed_out" });
  });
});

describe("the change feed watch's late commits and failures", () => {
  /** @scenario "A revision that commits after a higher one still wakes its waiters" */
  it("wakes a waiter for a lower revision that becomes visible after a higher one", async () => {
    const { rows, changes, seen } = handFedFeed();
    rows.push({ organizationId: "org-b", revision: 2n });
    const watch = GatewayChangeFeedWatchService.create({ changes, intervalMs: 10 });

    const pending = watch.waitForChange({ organizationId: "org-a", after: 0n, deadline: soon() });
    await vi.waitFor(() => expect(seen.scansDone).toBeGreaterThanOrEqual(1));
    rows.push({ organizationId: "org-a", revision: 1n });

    expect(await pending).toEqual({ outcome: "moved", head: 1n });
  });

  /** @scenario "A scan that fails keeps the watch running" */
  it("keeps scanning after a scan throws and wakes the waiter on a later commit", async () => {
    const { rows, changes, seen, failNext } = handFedFeed();
    failNext.scans = 1;
    const watch = GatewayChangeFeedWatchService.create({ changes, intervalMs: 10 });

    const pending = watch.waitForChange({ organizationId: "org-a", after: 0n, deadline: soon() });
    await vi.waitFor(() => expect(seen.scansDone).toBeGreaterThanOrEqual(1));
    rows.push({ organizationId: "org-a", revision: 1n });

    expect(await pending).toEqual({ outcome: "moved", head: 1n });
    expect(failNext.scans).toBe(0);
  });

  /** @scenario "A scan that fails keeps the watch running" */
  it("retries a baseline read that failed", async () => {
    const { rows, changes, seen, failNext } = handFedFeed();
    failNext.latest = 1;
    const watch = GatewayChangeFeedWatchService.create({ changes, intervalMs: 10 });

    const pending = watch.waitForChange({ organizationId: "org-a", after: 0n, deadline: soon() });
    await vi.waitFor(() => expect(seen.latest).toBeGreaterThanOrEqual(2));
    rows.push({ organizationId: "org-a", revision: 1n });

    expect(await pending).toEqual({ outcome: "moved", head: 1n });
  });

  /** @scenario "A waiter after a failed scan and an idle tick still anchors at once" */
  it("anchors at once after a failed scan once the watch went idle", async () => {
    const { changes, seen, failNext } = handFedFeed();
    failNext.scans = 1;
    const intervalMs = 300;
    const watch = GatewayChangeFeedWatchService.create({ changes, intervalMs });

    const shortDeadline = nowInstant().add({ milliseconds: 30 });
    const first = watch.waitForChange({
      organizationId: "org-a",
      after: 0n,
      deadline: shortDeadline,
    });
    expect(await first).toEqual({ outcome: "timed_out" });
    await vi.waitFor(() => expect(failNext.scans).toBe(0));
    expect(seen.latest).toBe(1);
    // The idle tick reads nothing, so the test lets one interval pass for it to run.
    await new Promise((resolve) => setTimeout(resolve, intervalMs + 100));

    const second = watch.waitForChange({ organizationId: "org-a", after: 0n, deadline: soon() });
    await vi.waitFor(() => expect(seen.latest).toBe(2), { timeout: intervalMs / 3 });
    expect(await second).toEqual({ outcome: "timed_out" });
  });

  /** @scenario "A wait whose deadline has passed answers at once" */
  it("times out at once without starting a scan when the deadline has passed", async () => {
    const { changes, seen } = handFedFeed();
    const watch = GatewayChangeFeedWatchService.create({ changes, intervalMs: 10 });

    const wait = await watch.waitForChange({
      organizationId: "org-a",
      after: 0n,
      deadline: nowInstant().subtract({ milliseconds: 1 }),
    });

    expect(wait).toEqual({ outcome: "timed_out" });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(seen.latest).toBe(0);
  });
});
