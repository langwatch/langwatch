/**
 * A REST router of four gated routes mounted on the real runtime and error handler, with the door's
 * email check answering from who is confirmed. Shared by the REST email-gate suites (ADR-220).
 */
import type { Actor } from "@langwatch/authorization";
import { HandledError } from "@langwatch/handled-error";
import { moduleApi } from "@langwatch/module";
import { vi } from "vitest";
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

export type DoorCredential = "browser" | "project" | "api_key" | "cli_token";

/** What the door asks auth (ADR-220): the person, else the key's project or organization. */
type EmailCheck = {
  userId: string | null;
  projectId: string | null;
  organizationId: string | null;
};

/** Who stands behind the email check: confirmed people, and organizations holding one. */
export type Confirmations = { people: Set<string>; organizationsWithAConfirmedMember: Set<string> };

const PROJECT_ORGANIZATION: Record<string, string> = {
  project_confirmed_org: "org_confirmed",
  project_unconfirmed_org: "org_unconfirmed",
  project_1: "org_acme",
};

/** auth's email check answering from who is confirmed: the person, else the key's organization. */
function emailCheckFrom({ confirmations }: { confirmations: Confirmations }) {
  return async ({ userId, projectId, organizationId }: EmailCheck): Promise<void> => {
    if (userId !== null && confirmations.people.has(userId)) return;
    const organization = projectId
      ? PROJECT_ORGANIZATION[projectId]
      : (organizationId ?? undefined);
    if (userId === null && organization !== undefined) {
      if (confirmations.organizationsWithAConfirmedMember.has(organization)) return;
    }
    throw new EmailConfirmationRequired();
  };
}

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

export function mounted({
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
  const assertEmailConfirmed = vi.fn(emailCheckFrom({ confirmations }));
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
  const routes = thingsRoutes({ credential });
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
export const nobodyConfirmed = (): Confirmations => ({
  people: new Set(),
  organizationsWithAConfirmedMember: new Set(),
});
export const PERSON: Actor = { type: "user", id: "sam" };
