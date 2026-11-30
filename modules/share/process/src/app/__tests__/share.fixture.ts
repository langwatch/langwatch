import { UnauthorizedError } from "@langwatch/api/rest";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataRetentionApi, PinnedTrace } from "@langwatch/data-retention-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import {
  ImageProxyRateLimitedError,
  type StoredObjectApi,
} from "@langwatch/stored-object-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { vi } from "vitest";

/** Every audience check permits, so a scoped link resolves without a directory. */
export function createShareTestAuthz(permitted = true): AuthzApi {
  return Object.assign(createApiFixture<AuthzApi>(), {
    getDecision: vi.fn(async () => ({ permitted })),
    isOnEngine: vi.fn(async () => false),
    attachResourceGrant: vi.fn(async () => void 0),
    revokeResourceGrants: vi.fn(async () => void 0),
  });
}

function pin(projectId: string, traceId: string): PinnedTrace {
  return {
    id: `pin_${traceId}`,
    projectId,
    traceId,
    userId: null,
    source: "share",
    reason: null,
    createdAt: new Date(0),
  };
}

export function createShareTestDataRetention(): DataRetentionApi {
  return Object.assign(createApiFixture<DataRetentionApi>(), {
    pin: vi.fn(async ({ projectId, traceId }: { projectId: string; traceId: string }) =>
      pin(projectId, traceId),
    ),
    autoPin: vi.fn(async ({ projectId, traceId }: { projectId: string; traceId: string }) =>
      pin(projectId, traceId),
    ),
    autoUnpin: vi.fn(async () => void 0),
    unpin: vi.fn(async () => void 0),
    findPin: vi.fn(async () => null),
    listByProject: vi.fn(async () => []),
  });
}

/** Both kill switches open, so a mint is only ever refused by the test that closes one. */
export function createShareTestProjects(): ProjectApi {
  return Object.assign(createApiFixture<ProjectApi>(), {
    findTraceSharingConfig: vi.fn(async () => ({ orgEnabled: true, projectEnabled: true })),
  });
}

/** A picture the fake relays: four bytes of PNG header. */
export const SHARE_TEST_PICTURE = new Uint8Array([137, 80, 78, 71]);

/**
 * Stored-object's picture seals, as share sees them: a seal reads `seal.<link>.<project>` and
 * relays a PNG; `limited.<link>.<project>` is past its allowance (429); one naming no link does
 * not open. Records every open with its caller, every relay and every seal asked.
 */
export function createShareTestStoredObjects() {
  const relayed: string[] = [];
  const opened: { sig: string; callerAddress: string | null }[] = [];
  const sealed: { shareId: string; projectId: string; notAfter: Date | null }[] = [];
  const api = createApiFixture<StoredObjectApi>({
    sealImageProxyAddresses: async ({ shareId, projectId, notAfter, urls }) => {
      sealed.push({ shareId, projectId, notAfter });
      return Object.fromEntries(urls.map((url) => [url, `seal.${shareId}.${projectId}`]));
    },
    openImageProxySeal: async ({ sig, callerAddress }) => {
      opened.push({ sig, callerAddress });
      const [kind, shareId, projectId] = sig.split(".");
      if (kind === "limited") throw new ImageProxyRateLimitedError(30_000);
      if (kind !== "seal" || !shareId || !projectId) {
        throw new UnauthorizedError("unauthenticated");
      }
      return { shareId, projectId };
    },
    proxySignedImage: async ({ sig }) => {
      relayed.push(sig);
      return new Response(SHARE_TEST_PICTURE, { headers: { "Content-Type": "image/png" } });
    },
  });

  return Object.assign(api, { relayed, opened, sealed });
}
