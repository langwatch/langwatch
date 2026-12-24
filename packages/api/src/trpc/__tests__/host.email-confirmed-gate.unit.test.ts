/**
 * The door asks whether the person behind a call has confirmed their address for every procedure
 * marked spends, sendsToUrl or mintsCredential, whatever its declaration kind (ADR-220).
 * @see packages/api/specs/email-confirmed-door.feature
 */

import type { PermissionDecision } from "@langwatch/authorization";
import { HandledError } from "@langwatch/handled-error";
import { defineTrpcContract, moduleApi } from "@langwatch/module";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createApiDouble } from "../../__tests__/api-double.ts";
import type { Authorize } from "../../access/access.ts";
import { SessionReader } from "../../hosting/session-reader.ts";
import { composeTrpcRouters } from "../compose.ts";
import { TrpcHost } from "../host.ts";
import { defineTrpcRouter } from "../runtime.ts";

/** auth's refusal as the port raises it; the code and status are ADR-220's constants. */
class EmailConfirmationRequired extends HandledError {
  constructor() {
    super("email_confirmation_required", "confirm your email address first", { httpStatus: 403 });
  }
}

interface KeyApi {
  read(input: { projectId: string }): { ok: boolean };
  mintForProject(input: { projectId: string }): { ok: boolean };
  mintForOrganization(input: { organizationId: string }): { ok: boolean };
  mintBySelf(input: { organizationId: string }): { ok: boolean };
  spend(input: { projectId: string }): { ok: boolean };
  deliver(input: { projectId: string; url?: string }): { ok: boolean };
}

const KeyApi = moduleApi<KeyApi>()("api-key");

const project = z.object({ projectId: z.string() });
const organization = z.object({ organizationId: z.string() });
const ok = z.object({ ok: z.boolean() });

const contract = defineTrpcContract("keys")
  .query("read")
  .withInput(project)
  .withOutput(ok)
  .mutation("mintForProject")
  .withInput(project)
  .withOutput(ok)
  .mutation("mintForOrganization")
  .withInput(organization)
  .withOutput(ok)
  .mutation("mintBySelf")
  .withInput(organization)
  .withOutput(ok)
  .build();

const outboundContract = defineTrpcContract("outbound")
  .mutation("spend")
  .withInput(project)
  .withOutput(ok)
  .mutation("deliver")
  .withInput(z.object({ projectId: z.string(), url: z.string().optional() }))
  .withOutput(ok)
  .build();

function keyProcedures() {
  return defineTrpcRouter(KeyApi, contract)
    .procedure("read")
    .withPermission("annotations:view")
    .handle(({ app, input }) => app.read(input))
    .procedure("mintForProject")
    .mintsCredential()
    .withPermission("annotations:view")
    .handle(({ app, input }) => app.mintForProject(input))
    .procedure("mintForOrganization")
    .mintsCredential()
    .noPermission({
      reason: "a test stand-in for a key minted for the caller's own organization",
      allow: { organizationId: "the organization the key is minted for" },
    })
    .handle(({ app, input }) => app.mintForOrganization(input))
    .procedure("mintBySelf")
    .mintsCredential()
    .serviceAuthorized({
      reason: "a test stand-in whose handler proves its own standing",
      permissions: ["organization:manage"],
      enforces: { organizationId: "the handler asks organization:manage itself" },
    })
    .handle(({ app, input }) => app.mintBySelf(input))
    .build();
}

/** Built inside the test: `.spends()` and `.sendsToUrl()` are ADR-220 decision 2's new marks. */
function outboundProcedures({ heard }: { heard: unknown[] }) {
  return defineTrpcRouter(KeyApi, outboundContract)
    .procedure("spend")
    .onRefused(({ actor }) => {
      heard.push(actor);
    })
    .spends()
    .withPermission("annotations:view")
    .handle(({ app, input }) => app.spend(input))
    .procedure("deliver")
    .sendsToUrl({ when: (input: Readonly<Record<string, unknown>>) => input.url !== undefined })
    .withPermission("annotations:view")
    .handle(({ app, input }) => app.deliver(input))
    .build();
}

