import { nowInstant } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import type { GatewayChangeEventsRepository } from "../../repositories/gateway-change-event.repository.ts";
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
