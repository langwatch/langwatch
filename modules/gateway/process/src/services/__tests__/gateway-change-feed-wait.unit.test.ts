import { nowInstant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import type {
  GatewayChangeEventsRepository,
  GatewayChangeHead,
} from "../../repositories/gateway-change-event.repository.ts";
import { MemoryGatewayChangeEventsRepository } from "../../repositories/memory/memory.gateway-change-event.repository.ts";
import {
  mountGatewayInternalRest,
  signedGatewayRequest,
} from "../../transport/__tests__/support/gateway-internal-rest.harness.ts";
import { GatewayChangeFeedWatchService } from "../gateway-change-feed-watch.service.ts";

/** The memory feed, counting every Postgres-shaped read the long-poll makes. */
function countedFeed(overrides: { headsAfter?: GatewayChangeEventsRepository["headsAfter"] } = {}) {
  const feed = MemoryGatewayChangeEventsRepository.create();
  const reads = { since: new Map<string, number>(), scans: 0, latest: 0 };
  const changes: GatewayChangeEventsRepository = {
    append: (input) => feed.append(input),
    currentRevision: (organizationId) => feed.currentRevision(organizationId),
    since: (organizationId, since, limit) => {
      reads.since.set(organizationId, (reads.since.get(organizationId) ?? 0) + 1);
      return feed.since(organizationId, since, limit);
    },
    latestRevision: () => {
      reads.latest += 1;
      return feed.latestRevision();
    },
    headsAfter: (input) => {
      reads.scans += 1;
      return overrides.headsAfter ? overrides.headsAfter(input) : feed.headsAfter(input);
    },
  };
  return { changes, reads };
}

async function poll(
  app: ReturnType<typeof mountGatewayInternalRest>,
  input: { organizationId: string; since: number; timeoutS: number },
) {
  return app.request(
    signedGatewayRequest({
      method: "GET",
      path: `/api/internal/gateway/changes?organization_id=${input.organizationId}&since=${input.since}&timeout_s=${input.timeoutS}`,
    }),
  );
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("the /changes long-poll wait", () => {
  /** @scenario "A quiet long-poll reads its organization's feed once" */
  it("reads a quiet organization's feed once per poll", async () => {
    const { changes, reads } = countedFeed();
    const app = mountGatewayInternalRest({ changes });

    const response = await poll(app, { organizationId: "org-quiet", since: 0, timeoutS: 1 });

    expect(response.status).toBe(204);
    expect(response.headers.get("X-LangWatch-Revision")).toBe("0");
    expect(reads.since.get("org-quiet")).toBe(1);
  });

  /** @scenario "A change committed during the wait answers the waiting long-poll" */
  it("answers with a change committed while the poll waits", async () => {
    const { changes, reads } = countedFeed();
    const app = mountGatewayInternalRest({ changes });

    const started = nowInstant().epochMilliseconds;
    const pending = poll(app, { organizationId: "org-a", since: 0, timeoutS: 5 });
    await sleep(100);
    await changes.append({ organizationId: "org-a", kind: "VK_REVOKED", virtualKeyId: "vk_1" });
    const response = await pending;

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      current_revision: "1",
      changes: [{ kind: "VK_REVOKED", virtual_key_id: "vk_1", revision: "1" }],
    });
    expect(nowInstant().epochMilliseconds - started).toBeLessThan(4_000);
    expect(reads.since.get("org-a")).toBe(2);
  });

  /** @scenario "A change in another organization does not read this organization's feed" */
  it("leaves a waiting poll alone when another organization changes", async () => {
    const { changes, reads } = countedFeed();
    const app = mountGatewayInternalRest({ changes });

    const pending = poll(app, { organizationId: "org-a", since: 0, timeoutS: 2 });
    await sleep(100);
    await changes.append({ organizationId: "org-b", kind: "VK_REVOKED", virtualKeyId: "vk_2" });
    const response = await pending;

    expect(response.status).toBe(204);
    expect(reads.since.get("org-a")).toBe(1);
  });

  /** @scenario "One scan serves every long-poll waiting in the process" */
  it("runs one cross-organization scan for every waiting poll", async () => {
    const { changes, reads } = countedFeed();
    const app = mountGatewayInternalRest({ changes });
    const organizations = Array.from({ length: 20 }, (_, index) => `org-${index}`);

    const responses = await Promise.all(
      organizations.map((organizationId) => poll(app, { organizationId, since: 0, timeoutS: 3 })),
    );

    expect(responses.every((response) => response.status === 204)).toBe(true);
    for (const organizationId of organizations) {
      expect(reads.since.get(organizationId)).toBe(1);
    }
    // Before: each poll read its feed every 2s, 2 reads x 20 polls in 3s. Now ~3 scans in all.
    expect(reads.scans).toBeLessThanOrEqual(3);
    expect(reads.latest).toBe(1);
  });

  /** @scenario "A hint the feed does not confirm does not wake the poll again" */
  it("does not spin on a hint the feed does not confirm", async () => {
    const ghost: GatewayChangeHead[] = [{ organizationId: "org-a", revision: 5n }];
    const { changes, reads } = countedFeed({ headsAfter: async () => ghost });
    const app = mountGatewayInternalRest({ changes });

    const response = await poll(app, { organizationId: "org-a", since: 0, timeoutS: 3 });

    expect(response.status).toBe(204);
    expect(response.headers.get("X-LangWatch-Revision")).toBe("0");
    expect(reads.since.get("org-a")).toBe(2);
  });
});

describe("the change feed watch", () => {
  /** @scenario "A change scanned before the poll started waiting still wakes it" */
  it("answers at once for a revision the scan already saw", async () => {
    const feed = MemoryGatewayChangeEventsRepository.create();
    const watch = GatewayChangeFeedWatchService.create({ changes: feed, intervalMs: 10 });
    const soon = () => nowInstant().add({ seconds: 2 });

    const other = watch.waitForChange({ organizationId: "org-b", after: 0n, deadline: soon() });
    await sleep(30);
    await feed.append({ organizationId: "org-a", kind: "VK_REVOKED", virtualKeyId: "vk_1" });
    await sleep(50);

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
});