function served({
  userId,
  confirmed,
  outbound = false,
}: {
  userId: string;
  confirmed: boolean;
  outbound?: boolean;
}) {
  const authz = createApiDouble<Authorize>({
    getDecision: async (): Promise<PermissionDecision> => ({
      permitted: true,
      organizationRole: "MEMBER",
    }),
    checkScopeLineage: async () => ({ kind: "consistent" }),
    organizationOf: async () => "org_acme",
    projectKindOf: async () => "application",
    assertSecondFactor: async () => undefined,
    assertEmailConfirmed: async () => {
      if (!confirmed) throw new EmailConfirmationRequired();
    },
    assertReviewSettled: async () => undefined,
  });
  const emailCheck = vi.spyOn(
    authz as Pick<Authorize, "assertEmailConfirmed">,
    "assertEmailConfirmed",
  );
  const ran: string[] = [];
  const heard: unknown[] = [];
  const answer = (name: string) => () => {
    ran.push(name);
    return { ok: true };
  };
  const application: KeyApi = {
    read: answer("read"),
    mintForProject: answer("mintForProject"),
    mintForOrganization: answer("mintForOrganization"),
    mintBySelf: answer("mintBySelf"),
    spend: answer("spend"),
    deliver: answer("deliver"),
  };
  const trpc = TrpcHost.create({
    sessions: SessionReader.create({ verify: async () => ({ userId, sessionId: "session-1" }) }),
    authz,
  });
  if (outbound)
    trpc.mount(composeTrpcRouters("outbound", [outboundProcedures({ heard })]), () => application);
  else trpc.mount(composeTrpcRouters("keys", [keyProcedures()]), () => application);

  const call = async (path: string, init?: RequestInit) => {
    const response = await fetchRequestHandler({
      endpoint: TrpcHost.path,
      req: new Request(`http://api.test${TrpcHost.path}/${path}`, init),
      router: trpc.router,
      createContext: ({ req }) => trpc.context({ request: req }),
    });

    return (await response.json()) as unknown;
  };
  const mutate = (path: string, body: unknown) =>
    call(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  return { call, mutate, emailCheck, ran, heard };
}

const input = (value: unknown) => encodeURIComponent(JSON.stringify(value));

/** The refusal a single tRPC answer carries: the handled code and the HTTP status. */
function refusalOf(answer: unknown): { code: string | null; httpStatus: number | null } {
  const error = (answer as { error?: { message?: string; data?: { httpStatus?: number } } }).error;

  return { code: error?.message ?? null, httpStatus: error?.data?.httpStatus ?? null };
}

const REFUSED = { code: "email_confirmation_required", httpStatus: 403 };

describe("given a person in a browser session whose address is unconfirmed", () => {
  describe("when they call a credential-minting procedure of each declaration kind", () => {
    /** @scenario "The door refuses an unconfirmed owner a gated procedure of every declaration kind on tRPC" */
    it("refuses each with email_confirmation_required, 403, before any handler runs", async () => {
      const { mutate, ran } = served({ userId: "sam", confirmed: false });

      const answers = {
        permission: refusalOf(await mutate("keys.mintForProject", { projectId: "p1" })),
        noPermission: refusalOf(
          await mutate("keys.mintForOrganization", { organizationId: "org_acme" }),
        ),
        serviceAuthorized: refusalOf(
          await mutate("keys.mintBySelf", { organizationId: "org_acme" }),
        ),
      };

      expect(answers).toEqual({
        permission: REFUSED,
        noPermission: REFUSED,
        serviceAuthorized: REFUSED,
      });
      expect(ran).toEqual([]);
    });
  });

  describe("when they call a procedure marked spends and one marked sendsToUrl", () => {
    /** @scenario "tRPC procedures carry the spends and sendsToUrl marks REST routes have" */
    it("refuses both with email_confirmation_required, 403, before any handler runs", async () => {
      const { mutate, ran } = served({ userId: "sam", confirmed: false, outbound: true });

      const spent = refusalOf(await mutate("outbound.spend", { projectId: "p1" }));
      const delivered = refusalOf(
        await mutate("outbound.deliver", { projectId: "p1", url: "https://hooks.example.test" }),
      );

      expect({ spent, delivered }).toEqual({ spent: REFUSED, delivered: REFUSED });
      expect(ran).toEqual([]);
    });
  });

  describe("when they read through an unmarked procedure and then mint", () => {
    /** @scenario "An unconfirmed owner still reads through an unmarked procedure" */
    it("answers the read and refuses the mint", async () => {
      const { call, mutate, ran } = served({ userId: "sam", confirmed: false });

      const read = (await call(`keys.read?input=${input({ projectId: "p1" })}`)) as {
        result?: unknown;
      };
      const minted = refusalOf(await mutate("keys.mintForProject", { projectId: "p1" }));

      expect(read.result).toBeDefined();
      expect(minted).toEqual(REFUSED);
      expect(ran).toEqual(["read"]);
    });
  });
});

describe("given a person in a browser session whose address is confirmed", () => {
  describe("when one batch calls two gated procedures and a later request calls one again", () => {
    /** @scenario "A tRPC batch asks the email check once and the next request asks again" */
    it("asks about the person once for the batch and again for the next request", async () => {
      const { mutate, emailCheck, ran } = served({ userId: "sam", confirmed: true });

      await mutate("keys.mintForProject,keys.mintForProject?batch=1", {
        0: { projectId: "p1" },
        1: { projectId: "p1" },
      });
      const batchAsks = emailCheck.mock.calls.length;
      await mutate("keys.mintForProject", { projectId: "p1" });

      expect(ran).toEqual(["mintForProject", "mintForProject", "mintForProject"]);
      expect({ batchAsks, total: emailCheck.mock.calls.length }).toEqual({
        batchAsks: 1,
        total: 2,
      });
      expect(emailCheck).toHaveBeenCalledWith(expect.objectContaining({ userId: "sam" }));
    });
  });
});

describe("given a gated procedure that declares a refusal hook", () => {
  describe("when an unconfirmed person and then a confirmed person call it", () => {
    /** @scenario "A procedure's refusal hook hears an email refusal once and a pass never" */
    it("hears the unconfirmed person's refusal once and nothing of the confirmed call", async () => {
      const unconfirmed = served({ userId: "sam", confirmed: false, outbound: true });
      const confirmed = served({ userId: "ana", confirmed: true, outbound: true });

      const refused = refusalOf(await unconfirmed.mutate("outbound.spend", { projectId: "p1" }));
      await confirmed.mutate("outbound.spend", { projectId: "p1" });

      expect(refused).toEqual(REFUSED);
      expect({ unconfirmed: unconfirmed.heard, confirmed: confirmed.heard }).toEqual({
        unconfirmed: [{ type: "user", id: "sam" }],
        confirmed: [],
      });
      expect(confirmed.ran).toEqual(["spend"]);
    });
  });
});
