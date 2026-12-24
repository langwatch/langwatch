/** @vitest-environment node */
/**
 * A REST route marked spends, mintsCredential or sendsToUrl asks whether its caller's account
 * waits on sign-up review, as the tRPC door does (ADR-223 decision 3). A key with no person behind
 * it asks for its organization; an unmarked route asks nothing.
 * @see specs/auth/sign-up-screening.feature
 */
import type { Actor } from "@langwatch/authorization";
import { HandledError } from "@langwatch/handled-error";
import { moduleApi } from "@langwatch/module";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { authorizeDefaults } from "../../__tests__/api-double.ts";
import { optionalCredential, type Authorize } from "../../access/access.ts";
import { createErrorHandler } from "../../errors.ts";
import { defineRestRouter } from "../declaration.ts";
import { createRestRuntime } from "../runtime.ts";

class AccountUnderReview extends HandledError {
  constructor() {
    super("account_under_review", "Your account is being reviewed; this unlocks shortly.", {
      httpStatus: 403,
    });
  }
}

type ThingsApi = { run(input: { projectId: string }): Promise<{ ok: boolean }> };

const ThingsApi = moduleApi<ThingsApi>()("workflow");

const OK = z.object({ ok: z.boolean() });
const PROJECT = z.object({ projectId: z.string() });

function mounted({
  actor,
  underReview,
  credential = "browser",
}: {
  actor: Actor | null;
  underReview: boolean;
  /** `project`: the key door authenticates the caller at the key's own project. */
  credential?: "browser" | "project";
}) {
  const ran: string[] = [];
  const assertReviewSettled = vi.fn<Authorize["assertReviewSettled"]>(async () => {
    if (underReview) throw new AccountUnderReview();
  });
  const authorize: Authorize = {
    ...authorizeDefaults,
    getDecision: async () => ({ permitted: true, organizationRole: "MEMBER" }),
    getProjectAnyDecision: async () => ({ permitted: true, organizationRole: "MEMBER" }),
    checkScopeLineage: async () => ({ kind: "consistent" }),
    organizationOf: async () => "org_acme",
    projectKindOf: async () => "application",
    assertReviewSettled,
  };
  const answer = (name: string) => async () => {
    ran.push(name);
    return { ok: true };
  };
  const routes = defineRestRouter(ThingsApi)
    .withNamespace("things")
    .withVersion("2026-12-04")
    .withCredential(credential)
    .withAddressing("literal", { v1Twin: false })
    .get("/api/things/:projectId", "read")
    .withParams(PROJECT)
    .withPermission("workflows:view", { at: "route", param: "projectId" })
    .withOutput(OK)
    .handle(answer("read"))
    .post("/api/things/:projectId/run", "run")
    .keepsRecords()
    .withoutAudit("a test stand-in")
    .spends()
    .withParams(PROJECT)
    .withPermission("workflows:manage", { at: "route", param: "projectId" })
    .withOutput(OK)
    .handle(answer("run"))
    .post("/api/things/:projectId/keys", "mint")
    .keepsRecords()
    .withoutAudit("a test stand-in")
    .mintsCredential()
    .withParams(PROJECT)
    .withPermission("workflows:manage", { at: "route", param: "projectId" })
    .withOutput(OK)
    .handle(answer("mint"))
    .post("/api/things/:projectId/execute", "execute")
    .keepsRecords()
    .withoutAudit("a test stand-in")
    .spends()
    .runsCode()
    .withParams(PROJECT)
    .withPermission("workflows:manage", { at: "route", param: "projectId" })
    .withOutput(OK)
    .handle(answer("execute"))
    .post("/api/things/:projectId/hooks", "deliver")
    .keepsRecords()
    .withoutAudit("a test stand-in")
    .sendsToUrl({ when: (input) => input.url !== undefined })
    .withParams(PROJECT)
    .withInput(z.object({ url: z.string().optional() }))
    .withPermission("workflows:manage", { at: "route", param: "projectId" })
    .withOutput(OK)
    .handle(answer("deliver"))
    .build()
    .router();
  const server = createRestRuntime({
    identity: {
      authenticate: () => {
        if (credential === "browser") throw new Error("a browser route never authenticates a key");
        return { actor, scope: { tier: "project", id: "project_1" } };
      },
      identify: () => ({ actor, scope: null, browserSession: { id: "session-1" } }),
      authorize: () => ({ permitted: true, organizationRole: "MEMBER" }),
    },
    authorization: { forRequest: () => authorize },
  }).mount(routes, { app: () => ({}), credential, onError: createErrorHandler() });

  const post = (path: string, body: unknown = {}) =>
    server.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  return { ran, assertReviewSettled, server, post };
}

