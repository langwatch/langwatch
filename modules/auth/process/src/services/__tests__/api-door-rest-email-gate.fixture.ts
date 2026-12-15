/**
 * Four gated REST routes on packages/api's real runtime and error handler, behind auth's real door:
 * user, organization, authz and notification are the real modules over memory. Shared by the REST
 * email-gate suites (ADR-220); they live in auth because packages/api depending on auth is a cycle.
 */
import { createErrorHandler } from "@langwatch/api";
import { anyAuthenticated, deferredScope } from "@langwatch/api/access";
import type { RestCaller } from "@langwatch/api/hosting";
import { createRestRuntime, defineRestRouter } from "@langwatch/api/rest";
import type { Actor } from "@langwatch/authorization";
import { authzOverMemory } from "@langwatch/authz-process/testing";
import { moduleApi } from "@langwatch/module";
import { notificationsOverMemory } from "@langwatch/notification-process/testing";
import { organizationsOverMemory } from "@langwatch/organization-process/testing";
import { usersOverMemory } from "@langwatch/user-process/testing";
import { z } from "zod";

import { ApiDoorService } from "../api-door.service.ts";
import { emailCheckDoorPeers } from "./support/email-check-door-peers.ts";

type ThingsApi = {
  run(input: { projectId: string }): Promise<{ ok: boolean }>;
  mintKey(input: Record<string, never>): Promise<{ ok: boolean }>;
  deliver(input: { url?: string }): Promise<{ ok: boolean }>;
  notify(input: Record<string, never>): Promise<{ ok: boolean }>;
};

const ThingsApi = moduleApi<ThingsApi>()("workflow");

const UNAUDITED = "a test stand-in that records nothing";

export type DoorCredential = "browser" | "project" | "api_key" | "cli_token";

/** The projects authz places, each in its own organization. */
const PROJECT_ORGANIZATION: Record<string, string> = {
  project_1: "org_acme",
  project_confirmed_org: "org_confirmed",
  project_unconfirmed_org: "org_unconfirmed",
};

/** The four gated routes: one spends, one mints a credential, two send to a URL. */
function thingsRoutes({ credential }: { credential: DoorCredential }) {
  return defineRestRouter(ThingsApi)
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
}

/**
 * The real modules behind the door. `person` seats someone as an organization admin, their address
 * confirmed or not, and answers their id; `confirm` confirms it through the user module; `mount`
 * serves the routes to one caller; `authz` is the door's own, for a suite mounting its own routes.
 */
export async function gatedDoor() {
  const { users } = usersOverMemory();
  const { organizations, seatMember } = await organizationsOverMemory();
  const scopes = authzOverMemory();
  for (const [projectId, organizationId] of Object.entries(PROJECT_ORGANIZATION)) {
    scopes.placeProject({ projectId, teamId: `team_${projectId}`, organizationId });
  }
  const { notifications } = await notificationsOverMemory({ sendsEmail: true });
  const { authz } = ApiDoorService.create(
    emailCheckDoorPeers({ users, organizations, authz: scopes.authz, notifications }),
  ).door();
  const addresses = new Map<string, string>();

  const person = async ({
    name,
    confirmed,
    organizationId = "org_acme",
  }: {
    name: string;
    confirmed: boolean;
    organizationId?: string;
  }): Promise<string> => {
    const email = `${name}@${organizationId.replaceAll("_", "-")}.test`;
    const { id } = await users.create({ name, email, addressConfirmed: confirmed });
    addresses.set(id, email);
    seatMember({ organizationId, user: { id, email, emailVerified: confirmed } });
    scopes.seatMember({ organizationId, userId: id, role: "ADMIN" });
    const scope = { type: "ORGANIZATION" as const, id: organizationId };
    scopes.bindRole({ organizationId, userId: id, roleKey: "admin", scope });
    return id;
  };
  const confirm = async (userId: string) =>
    users.markEmailConfirmed({ userId, email: addresses.get(userId) ?? "" });

  return { person, confirm, authz, mount: mounting({ authz }) };
}

/** Serves the four routes to one caller, through the door's own authorization. */
function mounting({ authz }: { authz: ReturnType<ApiDoorService["door"]>["authz"] }) {
  return ({
    credential = "browser",
    actor,
    scope = null,
  }: {
    credential?: DoorCredential;
    actor: Actor | null;
    scope?: RestCaller["scope"];
  }) => {
    const ran: string[] = [];
    const app: ThingsApi = {
      run: async () => (ran.push("run"), { ok: true }),
      mintKey: async () => (ran.push("mintKey"), { ok: true }),
      deliver: async () => (ran.push("deliver"), { ok: true }),
      notify: async () => (ran.push("notify"), { ok: true }),
    };
    const caller = (): RestCaller => ({
      actor,
      scope,
      ...(credential === "browser" ? { browserSession: { id: "session-1" } } : {}),
      markUsed: () => undefined,
    });
    const server = createRestRuntime({
      identity: {
        authenticate: async () => caller(),
        identify: async () => caller(),
        authorize: () => ({ permitted: true, organizationRole: "MEMBER" }),
      },
      authorization: { forRequest: () => authz },
    }).mount(thingsRoutes({ credential }), {
      app: () => app,
      credential,
      onError: createErrorHandler(),
    });
    const post = (path: string, body?: unknown) =>
      server.request(path, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer sk-lw-test" },
        body: JSON.stringify(body ?? {}),
      });

    return { ran, post };
  };
}

/** The status and the handled code of one answer. */
export async function answerOf(
  response: Response,
): Promise<{ status: number; code: string | null }> {
  const body = (await response.json().catch(() => ({}))) as {
    code?: string;
    error?: string | { code?: string };
  };
  const code =
    body.code ?? (typeof body.error === "string" ? body.error : (body.error?.code ?? null));

  return { status: response.status, code };
}

export const REFUSED = { status: 403, code: "email_confirmation_required" };
