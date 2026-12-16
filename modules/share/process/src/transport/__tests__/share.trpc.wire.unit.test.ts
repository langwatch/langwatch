/**
 * @vitest-environment node
 * @see modules/share/specs/share.feature
 */
import { SessionReader } from "@langwatch/api/hosting";
import { TrpcHost } from "@langwatch/api/trpc";
import type { CreateShareInput, ShareApi, ShareLink } from "@langwatch/share-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { testAuthorizeDefaults } from "@langwatch/test-harness/trpc-members";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { describe, expect, it } from "vitest";

import { shareTrpcTransport } from "../share.trpc.ts";

const PERMITTED = { permitted: true, organizationRole: null };
const IN_ONE_HOUR = new Date("2026-12-01T13:00:00.000Z");

function mintedLink(input: CreateShareInput): ShareLink {
  const now = new Date("2026-12-01T12:00:00.000Z");

  return {
    id: "share_1",
    token: "token_1",
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    threadId: null,
    projectId: input.projectId,
    userId: input.userId ?? null,
    visibility: input.visibility ?? "PUBLIC",
    expiresAt: input.expiresAt ?? null,
    maxViews: input.maxViews ?? null,
    viewCount: 0,
    createdAt: now,
    updatedAt: now,
  };
}

/** Posts `share.createShare` the way the browser's client does: the input as a JSON body. */
async function createOverTheWire(input: Record<string, unknown>) {
  const minted: CreateShareInput[] = [];
  const host = TrpcHost.create({
    sessions: SessionReader.create({ verify: async () => ({ userId: "user_1" }) }),
    authz: {
      ...testAuthorizeDefaults,
      getDecision: async () => PERMITTED,
      getProjectAnyDecision: async () => PERMITTED,
      checkScopeLineage: async () => ({ kind: "consistent" }),
    },
  });
  host.mount(shareTrpcTransport, () =>
    createApiFixture<ShareApi>({
      createShare: async (command) => {
        minted.push(command);
        return mintedLink(command);
      },
    }),
  );

  const request = new Request(`http://api.test${TrpcHost.path}/share.createShare`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const response = await fetchRequestHandler({
    endpoint: TrpcHost.path,
    req: request,
    router: host.router,
    createContext: () => host.context({ request }),
  });

  return { status: response.status, body: await response.json(), minted };
}

describe("share.createShare over the wire", () => {
  describe("when the share dialog posts a link with an expiry", () => {
    /** @scenario "A link created with an expiry from the share dialog is minted with that expiry" */
    it("mints the link expiring at the instant the dialog chose", async () => {
      const { status, body, minted } = await createOverTheWire({
        projectId: "project_1",
        resourceType: "TRACE",
        resourceId: "trace_1",
        visibility: "PUBLIC",
        expiresAt: IN_ONE_HOUR,
        maxViews: null,
      });

      expect(status).toBe(200);
      expect(minted).toHaveLength(1);
      expect(minted[0]?.expiresAt).toEqual(IN_ONE_HOUR);
      expect(body).toMatchObject({ result: { data: { expiresAt: IN_ONE_HOUR.toISOString() } } });
    });
  });

  describe("when the share dialog posts a link that never expires", () => {
    it("mints the link with no expiry", async () => {
      const { status, minted } = await createOverTheWire({
        projectId: "project_1",
        resourceType: "TRACE",
        resourceId: "trace_1",
        visibility: "PUBLIC",
        expiresAt: null,
        maxViews: null,
      });

      expect(status).toBe(200);
      expect(minted[0]?.expiresAt).toBeNull();
    });
  });

  describe("when the expiry is not an instant", () => {
    it.each([["not a date"], [true], [false], [0], ["2027-06-01"]])(
      "refuses %j before a link is minted",
      async (expiresAt) => {
        const { status, minted } = await createOverTheWire({
          projectId: "project_1",
          resourceType: "TRACE",
          resourceId: "trace_1",
          expiresAt,
        });

        expect(status).toBe(400);
        expect(minted).toHaveLength(0);
      },
    );
  });
});
