/** @vitest-environment node */
/**
 * A REST route marked spends, sendsToUrl or mintsCredential asks whether the person behind the
 * caller has confirmed their address, after the permit and the second-factor step (ADR-220).
 * @see packages/api/specs/email-confirmed-door.feature
 */
import type { Actor } from "@langwatch/authorization";
import { HandledError } from "@langwatch/handled-error";
import { moduleApi } from "@langwatch/module";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { authorizeDefaults } from "../../__tests__/api-double.ts";
import { anyAuthenticated, deferredScope, type Authorize } from "../../access/access.ts";
import { createErrorHandler } from "../../errors.ts";
import type { RestCaller } from "../../hosting/api-door.ts";
import { defineRestRouter } from "../declaration.ts";
import { createRestRuntime } from "../runtime.ts";

/** auth's refusal as the port raises it; the code and status are ADR-220's constants. */
class EmailConfirmationRequired extends HandledError {
  constructor() {
    super("email_confirmation_required", "confirm your email address first", { httpStatus: 403 });
  }
}

type ThingsApi = {
  run(input: { projectId: string }): Promise<{ ok: boolean }>;
  mintKey(input: Record<string, never>): Promise<{ ok: boolean }>;
  deliver(input: { url?: string }): Promise<{ ok: boolean }>;
  notify(input: Record<string, never>): Promise<{ ok: boolean }>;
};

const ThingsApi = moduleApi<ThingsApi>()("workflow");

const UNAUDITED = "a test stand-in that records nothing";

type DoorCredential = "browser" | "project" | "api_key" | "cli_token";

/** What the door asks auth (ADR-220): the person, else the key's project or organization. */
type EmailCheck = {
  userId: string | null;
  projectId: string | null;
  organizationId: string | null;
};

/** Who stands behind the email check: confirmed people, and organizations holding one. */
type Confirmations = { people: Set<string>; organizationsWithAConfirmedMember: Set<string> };

const PROJECT_ORGANIZATION: Record<string, string> = {
  project_confirmed_org: "org_confirmed",
  project_unconfirmed_org: "org_unconfirmed",
  project_1: "org_acme",
};

