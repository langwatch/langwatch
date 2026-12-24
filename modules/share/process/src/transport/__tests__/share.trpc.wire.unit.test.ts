/**
 * @vitest-environment node
 * @see modules/share/specs/share.feature
 */
import { SessionReader } from "@langwatch/api/hosting";
import { TrpcHost } from "@langwatch/api/trpc";
import type { AuthzPermission } from "@langwatch/authorization";
import type {
  CreateShareInput,
  ShareApi,
  ShareLink,
  ShareResourceInput,
} from "@langwatch/share-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { testAuthorizeDefaults } from "@langwatch/test-harness/trpc-members";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { describe, expect, it } from "vitest";

import { shareTrpcTransport } from "../share.trpc.ts";

const IN_ONE_HOUR = new Date("2026-12-01T13:00:00.000Z");
const SHARE_AND_VIEW: readonly AuthzPermission[] = ["traces:share", "traces:view"];
const SHARE_ONLY: readonly AuthzPermission[] = ["traces:share"];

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

/** The router behind a door that grants exactly `granted`, and every call the app was handed. */
function mountShare({ granted }: { granted: readonly AuthzPermission[] }) {
  const minted: CreateShareInput[] = [];
  const listed: ShareResourceInput[] = [];
  const host = TrpcHost.create({
    sessions: SessionReader.create({ verify: async () => ({ userId: "user_1" }) }),
    authz: {
      ...testAuthorizeDefaults,
      getDecision: async ({ permission }) => ({
        permitted: granted.includes(permission),
        organizationRole: null,
      }),
      getProjectAnyDecision: async ({ permissions }) => ({
        permitted: permissions.some((permission) => granted.includes(permission)),
        organizationRole: null,
      }),
      checkScopeLineage: async () => ({ kind: "consistent" }),
    },
  });
  host.mount(shareTrpcTransport, () =>
    createApiFixture<ShareApi>({
      createShare: async (command) => {
        minted.push(command);
        return mintedLink(command);
      },
      listForResource: async (query) => {
        listed.push(query);
        return [mintedLink(query)];
      },
    }),
  );

  return { host, minted, listed };
}

async function answerOf({
  host,
  request,
}: {
  host: ReturnType<typeof TrpcHost.create>;
  request: Request;
}) {
  const response = await fetchRequestHandler({
    endpoint: TrpcHost.path,
    req: request,
    router: host.router,
    createContext: () => host.context({ request }),
  });

  return { status: response.status, body: await response.json() };
}

/** Posts `share.createShare` the way the browser's client does: the input as a JSON body. */
async function createOverTheWire(
  input: Record<string, unknown>,
  { granted = SHARE_AND_VIEW }: { granted?: readonly AuthzPermission[] } = {},
) {
  const { host, minted } = mountShare({ granted });
  const request = new Request(`http://api.test${TrpcHost.path}/share.createShare`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });

  return { ...(await answerOf({ host, request })), minted };
}

/** Asks `share.listForResource` the way the share dialog does: the input in the query string. */
async function listOverTheWire({
  input,
  granted,
}: {
  input: Record<string, unknown>;
  granted: readonly AuthzPermission[];
}) {
  const { host, listed } = mountShare({ granted });
  const query = new URLSearchParams({ input: JSON.stringify(input) });
  const request = new Request(
    `http://api.test${TrpcHost.path}/share.listForResource?${query.toString()}`,
  );

  return { ...(await answerOf({ host, request })), listed };
}

const A_TRACE_LINK = {
  projectId: "project_1",
  resourceType: "TRACE",
  resourceId: "trace_1",
  visibility: "PUBLIC",
  expiresAt: null,
  maxViews: null,
};

describe("share.createShare at the door", () => {
  describe("when the caller may share traces but not view them", () => {
    /** @scenario "A member who may share traces but not view them makes no link" */
    it("refuses for the view permission and hands the app nothing", async () => {
      const { status, body, minted } = await createOverTheWire(A_TRACE_LINK, {
        granted: SHARE_ONLY,
      });

      expect(status).toBe(403);
      expect(body.error.data.code).toBe("FORBIDDEN");
      expect(minted).toHaveLength(0);
    });
  });

  describe("when the caller may view traces but not share them", () => {
    it("refuses and hands the app nothing", async () => {
      const { status, minted } = await createOverTheWire(A_TRACE_LINK, {
        granted: ["traces:view"],
      });

      expect(status).toBe(403);
      expect(minted).toHaveLength(0);
    });
  });

  describe("when the caller may share and view traces", () => {
    /** @scenario "A member who may share and view traces still makes and lists links" */
    it("mints the link in the caller's name", async () => {
      const { status, minted } = await createOverTheWire(A_TRACE_LINK, {
        granted: SHARE_AND_VIEW,
      });

      expect(status).toBe(200);
      expect(minted).toEqual([
        expect.objectContaining({ resourceId: "trace_1", userId: "user_1" }),
      ]);
    });
  });
});

describe("share.listForResource at the door", () => {
  describe.each([["TRACE"], ["THREAD"]])("when the resource is a %s", (resourceType) => {
    const input = { projectId: "project_1", resourceType, resourceId: "resource_1" };

    describe("and the caller may share traces but not view them", () => {
      /** @scenario "A member who may share traces but not view them is shown no links" */
      it("refuses for the view permission and asks the app nothing", async () => {
        const { status, body, listed } = await listOverTheWire({ input, granted: SHARE_ONLY });

        expect(status).toBe(403);
        expect(body.error.data.code).toBe("FORBIDDEN");
        expect(listed).toHaveLength(0);
      });
    });

    describe("and the caller may view traces but not share them", () => {
      it("refuses and asks the app nothing", async () => {
        const { status, body, listed } = await listOverTheWire({
          input,
          granted: ["traces:view"],
        });

        expect(status).toBe(403);
        expect(body.error.data.code).toBe("FORBIDDEN");
        expect(listed).toHaveLength(0);
      });
    });

    describe("and the caller may share and view traces", () => {
      /** @scenario "A member who may share and view traces still makes and lists links" */
      it("lists the resource's links", async () => {
        const { status, body, listed } = await listOverTheWire({
          input,
          granted: SHARE_AND_VIEW,
        });

        expect(status).toBe(200);
        expect(body.result.data).toEqual([
          expect.objectContaining({
            id: "share_1",
            token: "token_1",
            resourceType,
            resourceId: "resource_1",
          }),
        ]);
        expect(listed).toEqual([input]);
      });
    });
  });
});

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
