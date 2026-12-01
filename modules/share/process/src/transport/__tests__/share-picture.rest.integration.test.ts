/**
 * @vitest-environment node
 * `GET /api/share/picture?sig=`: a share page's outside picture, for a browser with no session,
 * served only while the link its seal names is still live.
 */
import type { Authorize } from "@langwatch/api/access";
import { SessionReader } from "@langwatch/api/hosting";
import {
  bindMiddlewareContext,
  BrowserSessionIdentity,
  callerAddressContext,
  canonicalErrorResponse,
  createRestRuntime,
} from "@langwatch/api/rest";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createShareTestAuthz,
  createShareTestDataRetention,
  createShareTestProjects,
  createShareTestStoredObjects,
  SHARE_TEST_PICTURE,
} from "../../app/__tests__/share.fixture.ts";
import { MemoryShareRepositories } from "../../repositories/memory/memory.share.repositories.ts";
import { ShareService } from "../../services/share.service.ts";
import { sharePictureRest } from "../share-picture.rest.ts";

const CAT = "https://pics.test/cat.png";
const PROJECT_ID = "project-1";

function door() {
  const repositories = MemoryShareRepositories.create();
  const pictures = createShareTestStoredObjects();
  const shares = ShareService.create({
    repository: repositories.shares,
    dataRetention: createShareTestDataRetention(),
    permissions: createShareTestAuthz(),
    projects: createShareTestProjects(),
    cache: repositories.cache,
    pictures,
  });
  const identity = BrowserSessionIdentity.create({
    sessions: SessionReader.create({ verify: async () => null }),
    authz: createApiFixture<Authorize>({
      getDecision: async () => ({ permitted: false, organizationRole: null }),
      getPlatformDecision: async () => ({ permitted: false }),
    }),
    publicBaseUrl: void 0,
  });
  const runtime = createRestRuntime({
    authorization: restTestAuthorization(),
    identity,
    doors: { browser: identity },
  });
  const hono = runtime.mount(sharePictureRest.router(), {
    app: () => ({ proxyPicture: (input) => shares.proxyPicture(input) }),
    onError: canonicalErrorResponse,
    // Stands in for the door's resolved address, which an in-process request does not carry.
    middlewareContext: [
      bindMiddlewareContext(callerAddressContext, (request) =>
        request.headers.get("x-test-address"),
      ),
    ],
  });

  /** The address the share page hands its viewer for CAT, while the link is live. */
  const addressOf = async (shareId: string): Promise<string> => {
    const addresses = await shares.getPictureAddresses({
      shareId,
      projectId: PROJECT_ID,
      urls: [CAT],
    });
    expect(addresses[CAT]).toMatch(/^\/api\/share\/picture\?sig=/);
    return addresses[CAT] ?? "";
  };
  /** Asked as the viewer's browser asks: no session, from one network address. */
  const open = async (address: string, from = "203.0.113.9"): Promise<Response> =>
    hono.fetch(new Request(`http://api.test${address}`, { headers: { "x-test-address": from } }));

  return { shares, pictures, addressOf, open };
}

describe("GET /api/share/picture", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("given a live link", () => {
    it("serves the picture its seal names to a browser with no session", async () => {
      const { shares, pictures, addressOf, open } = door();
      const link = await shares.createShare({
        projectId: PROJECT_ID,
        resourceType: "TRACE",
        resourceId: "trace-1",
      });

      const response = await open(await addressOf(link.id));

      expect(response.status).toBe(200);
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(SHARE_TEST_PICTURE);
      expect(pictures.relayed).toHaveLength(1);
    });

    /** @scenario "A share picture asked past its allowance is refused before the link is read" */
    it("counts each ask against the network address the door resolved", async () => {
      const { shares, pictures, addressOf, open } = door();
      const link = await shares.createShare({
        projectId: PROJECT_ID,
        resourceType: "TRACE",
        resourceId: "trace-1",
      });
      const address = await addressOf(link.id);

      await open(address, "203.0.113.9");
      await open(address, "198.51.100.7");

      expect(pictures.opened.map(({ callerAddress }) => callerAddress)).toEqual([
        "203.0.113.9",
        "198.51.100.7",
      ]);
    });
  });

  describe("given a seal asked past stored-object's allowance", () => {
    /** @scenario "A share picture asked past its allowance is refused before the link is read" */
    it("answers 429 with a Retry-After and relays nothing", async () => {
      const { pictures, open } = door();

      const response = await open(`/api/share/picture?sig=limited.share-1.${PROJECT_ID}`);

      expect(response.status).toBe(429);
      expect(response.headers.get("retry-after")).toBe("30");
      expect(await response.json()).toMatchObject({ code: "image_proxy_rate_limited" });
      expect(pictures.relayed).toEqual([]);
    });
  });

  describe("given a link that has been turned off", () => {
    /** @scenario "A turned-off link's outside pictures stop loading at once" */
    it("answers 401 for its picture as soon as the link is revoked, relaying nothing", async () => {
      const { shares, pictures, addressOf, open } = door();
      const link = await shares.createShare({
        projectId: PROJECT_ID,
        resourceType: "TRACE",
        resourceId: "trace-1",
      });
      const address = await addressOf(link.id);

      await shares.revokeById({ id: link.id, projectId: PROJECT_ID });
      const response = await open(address);

      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ code: "unauthorized" });
      expect(pictures.relayed).toEqual([]);
    });
  });

  describe("given a link that has expired", () => {
    /** @scenario "An expired link's outside pictures stop loading at once" */
    it("serves the picture until the link expires and answers 401 from then on", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-11-30T12:00:00Z"));
      const { shares, pictures, addressOf, open } = door();
      const link = await shares.createShare({
        projectId: PROJECT_ID,
        resourceType: "TRACE",
        resourceId: "trace-1",
        expiresAt: new Date("2026-11-30T12:10:00Z"),
      });
      const address = await addressOf(link.id);

      vi.setSystemTime(new Date("2026-11-30T12:09:59Z"));
      const before = await open(address);
      vi.setSystemTime(new Date("2026-11-30T12:10:00Z"));
      const after = await open(address);

      expect(before.status).toBe(200);
      expect(after.status).toBe(401);
      expect(pictures.relayed).toHaveLength(1);
    });
  });
});