function mounted({
  credential = "browser",
  actor,
  scope = null,
  confirmations,
}: {
  credential?: DoorCredential;
  actor: Actor | null;
  scope?: RestCaller["scope"];
  confirmations: Confirmations;
}) {
  const ran: string[] = [];
  const app: ThingsApi = {
    run: async () => (ran.push("run"), { ok: true }),
    mintKey: async () => (ran.push("mintKey"), { ok: true }),
    deliver: async () => (ran.push("deliver"), { ok: true }),
    notify: async () => (ran.push("notify"), { ok: true }),
  };
  const assertEmailConfirmed = vi.fn(async ({ userId, projectId, organizationId }: EmailCheck) => {
    if (userId !== null && confirmations.people.has(userId)) return;
    const organization = projectId
      ? PROJECT_ORGANIZATION[projectId]
      : (organizationId ?? undefined);
    if (userId === null && organization !== undefined) {
      if (confirmations.organizationsWithAConfirmedMember.has(organization)) return;
    }
    throw new EmailConfirmationRequired();
  });
  const authorize: Authorize = {
    ...authorizeDefaults,
    getDecision: async () => ({ permitted: true, organizationRole: "MEMBER" }),
    getProjectAnyDecision: async () => ({ permitted: true, organizationRole: "MEMBER" }),
    checkScopeLineage: async () => ({ kind: "consistent" }),
    organizationOf: async (asked) => PROJECT_ORGANIZATION[asked.id] ?? null,
    projectKindOf: async () => "application",
    assertSecondFactor: async () => undefined,
    assertEmailConfirmed,
  };
  const caller = (): RestCaller => ({
    actor,
    scope,
    ...(credential === "browser" ? { browserSession: { id: "session-1" } } : {}),
    markUsed: () => undefined,
  });
  const routes = defineRestRouter(ThingsApi)
    .withNamespace("things")
    .withVersion("2026-12-02")
    .withCredential(credential)
    .withAddressing("literal", { v1Twin: false })
    .post("/api/things/:projectId/run", "run")
    .withParams(z.object({ projectId: z.string() }))
    .withPermission("workflows:manage", { at: "route", param: "projectId" })
    .spends()
    .withoutAudit(UNAUDITED)
    .keepsRecords()
    .withOutput(z.object({ ok: z.boolean() }))
    .handle(({ app: things, input }) => things.run({ projectId: input.projectId }))
    .post("/api/things/keys", "mintKey")
    .withAccess(anyAuthenticated({ reason: "a test stand-in for a key minted for the caller" }))
    .mintsCredential()
    .withoutAudit(UNAUDITED)
    .keepsRecords()
    .withOutput(z.object({ ok: z.boolean() }))
    .handle(({ app: things }) => things.mintKey({}))
    .post("/api/things/deliveries", "deliver")
    .withInput(z.object({ url: z.string().optional() }))
    .withAccess(deferredScope({ reason: "a test stand-in whose handler resolves its own scope" }))
    .sendsToUrl({ when: (fields) => typeof fields.url === "string" })
    .withoutAudit(UNAUDITED)
    .keepsRecords()
    .withOutput(z.object({ ok: z.boolean() }))
    .handle(({ app: things, input }) => things.deliver(input))
    .post("/api/things/notifications", "notify")
    .withAccess(anyAuthenticated({ reason: "a test stand-in that reads no input" }))
    .sendsToUrl({ when: () => true })
    .withoutAudit(UNAUDITED)
    .keepsRecords()
    .withOutput(z.object({ ok: z.boolean() }))
    .handle(({ app: things }) => things.notify({}))
    .build()
    .router();
  const server = createRestRuntime({
    identity: {
      authenticate: async () => caller(),
      identify: async () => caller(),
      authorize: () => ({ permitted: true, organizationRole: "MEMBER" }),
    },
    authorization: { forRequest: () => authorize },
  }).mount(routes, { app: () => app, credential, onError: createErrorHandler() });

  const post = (path: string, body?: unknown) =>
    server.request(path, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer sk-lw-test" },
      body: JSON.stringify(body ?? {}),
    });

  return { ran, assertEmailConfirmed, post };
}

/** The status and the handled code of one answer. */
async function answerOf(response: Response): Promise<{ status: number; code: string | null }> {
  const body = (await response.json().catch(() => ({}))) as {
    code?: string;
    error?: string | { code?: string };
  };
  const code =
    body.code ?? (typeof body.error === "string" ? body.error : (body.error?.code ?? null));

  return { status: response.status, code };
}

const REFUSED = { status: 403, code: "email_confirmation_required" };
const nobodyConfirmed = (): Confirmations => ({
  people: new Set(),
  organizationsWithAConfirmedMember: new Set(),
});
const PERSON: Actor = { type: "user", id: "sam" };

