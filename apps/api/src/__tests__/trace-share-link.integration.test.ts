/**
 * Links made through `POST /api/trace/{id}/share`: the real route, share module and authz module,
 * over memory. The same cases over HTTP and live stores: trace-share-link-live.integration.test.ts.
 * @see modules/share/specs/share.feature
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  bootShareRoute,
  type Caller,
  OLIVES,
  ORG,
  SHOP,
  type ShareRoute,
  TRACE_ID,
} from "./trace-share-link.fixture.ts";

const MIA = { type: "user", id: "mia" } as const;

let route: ShareRoute;
beforeEach(async () => {
  route = await bootShareRoute();
});
afterEach(() => route.stop());

describe("given a trace in a shared project", () => {
  /** @scenario "The path the API answers opens the trace" */
  it("answers a path that opens it by the link's token", async () => {
    const { status, body } = await route.share("key-alice");
    const [link] = await route.links();

    expect(status).toBe(200);
    expect(body).toEqual({ status: "success", path: `/share/${link?.token}` });
    expect(link?.token).toMatch(/^[0-9A-Za-z]{32}$/);
    for (const viewer of [{ type: "anonymous" } as const, MIA]) {
      await expect(route.open(body.path, viewer)).resolves.toMatchObject({
        projectId: SHOP.id,
        resourceId: TRACE_ID,
      });
    }
  });

  /** @scenario "The API records who made the link" */
  it.each<[Caller, string | null]>([
    ["key-alice", "alice"],
    ["login:bob", "bob"],
    ["key-service", null],
    ["old-key", null],
  ])("records the maker behind %s as %s, whatever the body says", async (caller, maker) => {
    const { status } = await route.share(caller, SHOP, { userId: "mallory" });

    expect(status).toBe(200);
    expect((await route.links()).map(({ userId }) => userId)).toEqual([maker]);
  });

  /** @scenario "A shared project's old key still makes links" */
  it("makes a link that opens for the project's old key", async () => {
    const { status, body } = await route.share("old-key");

    expect(status).toBe(200);
    await expect(route.open(body.path)).resolves.toMatchObject({ resourceId: TRACE_ID });
  });

  /** @scenario "A key that may share but not view makes no link" */
  it("refuses a key that may share and not view, and makes no link", async () => {
    const { status, body } = await route.share("key-share-only");

    expect(status).toBe(403);
    expect(body).toMatchObject({
      code: "api_key_permission_denied",
      meta: { permission: "traces:view" },
    });
    expect(await route.links()).toEqual([]);
    expect(route.pins).toEqual([]);
  });

  /** @scenario "A staff access key makes no link" */
  it.each([SHOP, OLIVES])("refuses a staff access key in $id, and makes no link", async (at) => {
    const { status, body } = await route.share("key-staff", at);

    expect(status).toBe(403);
    expect(body).toMatchObject({
      code: "api_key_permission_denied",
      meta: { permission: "traces:share" },
    });
    expect(await route.links(at)).toEqual([]);
    expect(route.pins).toEqual([]);
  });

  /** @scenario "Each call through the API makes a link of its own" */
  it("leaves the first person's link as it was when a second person shares", async () => {
    const first = await route.share("key-alice");
    const [before] = await route.links();

    const second = await route.share("key-bob");

    const after = await route.links();
    expect(after).toHaveLength(2);
    expect(after.find(({ id }) => id === before?.id)).toEqual(before);
    expect(after.find(({ id }) => id !== before?.id)).toMatchObject({
      userId: "bob",
      visibility: "PUBLIC",
    });
    expect(second.body.path).not.toBe(first.body.path);
    await expect(route.open(first.body.path)).resolves.toMatchObject({ userId: "alice" });
    await expect(route.open(second.body.path)).resolves.toMatchObject({ userId: "bob" });
  });

  /** @scenario "A link of a shared project outlives its maker's access" */
  it("still opens the link once its maker has lost access", async () => {
    const { body } = await route.share("key-alice");
    const inApp = await route.shares.createShare({
      projectId: SHOP.id,
      resourceType: "TRACE",
      resourceId: TRACE_ID,
      userId: "alice",
    });

    route.memory.revokeRoles({ organizationId: ORG, userId: "alice" });

    expect((await route.share("key-alice")).status).toBe(403);
    await expect(route.open(body.path)).resolves.toMatchObject({ userId: "alice" });
    await expect(route.open(`/share/${inApp.token}`)).resolves.toMatchObject({ userId: "alice" });
  });

  /** @scenario "A link's token stays out of what we record of the call" */
  it("writes the trace and the caller on the audit row, and no token", async () => {
    await route.share("key-alice");
    await route.share("key-share-only");
    const [link] = await route.links();

    expect(route.audited).toEqual([
      expect.objectContaining({
        action: "share.createShare",
        scope: { tier: "project", id: SHOP.id },
        params: { id: TRACE_ID },
        resultId: null,
      }),
    ]);
    expect(JSON.stringify(route.audited)).not.toContain(link?.token);
  });
});

describe("given a trace in Olive's personal project", () => {
  /** @scenario "PP48d Only the owner's own key shares her traces through the API" */
  it("gives her own key a link that opens", async () => {
    const { status, body } = await route.share("key-olive", OLIVES);

    expect(status).toBe(200);
    await expect(route.open(body.path)).resolves.toMatchObject({ userId: "olive" });
    await expect(route.open(body.path, MIA)).resolves.toMatchObject({ userId: "olive" });
  });

  /** @scenario "PP48d Only the owner's own key shares her traces through the API" */
  it.each<[Caller, string]>([
    ["key-adam", "api_key_permission_denied"],
    ["key-service", "api_key_permission_denied"],
    ["login:adam", "api_key_permission_denied"],
    // The fixture's door lets it through, so this is the share module's own refusal.
    ["old-key", "permission_denied"],
  ])("refuses %s and writes nothing", async (caller, code) => {
    const { status, body } = await route.share(caller, OLIVES);

    expect(status).toBe(403);
    expect(body).toMatchObject({ code });
    expect(await route.links(OLIVES)).toEqual([]);
    expect(route.pins).toEqual([]);
  });

  /** @scenario "PP48c A link that would open nothing is not made" */
  it("makes nothing through the module either, whoever asks it past the door", async () => {
    const share = (userId: string | null) =>
      route.shares.createShare({
        projectId: OLIVES.id,
        resourceType: "TRACE",
        resourceId: TRACE_ID,
        userId,
      });

    for (const userId of ["adam", null]) {
      await expect(share(userId)).rejects.toMatchObject({
        code: "permission_denied",
        meta: { denialReason: "personal-project-private" },
      });
    }
    expect(await route.links(OLIVES)).toEqual([]);
    expect(route.pins).toEqual([]);
  });
});