const SAM: Actor = { type: "user", id: "sam" };

describe("given a person whose account waits on review", () => {
  describe("when they call routes marked spends, mintsCredential and sendsToUrl", () => {
    /** @scenario "Every route and procedure that spends, mints a credential or sends to a URL asks the door about its caller's account" */
    it("refuses each with account_under_review before any handler runs", async () => {
      const { post, ran } = mounted({ actor: SAM, underReview: true });

      const answers = await Promise.all([
        post("/api/things/project_1/run"),
        post("/api/things/project_1/keys"),
        post("/api/things/project_1/hooks", { url: "https://hooks.example.test" }),
      ]);

      expect(answers.map((response) => response.status)).toEqual([403, 403, 403]);
      for (const response of answers) {
        expect(await response.text()).toContain("account_under_review");
      }
      expect(ran).toEqual([]);
    });
  });

  describe("when they read through an unmarked route, or deliver to no URL", () => {
    /** @scenario "Every route and procedure that spends, mints a credential or sends to a URL asks the door about its caller's account" */
    it("answers both and asks nothing about the account", async () => {
      const { server, post, ran, assertReviewSettled } = mounted({ actor: SAM, underReview: true });

      expect((await server.request("/api/things/project_1")).status).toBe(200);
      expect((await post("/api/things/project_1/hooks", {})).status).toBe(200);
      expect(ran).toEqual(["read", "deliver"]);
      expect(assertReviewSettled).not.toHaveBeenCalled();
    });
  });
});

describe("given a person whose account does not wait on review", () => {
  it("asks once about that person and runs the route", async () => {
    const { post, ran, assertReviewSettled } = mounted({ actor: SAM, underReview: false });

    expect((await post("/api/things/project_1/run")).status).toBe(200);
    expect(assertReviewSettled).toHaveBeenCalledExactlyOnceWith({ userId: "sam" });
    expect(ran).toEqual(["run"]);
  });
});

describe("given a route that mints a credential", () => {
  /** @scenario "A review read that fails holds a credential mint and lets spending and sending through" */
  it("asks the door to hold a person whose review cannot be read; spending asks without", async () => {
    const { post, assertReviewSettled } = mounted({ actor: SAM, underReview: false });

    expect((await post("/api/things/project_1/keys")).status).toBe(200);
    expect((await post("/api/things/project_1/run")).status).toBe(200);

    expect(assertReviewSettled.mock.calls).toEqual([
      [{ userId: "sam", failClosed: true }],
      [{ userId: "sam" }],
    ]);
  });

  /** @scenario "A review read that fails holds a credential mint and lets spending and sending through" */
  it("asks the same for a key no person owns, by its organization", async () => {
    const { post, assertReviewSettled } = mounted({
      actor: null,
      underReview: false,
      credential: "project",
    });

    expect((await post("/api/things/project_1/keys")).status).toBe(200);

    expect(assertReviewSettled).toHaveBeenCalledExactlyOnceWith({
      organizationId: "org_acme",
      failClosed: true,
    });
  });
});

describe("given a route that reaches the workflow runner", () => {
  /** @scenario "Every door that reaches the workflow runner carries the runsCode mark" */
  it("marks the route and asks the door about the caller for the runner", async () => {
    const { post, assertReviewSettled, ran } = mounted({ actor: SAM, underReview: false });

    expect((await post("/api/things/project_1/execute")).status).toBe(200);

    expect(assertReviewSettled).toHaveBeenCalledExactlyOnceWith({ userId: "sam", runsCode: true });
    expect(ran).toEqual(["execute"]);
  });

  /** @scenario "Every door that reaches the workflow runner carries the runsCode mark" */
  it("asks for a key no person owns by its organization, for the runner", async () => {
    const { post, assertReviewSettled } = mounted({
      actor: null,
      underReview: true,
      credential: "project",
    });

    expect((await post("/api/things/project_1/execute")).status).toBe(403);
    expect(assertReviewSettled).toHaveBeenCalledExactlyOnceWith({
      organizationId: "org_acme",
      runsCode: true,
    });
  });
});

