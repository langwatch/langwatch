import type { TrpcProcedureFactory, TrpcProcedureRequest } from "@langwatch/api/trpc";
/**
 * @vitest-environment node
 * Which validation mode each door asks for - a choice no request schema carries.
 * @see specs/organizations/organization-members-rest-api.feature
 * @see modules/auth/specs/turnstile-invites.feature
 */
import { SYSTEM_ACTORS } from "@langwatch/authorization";
import { TeamNotInOrganizationError } from "@langwatch/organization-contract";
import { describe, expect, it, vi } from "vitest";

import { inviteTrpcTransport } from "../invite.trpc.ts";
import { organizationManagementRest } from "../organization-management.rest.ts";

const ORGANIZATION_ID = "organization-1";

/** One batch, in the shape each door's own input schema parses it into. */
const REST_INPUT = {
  invites: [
    { email: "new@acme.test", role: "MEMBER", teams: [{ teamId: "team-1", role: "MEMBER" }] },
  ],
};
const TRPC_INPUT = {
  organizationId: ORGANIZATION_ID,
  invites: [
    { email: "new@acme.test", role: "MEMBER", teams: [{ teamId: "team-1", role: "MEMBER" }] },
  ],
};

/** An application that records the batch it was asked for and creates nothing. */
function recordingApp() {
  return {
    createInvitations: vi.fn<(input: unknown, by: unknown) => Promise<unknown[]>>(async () => []),
  };
}

const KEY_ID = "key-1";

/**
 * Runs one management route over the given application, as the runtime hands it over:
 * the key's owner as actor (null for a service key) and the key as organizationKeyContext.
 */
function answerRest(
  app: object,
  input: unknown,
  {
    operation = "createOrganizationInvites",
    actor = { type: "user", id: "user-1" },
  }: { operation?: string; actor?: { type: "user"; id: string } | null } = {},
): Promise<unknown> {
  const route = organizationManagementRest
    .router()
    .routes.find((candidate) => candidate.operation === operation);
  if (!route) throw new Error(`the management family declares no ${operation} route`);

  return Promise.resolve(
    route.handler(
      {
        app,
        input,
        scope: { tier: "organization", id: ORGANIZATION_ID },
        actor,
        signal: undefined,
      } as never,
      { apiKeyId: KEY_ID },
    ),
  );
}

/**
 * The procedures the namespace declares, recorded without building a tRPC
 * runtime: the mount hands the factory everything, the handler included. Named
 * the way the mount writes them, `<namespace>.<procedure>`.
 */
function trpcProcedure(dottedName: string): TrpcProcedureRequest<object> {
  const declared = new Map<string, TrpcProcedureRequest<object>>();
  const factory: TrpcProcedureFactory<object> = {
    procedure: (request) => {
      declared.set(request.procedure, request);

      return {};
    },
    router: (record) => record,
  };

  inviteTrpcTransport.router(factory, () => {
    throw new Error("the wire table never resolves an application");
  });

  const procedure = declared.get(dottedName);
  if (!procedure) throw new Error(`no procedure is declared as "${dottedName}"`);

  return procedure;
}

/**
 * Strict, as this family's published description promises: a batch naming a
 * team outside the organization is refused rather than answered 201 with
 * nothing created.
 */
describe("given the management REST door", () => {
  describe("when it creates a batch of invitations", () => {
    /** @scenario "Creating invites naming a team outside the organization is refused" */
    it("asks the application for strict validation", async () => {
      const app = recordingApp();

      await answerRest(app, REST_INPUT);

      expect(app.createInvitations.mock.calls[0]?.[0]).toMatchObject({
        organizationId: ORGANIZATION_ID,
        validation: "strict",
      });
    });

    it("lets the refusal for a team outside the organization through as it stands", async () => {
      const app = {
        createInvitations: vi.fn<() => Promise<never>>(async () => {
          throw new TeamNotInOrganizationError("team-elsewhere");
        }),
      };

      await expect(answerRest(app, REST_INPUT)).rejects.toMatchObject({
        code: "team_not_in_organization",
        httpStatus: 422,
      });
    });
  });
});