describe("given a person whose address is unconfirmed", () => {
  describe("when they call a route of each access kind that carries a gating mark", () => {
    /** @scenario "The door refuses an unconfirmed owner a gated route of every access kind on REST" */
    it("answers 403 email_confirmation_required for each before any handler runs", async () => {
      const { post, ran } = mounted({ actor: PERSON, confirmations: nobodyConfirmed() });

      const answers = {
        permission: await answerOf(await post("/api/things/project_1/run")),
        authenticated: await answerOf(await post("/api/things/keys")),
        deferred: await answerOf(
          await post("/api/things/deliveries", { url: "https://hooks.example.test" }),
        ),
      };

      expect(answers).toEqual({ permission: REFUSED, authenticated: REFUSED, deferred: REFUSED });
      expect(ran).toEqual([]);
    });
  });

  describe("when a route sends to a URL only when the input names one", () => {
    /** @scenario "A route that sends to a URL only for some inputs gates only those inputs" */
    it("answers the call without a URL and refuses the call with one", async () => {
      const { post, ran } = mounted({ actor: PERSON, confirmations: nobodyConfirmed() });

      const withoutUrl = await answerOf(await post("/api/things/deliveries", {}));
      const withUrl = await answerOf(
        await post("/api/things/deliveries", { url: "https://hooks.example.test" }),
      );

      expect({ withoutUrl: withoutUrl.status, withUrl }).toEqual({
        withoutUrl: 200,
        withUrl: REFUSED,
      });
      expect(ran).toEqual(["deliver"]);
    });
  });

  describe("when they call a route that sends to a URL and reads no input", () => {
    /** @scenario "A REST route that sends to a URL and reads no input is gated for every call" */
    it("answers 403 email_confirmation_required before the handler runs", async () => {
      const { post, ran } = mounted({ actor: PERSON, confirmations: nobodyConfirmed() });

      const answer = await answerOf(await post("/api/things/notifications"));

      expect(answer).toEqual(REFUSED);
      expect(ran).toEqual([]);
    });
  });

  describe("when they confirm their address and send the same request again", () => {
    /** @scenario "Confirming the address unlocks the same request at once" */
    it("is refused before and answered after, by the same running process", async () => {
      const confirmations = nobodyConfirmed();
      const { post, ran } = mounted({ actor: PERSON, confirmations });

      const before = await answerOf(await post("/api/things/project_1/run"));
      confirmations.people.add("sam");
      const after = await answerOf(await post("/api/things/project_1/run"));

      expect({ before, after: after.status }).toEqual({ before: REFUSED, after: 200 });
      expect(ran).toEqual(["run"]);
    });
  });
});

describe("given a person whose address is confirmed", () => {
  describe("when they call a route that spends", () => {
    /** @scenario "A confirmed owner passes the email check on a gated route" */
    it("asks about that person once and answers 200", async () => {
      const confirmations = { ...nobodyConfirmed(), people: new Set(["sam"]) };
      const { post, ran, assertEmailConfirmed } = mounted({ actor: PERSON, confirmations });

      const answer = await answerOf(await post("/api/things/project_1/run"));

      expect(answer.status).toBe(200);
      expect(assertEmailConfirmed).toHaveBeenCalledOnce();
      expect(assertEmailConfirmed).toHaveBeenCalledWith(expect.objectContaining({ userId: "sam" }));
      expect(ran).toEqual(["run"]);
    });
  });
});

describe("given a gated route that refuses an unconfirmed person", () => {
  describe("when an unattended run's system caller and an internal caller call it", () => {
    /** @scenario "System and internal callers pass a gated route with no person to check" */
    it("answers both 200 and asks about no person, while the person is refused", async () => {
      const callers: Record<string, Actor> = {
        person: PERSON,
        system: { type: "system", name: "unattendedRun" },
        internal: { type: "internal", codePath: "packages/api/email-confirmed-gate.test" },
      };
      const statuses: Record<string, Awaited<ReturnType<typeof answerOf>>> = {};
      const asked: unknown[] = [];
      for (const [name, actor] of Object.entries(callers)) {
        const { post, assertEmailConfirmed } = mounted({
          credential: "project",
          actor,
          scope: { tier: "project", id: "project_1" },
          confirmations: nobodyConfirmed(),
        });
        statuses[name] = await answerOf(await post("/api/things/project_1/run"));
        if (name !== "person") asked.push(...assertEmailConfirmed.mock.calls);
      }

      expect(statuses.person).toEqual(REFUSED);
      expect({ system: statuses.system?.status, internal: statuses.internal?.status }).toEqual({
        system: 200,
        internal: 200,
      });
      expect(asked).toEqual([]);
    });
  });
});

