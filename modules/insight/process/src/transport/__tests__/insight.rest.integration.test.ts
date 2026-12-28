/**
 * @vitest-environment node
 * `/api/insights` over the real REST runtime and the installed module: an outside agent reads
 * its person's own insights, or the team's reactions, with its key. The key's person and the
 * authorisation answer are the test's, as the process's door resolves them.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
  projectRequestContext,
} from "@langwatch/api/rest";
import { restTestAuthorization, restTestProjectDoor } from "@langwatch/test-harness/trpc-members";
import { afterEach, describe, expect, it } from "vitest";

import {
  installInsight,
  type InstalledInsight,
  OTHER_PROJECT,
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
 * The routes as a key reaches them: `viewerUserId` null is a key that belongs to no person. A key
 * whose person left the project is the real door's refusal, proved live in
 * apps/api/src/__tests__/insight-rest-departed-owner.integration.test.ts.
 */
function keyOf({
  app,
  viewerUserId,
  held,
}: {
  app: InstalledInsight["app"];
  viewerUserId: string | null;
  /** The permissions the key holds; left out, it holds every one. */
  held?: readonly string[];
}) {
  const permits = (permission: string) => held === undefined || held.includes(permission);
  const rest = createRestRuntime({
    audit: { record: () => {} },
    authorization: restTestAuthorization({ permits }),
    identity: restTestProjectDoor({
      actor:
        viewerUserId === null
          ? { type: "api_key", id: "apikey_service" }
          : { type: "user", id: viewerUserId },
      projectId: PROJECT,
      permits,
    }),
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

    expect(routes).toEqual([
      "GET / analytics:view",
      "GET /:insightId analytics:view",
      "GET /:insightId/reactions analytics:view",
    ]);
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

  describe("when one reads a team insight of the project by id", () => {
    /** @scenario "A personal API key reads a team insight by its id" */
    it("answers 200 with the team insight", async () => {
      installed = await installInsight();
      const { app, fileByRun } = installed;
      const teams = await fileByRun({ ownerUserId: null, audience: "team" });

      const response = await keyOf({ app, viewerUserId: OWNER }).get(`/api/insights/${teams}`);

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        id: teams,
        audience: "team",
        ownerUserId: null,
      });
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

describe("given a team insight member A opened, and a key that stands for no person", () => {
  describe("when the key calls GET /api/insights/:insightId/reactions for it", () => {
    /** @scenario "getReactions over REST accepts a project key with no person" */
    it("answers 200 with member A opened", async () => {
      installed = await installInsight();
      const { app, fileByRun } = installed;
      const insightId = await fileByRun({ ownerUserId: null, audience: "team" });
      await app.markInsightsSeen({ projectId: PROJECT, insightIds: [insightId], userId: OWNER });

      const response = await keyOf({ app, viewerUserId: null }).get(
        `/api/insights/${insightId}/reactions`,
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        insightId,
        members: [expect.objectContaining({ userId: OWNER, openedAt: expect.any(Number) })],
      });
    });
  });
});

describe("given a project API key without analytics:view", () => {
  describe("when the key calls GET /api/insights/:insightId/reactions", () => {
    /** @scenario "getReactions over REST refuses a key without analytics:view" */
    it("answers 403 before the handler runs", async () => {
      installed = await installInsight();
      const { app, fileByRun, gateAsks } = installed;
      const insightId = await fileByRun({ ownerUserId: null, audience: "team" });

      const response = await keyOf({ app, viewerUserId: null, held: [] }).get(
        `/api/insights/${insightId}/reactions`,
      );

      expect(response.status).toBe(403);
      expect(gateAsks).toEqual([]);
    });
  });
});

describe("given a team insight in another project", () => {
  describe("when a project key with analytics:view asks for its reactions in this project", () => {
    /** @scenario "getReactions for an insight of another project answers as not found" */
    it("answers 404, and the in-process read returns nothing for it", async () => {
      installed = await installInsight();
      const { app, fileByRun } = installed;
      const insightId = await fileByRun({
        ownerUserId: null,
        audience: "team",
        projectId: OTHER_PROJECT,
      });

      const response = await keyOf({ app, viewerUserId: null }).get(
        `/api/insights/${insightId}/reactions`,
      );

      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: "insight_not_found" });
      expect(await app.getReactions({ projectId: PROJECT, insightIds: [insightId] })).toEqual([]);
    });
  });
});

describe("given member A's personal insight that member A opened", () => {
  describe("when a project key with no person asks for its reactions", () => {
    /** @scenario "getReactions does not tell a person's own insight to the team" */
    it("answers 404, as for an unknown insight", async () => {
      installed = await installInsight();
      const { app, fileByRun } = installed;
      const insightId = await fileByRun({ ownerUserId: OWNER });
      await app.markInsightsSeen({ projectId: PROJECT, insightIds: [insightId], userId: OWNER });

      const response = await keyOf({ app, viewerUserId: null }).get(
        `/api/insights/${insightId}/reactions`,
      );

      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: "insight_not_found" });
    });
  });
});