describe("given a route that reaches the workflow runner and answers with no caller", () => {
  /** @scenario "Every door that reaches the workflow runner carries the runsCode mark" */
  it("refuses it at declaration, so the runner never runs for nobody", () => {
    expect(() =>
      defineRestRouter(ThingsApi)
        .withNamespace("things")
        .withVersion("2026-12-04")
        .withCredential("browser")
        .withAddressing("literal", { v1Twin: false })
        .post("/api/things/execute", "execute")
        .keepsRecords()
        .withoutAudit("a test stand-in")
        .spends()
        .runsCode()
        .withAccess(optionalCredential({ reason: "a test stand-in" }))
        .withOutput(OK)
        .handle(async () => ({ ok: true })),
    ).toThrow(/reaches the workflow runner, so it cannot answer with no caller/);
  });
});

describe("given a caller that is no person", () => {
  /** @scenario "Every route and procedure that spends, mints a credential or sends to a URL asks the door about its caller's account" */
  it("asks nothing for a system actor and runs the route", async () => {
    const { post, ran, assertReviewSettled } = mounted({
      actor: { type: "system", name: "unattendedRun" },
      underReview: true,
    });

    expect((await post("/api/things/project_1/run")).status).toBe(200);
    expect(assertReviewSettled).not.toHaveBeenCalled();
    expect(ran).toEqual(["run"]);
  });

  /** @scenario "A key with no person behind it is held while a member of its organization waits on review" */
  it("holds a key no person owns while a member of its organization waits on review", async () => {
    const { post, ran, assertReviewSettled } = mounted({
      actor: { type: "api_key", id: "key_unowned" },
      underReview: true,
    });

    expect((await post("/api/things/project_1/run")).status).toBe(403);
    expect(assertReviewSettled).toHaveBeenCalledExactlyOnceWith({ organizationId: "org_acme" });
    expect(ran).toEqual([]);
  });
});

describe("given a project's own key, with no person behind it", () => {
  describe("when a member of the project's organization waits on review", () => {
    /** @scenario "A key with no person behind it is held while a member of its organization waits on review" */
    it("refuses routes marked spends, mintsCredential and sendsToUrl, asking for the organization", async () => {
      const { post, ran, assertReviewSettled } = mounted({
        actor: null,
        underReview: true,
        credential: "project",
      });

      const answers = await Promise.all([
        post("/api/things/project_1/run"),
        post("/api/things/project_1/keys"),
        post("/api/things/project_1/hooks", { url: "https://hooks.example.test" }),
      ]);

      expect(answers.map((response) => response.status)).toEqual([403, 403, 403]);
      expect(ran).toEqual([]);
      expect(assertReviewSettled).toHaveBeenCalledWith({ organizationId: "org_acme" });
    });

    /** @scenario "A key with no person behind it is held while a member of its organization waits on review" */
    it("still answers an unmarked route, as ingestion is", async () => {
      const { server, ran, assertReviewSettled } = mounted({
        actor: null,
        underReview: true,
        credential: "project",
      });

      expect((await server.request("/api/things/project_1")).status).toBe(200);
      expect(ran).toEqual(["read"]);
      expect(assertReviewSettled).not.toHaveBeenCalled();
    });
  });

  describe("when no member of its organization waits on review", () => {
    /** @scenario "A key with no person behind it is held while a member of its organization waits on review" */
    it("runs the route", async () => {
      const { post, ran } = mounted({ actor: null, underReview: false, credential: "project" });

      expect((await post("/api/things/project_1/run")).status).toBe(200);
      expect(ran).toEqual(["run"]);
    });
  });
});

describe("given a person's own key, acting as that person", () => {
  /** @scenario "Every route and procedure that spends, mints a credential or sends to a URL asks the door about its caller's account" */
  it("holds it while that person's account waits on review", async () => {
    const { post, ran, assertReviewSettled } = mounted({
      actor: SAM,
      underReview: true,
      credential: "project",
    });

    expect((await post("/api/things/project_1/keys")).status).toBe(403);
    expect(assertReviewSettled).toHaveBeenCalledExactlyOnceWith({
      userId: "sam",
      failClosed: true,
    });
    expect(ran).toEqual([]);
  });
});