/** @see specs/rbac/grants-rest-api.feature */
describe("given an organization key on the management REST door", () => {
  /** @scenario A service key grants through the organization doors, bounded by its own grants */
  it("invites for a service key, answering as the key itself", async () => {
    const app = recordingApp();

    await answerRest(app, REST_INPUT, { actor: null });

    expect(app.createInvitations.mock.calls[0]?.[1]).toEqual({
      id: SYSTEM_ACTORS.organizationService,
      apiKeyId: KEY_ID,
    });
  });

  /** @scenario A personal key is bounded by the key, not by its owner */
  it("invites for a personal key as its owner, bounded by the key", async () => {
    const app = recordingApp();

    await answerRest(app, REST_INPUT);

    expect(app.createInvitations.mock.calls[0]?.[1]).toEqual({ id: "user-1", apiKeyId: KEY_ID });
  });

  /** @scenario A service key grants through the organization doors, bounded by its own grants */
  it("changes a member's role for a service key, answering as the key itself", async () => {
    // Refuses after recording who asked: only the caller handed over is under test here.
    const updateMember = vi.fn<(input: unknown, by: unknown) => Promise<never>>(async () => {
      throw new Error("recorded");
    });

    await expect(
      answerRest(
        { updateMember },
        { userId: "user-2", role: "MEMBER" },
        { operation: "updateOrganizationMember", actor: null },
      ),
    ).rejects.toThrow("recorded");

    expect(updateMember.mock.calls[0]?.[1]).toEqual({
      id: SYSTEM_ACTORS.managementApi,
      apiKeyId: KEY_ID,
    });
  });
});

/** Lenient, as the invite form has always been: it drops what it cannot grant. */
describe("given the browser's invite form over tRPC", () => {
  describe("when it creates a batch of invitations", () => {
    /** @scenario "The invite form drops a team assignment it cannot grant" */
    it("asks the application for lenient validation, and passes the batch on unchanged", async () => {
      const app = recordingApp();

      await (
        trpcProcedure("invite.createInvites").handle as (
          args: unknown,
          ...facts: unknown[]
        ) => Promise<unknown>
      )({ app, input: TRPC_INPUT, actor: { type: "user", id: "user-1" } }, null, null);

      expect(app.createInvitations.mock.calls[0]?.[0]).toEqual({
        ...TRPC_INPUT,
        validation: "lenient",
        humanCheck: { token: undefined, callerAddress: null },
      });
    });
  });
});

/** The procedure's arguments, as the runtime hands them: the session person, then the address. */
type ProcedureHandle = (args: unknown, person: unknown, callerAddress: unknown) => Promise<unknown>;

describe("given the browser's invite procedures carrying a challenge token", () => {
  const TOKEN = "XXXX.DUMMY.TOKEN.XXXX";
  const CALLER = "198.51.100.11";
  const actor = { type: "user", id: "user-1" };

  /** @scenario "The invite procedures carry the browser's token and the resolved caller to organization" */
  it("hands the invite form's token and the resolved caller to the application, not the batch", async () => {
    const app = recordingApp();

    await (trpcProcedure("invite.createInvites").handle as ProcedureHandle)(
      { app, input: { ...TRPC_INPUT, captchaToken: TOKEN }, actor },
      null,
      CALLER,
    );

    expect(app.createInvitations.mock.calls[0]?.[0]).toEqual({
      ...TRPC_INPUT,
      validation: "lenient",
      humanCheck: { token: TOKEN, callerAddress: CALLER },
    });
  });

  /** @scenario "The invite procedures carry the browser's token and the resolved caller to organization" */
  it("hands an acceptance's token and the resolved caller to the application", async () => {
    const acceptInvitation = vi.fn<(input: unknown, by: unknown) => Promise<unknown>>(async () => ({
      success: true,
    }));

    await (trpcProcedure("invite.acceptInvite").handle as ProcedureHandle)(
      { app: { acceptInvitation }, input: { inviteCode: "code-1", captchaToken: TOKEN }, actor },
      { name: "Sam", email: "sam@acme.test" },
      CALLER,
    );

    expect(acceptInvitation.mock.calls[0]?.[0]).toEqual({
      inviteCode: "code-1",
      humanCheck: { token: TOKEN, callerAddress: CALLER },
    });
  });
});