describe("given keys that resolve to a person whose address is unconfirmed", () => {
  describe("when a project key, an organization api key and a CLI token each send to a URL", () => {
    /** @scenario "An api key, a project key or a CLI token resolving to an unconfirmed owner is refused" */
    it("answers each 403 email_confirmation_required and asks about the owner each time", async () => {
      const answers: Record<string, Awaited<ReturnType<typeof answerOf>>> = {};
      const owners: unknown[] = [];
      const doors: readonly [DoorCredential, RestCaller["scope"]][] = [
        ["project", { tier: "project", id: "project_1" }],
        ["api_key", { tier: "organization", id: "org_acme" }],
        ["cli_token", { tier: "project", id: "project_1" }],
      ];
      for (const [credential, scope] of doors) {
        const { post, assertEmailConfirmed } = mounted({
          credential,
          actor: { type: "user", id: "key-owner" },
          scope,
          confirmations: nobodyConfirmed(),
        });
        answers[credential] = await answerOf(
          await post("/api/things/deliveries", { url: "https://hooks.example.test" }),
        );
        owners.push(...assertEmailConfirmed.mock.calls.map(([asked]) => asked.userId));
      }

      expect(answers).toEqual({ project: REFUSED, api_key: REFUSED, cli_token: REFUSED });
      expect(owners).toEqual(["key-owner", "key-owner", "key-owner"]);
    });
  });
});

describe("given a legacy project key that belongs to no person", () => {
  describe("when its project's organization holds no confirmed member", () => {
    /** @scenario "An ownerless project key is refused when its organization holds no confirmed member" */
    it("asks about the key's project and answers 403 email_confirmation_required", async () => {
      const { post, ran, assertEmailConfirmed } = mounted({
        credential: "project",
        actor: null,
        scope: { tier: "project", id: "project_unconfirmed_org" },
        confirmations: nobodyConfirmed(),
      });

      const answer = await answerOf(await post("/api/things/project_unconfirmed_org/run"));

      expect(answer).toEqual(REFUSED);
      expect(assertEmailConfirmed).toHaveBeenCalledWith(
        expect.objectContaining({ userId: null, projectId: "project_unconfirmed_org" }),
      );
      expect(ran).toEqual([]);
    });
  });

  describe("when its project's organization holds a confirmed member", () => {
    /** @scenario "An ownerless project key passes when its organization holds a confirmed member" */
    it("answers 200, having asked about the key's project", async () => {
      const { post, ran, assertEmailConfirmed } = mounted({
        credential: "project",
        actor: null,
        scope: { tier: "project", id: "project_confirmed_org" },
        confirmations: {
          people: new Set(),
          organizationsWithAConfirmedMember: new Set(["org_confirmed"]),
        },
      });

      const answer = await answerOf(await post("/api/things/project_confirmed_org/run"));

      expect(answer.status).toBe(200);
      expect(assertEmailConfirmed).toHaveBeenCalledWith(
        expect.objectContaining({ userId: null, projectId: "project_confirmed_org" }),
      );
      expect(ran).toEqual(["run"]);
    });
  });
});

describe("given an organization api key that belongs to no person and names no project", () => {
  describe("when it calls a route that mints a credential", () => {
    /** @scenario "An ownerless organization key is judged by its organization" */
    it("passes where its organization holds a confirmed member and is refused where none", async () => {
      const keyOf = (organization: string, confirmed: readonly string[]) =>
        mounted({
          credential: "api_key",
          actor: null,
          scope: { tier: "organization", id: organization },
          confirmations: {
            people: new Set(),
            organizationsWithAConfirmedMember: new Set(confirmed),
          },
        });
      const holding = keyOf("org_confirmed", ["org_confirmed"]);
      const empty = keyOf("org_unconfirmed", ["org_confirmed"]);

      const answers = {
        holding: (await answerOf(await holding.post("/api/things/keys"))).status,
        empty: await answerOf(await empty.post("/api/things/keys")),
      };

      expect(answers).toEqual({ holding: 200, empty: REFUSED });
      expect(holding.assertEmailConfirmed).toHaveBeenCalledWith({
        userId: null,
        projectId: null,
        organizationId: "org_confirmed",
      });
      expect({ holding: holding.ran, empty: empty.ran }).toEqual({
        holding: ["mintKey"],
        empty: [],
      });
    });
  });
});
