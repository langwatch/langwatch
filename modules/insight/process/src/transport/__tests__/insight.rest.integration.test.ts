/**
 * @vitest-environment node
 * `/api/insights` over the real REST runtime and the installed module: an outside agent reads
 * its person's own insights with their key. The key's person and the authorisation answer are
 * the test's, as the process's door resolves them.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
  ForbiddenError,
  projectRequestContext,
} from "@langwatch/api/rest";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { afterEach, describe, expect, it } from "vitest";

import {
  installInsight,
  type InstalledInsight,
  PROJECT,
} from "../../app/__tests__/insight.fixture.ts";
import { insightRest } from "../insight.rest.ts";

const OWNER = "user-owner";
const OTHER = "user-other";

let installed: InstalledInsight | undefined;

afterEach(async () => {
  await installed?.stop();
  installed = undefined;
});

/**
 * The routes as a key reaches them: `viewerUserId` null is a key that belongs to no person. The
 * project door asks the route's permission of the key's person, as the real one does, so a person
 * who left the project is refused there.
 */
function keyOf({
  app,
  viewerUserId,
  isMember = true,
}: {
  app: InstalledInsight["app"];
  viewerUserId: string | null;
  isMember?: boolean;
}) {
  const rest = createRestRuntime({
    audit: { record: () => {} },
    authorization: restTestAuthorization(),
    identity: {
      authenticate: () => {
        if (!isMember) throw new ForbiddenError();
        return {
          actor:
            viewerUserId === null
              ? ({ type: "api_key", id: "apikey_service" } as const)
              : ({ type: "user", id: viewerUserId } as const),
          scope: { tier: "project", id: PROJECT },
        };
      },
    },
  }).mount(insightRest.router(), {
    app: () => app,
    credential: "project",
    onError: canonicalErrorResponse,
    middlewareContext: [
      bindMiddlewareContext(projectRequestContext, () => ({
        projectSlug: "acme",
        viewerUserId,
        actorId: viewerUserId ?? "apikey_service",
      })),
    ],
  });
  return { get: (path: string) => rest.fetch(new Request(`http://api.test${path}`)) };
}

describe("the /api/insights declaration", () => {
  it("answers at its addresses, each asking analytics:view", () => {
    const routes = insightRest
      .router()
      .routes.map((route) => `${route.method.toUpperCase()} ${route.path} ${route.permission}`);

    expect(routes).toEqual(["GET / analytics:view", "GET /:insightId analytics:view"]);
  });
});

describe("given two members who each have insights in the project", () => {
  describe("when one reads GET /api/insights with their personal API key", () => {
    /** @scenario "The REST read answers the key owner's own insights only" */
    it("answers their insights and none of the other member's", async () => {
      installed = await installInsight();
      const { app, fileByRun } = installed;
      const mine = await fileByRun({ ownerUserId: OWNER });
      await fileByRun({ ownerUserId: OTHER });

      const response = await keyOf({ app, viewerUserId: OWNER }).get("/api/insights");

      expect(response.status).toBe(200);
      const body: unknown = await response.json();
      expect(Array.isArray(body) ? body.map((entry) => entry.id) : body).toEqual([mine]);
    });
  });

  describe("when one reads the other's insight by id", () => {
    /** @scenario "The REST read of another person's insight answers not found" */
    it("answers 404 insight_not_found", async () => {
      installed = await installInsight();
      const { app, fileByRun } = installed;
      const theirs = await fileByRun({ ownerUserId: OTHER });

      const response = await keyOf({ app, viewerUserId: OWNER }).get(`/api/insights/${theirs}`);

      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: "insight_not_found" });
    });

    it("answers their own insight by id", async () => {
      installed = await installInsight();
      const { app, fileByRun } = installed;
      const mine = await fileByRun({ ownerUserId: OWNER });

      const response = await keyOf({ app, viewerUserId: OWNER }).get(`/api/insights/${mine}`);

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ id: mine, ownerUserId: OWNER });
    });
  });
});

describe("given a project API key that belongs to no person", () => {
  describe("when it reads GET /api/insights", () => {
    /** @scenario "A key with no person is refused" */
    it("answers 403 insight_personal_key_required", async () => {
      installed = await installInsight();

      const response = await keyOf({ app: installed.app, viewerUserId: null }).get("/api/insights");

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "insight_personal_key_required" });
    });
  });
});

describe("given a personal API key of a person who is no longer a member of the project", () => {
  describe("when it reads GET /api/insights", () => {
    /** @scenario "A key whose person left the project is refused" */
    it("refuses before the module is asked", async () => {
      installed = await installInsight();
      const { app, gateAsks } = installed;

      const response = await keyOf({ app, viewerUserId: OWNER, isMember: false }).get(
        "/api/insights",
      );

      expect(response.status).toBe(403);
      expect(gateAsks).toEqual([]);
    });
  });
});

describe("given release_insight_actions is off for the project", () => {
  describe("when the key owner reads either route", () => {
    it("answers 403 insight_actions_not_enabled", async () => {
      installed = await installInsight({ isActionsEnabled: false });
      const { app, fileByRun } = installed;
      const mine = await fileByRun({ ownerUserId: OWNER });
      const key = keyOf({ app, viewerUserId: OWNER });

      for (const path of ["/api/insights", `/api/insights/${mine}`]) {
        const response = await key.get(path);
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ code: "insight_actions_not_enabled" });
      }
    });
  });
});
