/**
 * @vitest-environment node
 * The /changes long-poll through the REST door, protocol and shared scan over the memory feed.
 * Spec: modules/gateway/specs/gateway-change-feed-wait.feature
 */
import { nowInstant } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import type {
  GatewayChangeEventsRepository,
  GatewayChangeHead,
} from "../../repositories/gateway-change-event.repository.ts";
import { MemoryGatewayChangeEventsRepository } from "../../repositories/memory/memory.gateway-change-event.repository.ts";
import {
  mountGatewayInternalRest,
  signedGatewayRequest,
} from "../../transport/__tests__/support/gateway-internal-rest.harness.ts";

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
    await vi.waitFor(() => expect(reads.since.get("org-a")).toBe(1));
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
    await vi.waitFor(() => expect(reads.since.get("org-a")).toBe(1));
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
    // Each poll reading its own feed every 2s would be 40 reads in 3s; one scan at once, then 1/s.
    expect(reads.scans).toBeLessThanOrEqual(4);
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
