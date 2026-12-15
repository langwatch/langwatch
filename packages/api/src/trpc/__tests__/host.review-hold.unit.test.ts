/**
 * The door asks whether the person behind a call waits on sign-up review for every procedure
 * marked spends, sendsToUrl or mintsCredential, whatever its declaration kind (ADR-223 decision 3).
 * @see specs/auth/sign-up-screening.feature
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

/** auth's refusal as the port raises it. */
class AccountUnderReview extends HandledError {
  constructor() {
    super("account_under_review", "Your account is being reviewed; this unlocks shortly.", {
      httpStatus: 403,
    });
  }
}

interface KeyApi {
  read(input: { projectId: string }): { ok: boolean };
  mintForProject(input: { projectId: string }): { ok: boolean };
  mintBySelf(input: { organizationId: string }): { ok: boolean };
  spend(input: { projectId: string }): { ok: boolean };
  runCode(input: { projectId: string }): { ok: boolean };
  deliver(input: { projectId: string; url?: string }): { ok: boolean };
  deliverDefault(input: { url?: string } | undefined): { ok: boolean };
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
  .mutation("mintBySelf")
  .withInput(organization)
  .withOutput(ok)
  .mutation("spend")
  .withInput(project)
  .withOutput(ok)
  .mutation("runCode")
  .withInput(project)
  .withOutput(ok)
  .mutation("deliver")
  .withInput(z.object({ projectId: z.string(), url: z.string().optional() }))
  .withOutput(ok)
  .mutation("deliverDefault")
  .withInput(z.object({ url: z.string().optional() }).optional())
  .withOutput(ok)
  .build();

function keyProcedures({ heard }: { heard: unknown[] }) {
  return defineTrpcRouter(KeyApi, contract)
    .procedure("read")
    .withPermission("annotations:view")
    .handle(({ app, input }) => app.read(input))
    .procedure("mintForProject")
    .mintsCredential()
    .withPermission("annotations:view")
    .handle(({ app, input }) => app.mintForProject(input))
    .procedure("mintBySelf")
    .mintsCredential()
    .serviceAuthorized({
      reason: "a test stand-in whose handler proves its own standing",
      permissions: ["organization:manage"],
      enforces: { organizationId: "the handler asks organization:manage itself" },
    })
    .handle(({ app, input }) => app.mintBySelf(input))
    .procedure("spend")
    .onRefused(({ actor }) => {
      heard.push(actor);
    })
    .spends()
    .withPermission("annotations:view")
    .handle(({ app, input }) => app.spend(input))
    .procedure("runCode")
    .runsCode()
    .withPermission("annotations:view")
    .handle(({ app, input }) => app.runCode(input))
    .procedure("deliver")
    .sendsToUrl({ when: (input: Readonly<Record<string, unknown>>) => input.url !== undefined })
    .withPermission("annotations:view")
    .handle(({ app, input }) => app.deliver(input))
    .procedure("deliverDefault")
    .sendsToUrl({ when: (input: Readonly<Record<string, unknown>>) => input.url !== undefined })
    .noPermission({ reason: "a test stand-in that sends to a default address when given none" })
    .handle(({ app, input }) => app.deliverDefault(input))
    .build();
}

function served({ userId, underReview }: { userId: string | null; underReview: boolean }) {
  const authz = createApiDouble<Authorize>({
    getDecision: async (): Promise<PermissionDecision> => ({
      permitted: true,
      organizationRole: "MEMBER",
    }),
    checkScopeLineage: async () => ({ kind: "consistent" }),
    organizationOf: async () => "org_acme",
    projectKindOf: async () => "application",
    assertSecondFactor: async () => undefined,
    assertEmailConfirmed: async () => undefined,
    assertReviewSettled: async () => {
      if (underReview) throw new AccountUnderReview();
    },
  });
  const reviewCheck = vi.spyOn(
    authz as Pick<Authorize, "assertReviewSettled">,
    "assertReviewSettled",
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
    mintBySelf: answer("mintBySelf"),
    spend: answer("spend"),
    runCode: answer("runCode"),
    deliver: answer("deliver"),
    deliverDefault: answer("deliverDefault"),
  };
  const trpc = TrpcHost.create({
    sessions: SessionReader.create({
      verify: async () => (userId === null ? null : { userId, sessionId: "session-1" }),
    }),
    authz,
  });
  trpc.mount(composeTrpcRouters("keys", [keyProcedures({ heard })]), () => application);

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

  return { call, mutate, reviewCheck, ran, heard };
}

const input = (value: unknown) => encodeURIComponent(JSON.stringify(value));

/** The refusal a single tRPC answer carries: the handled code and the HTTP status. */
function refusalOf(answer: unknown): { code: string | null; httpStatus: number | null } {
  const error = (answer as { error?: { message?: string; data?: { httpStatus?: number } } }).error;

  return { code: error?.message ?? null, httpStatus: error?.data?.httpStatus ?? null };
}

const REFUSED = { code: "account_under_review", httpStatus: 403 };

describe("given a person in a browser session whose account waits on review", () => {
  describe("when they call procedures marked mintsCredential, spends and sendsToUrl", () => {
    /** @scenario "Every route and procedure that spends, mints a credential or sends to a URL asks the door about its caller's account" */
    it("refuses each with account_under_review, 403, before any handler runs", async () => {
      const { mutate, ran, heard } = served({ userId: "sam", underReview: true });

      const answers = {
        permission: refusalOf(await mutate("keys.mintForProject", { projectId: "p1" })),
        serviceAuthorized: refusalOf(
          await mutate("keys.mintBySelf", { organizationId: "org_acme" }),
        ),
        spent: refusalOf(await mutate("keys.spend", { projectId: "p1" })),
        delivered: refusalOf(
          await mutate("keys.deliver", { projectId: "p1", url: "https://hooks.example.test" }),
        ),
      };

      expect(answers).toEqual({
        permission: REFUSED,
        serviceAuthorized: REFUSED,
        spent: REFUSED,
        delivered: REFUSED,
      });
      expect(ran).toEqual([]);
      expect(heard).toEqual([{ type: "user", id: "sam" }]);
    });
  });

  describe("when a sendsToUrl procedure gets no input object to read", () => {
    /** @scenario "Every route and procedure that spends, mints a credential or sends to a URL asks the door about its caller's account" */
    it("holds it, as the REST door does when the input was never read", async () => {
      const { mutate, ran } = served({ userId: "sam", underReview: true });

      expect(refusalOf(await mutate("keys.deliverDefault", undefined))).toEqual(REFUSED);
      expect(ran).toEqual([]);
    });
  });

  describe("when they read through an unmarked procedure, or deliver to no URL", () => {
    /** @scenario "Every route and procedure that spends, mints a credential or sends to a URL asks the door about its caller's account" */
    it("answers both and asks nothing about the account", async () => {
      const { call, mutate, ran, reviewCheck } = served({ userId: "sam", underReview: true });

      const read = (await call(`keys.read?input=${input({ projectId: "p1" })}`)) as {
        result?: unknown;
      };
      const delivered = (await mutate("keys.deliver", { projectId: "p1" })) as { result?: unknown };

      expect(read.result).toBeDefined();
      expect(delivered.result).toBeDefined();
      expect(ran).toEqual(["read", "deliver"]);
      expect(reviewCheck).not.toHaveBeenCalled();
    });
  });
});

describe("given a person whose account does not wait on review", () => {
  describe("when one batch calls two gated procedures and a later request calls one again", () => {
    /** @scenario "Every route and procedure that spends, mints a credential or sends to a URL asks the door about its caller's account" */
    it("asks about the person once for the batch and again for the next request", async () => {
      const { mutate, reviewCheck, ran } = served({ userId: "sam", underReview: false });

      await mutate("keys.spend,keys.deliver?batch=1", {
        0: { projectId: "p1" },
        1: { projectId: "p1", url: "https://hooks.example.test" },
      });
      const batchAsks = reviewCheck.mock.calls.length;
      await mutate("keys.spend", { projectId: "p1" });

      expect(ran).toEqual(["spend", "deliver", "spend"]);
      expect({ batchAsks, total: reviewCheck.mock.calls.length }).toEqual({
        batchAsks: 1,
        total: 2,
      });
      expect(reviewCheck).toHaveBeenCalledWith({ userId: "sam" });
    });
  });

  describe("when one batch mints a credential twice and spends once", () => {
    /** @scenario "A review read that fails holds a credential mint and lets spending and sending through" */
    it("asks once to hold the mints should the review not be read, and once for the spend", async () => {
      const { mutate, reviewCheck, ran } = served({ userId: "sam", underReview: false });

      await mutate("keys.mintForProject,keys.mintForProject,keys.spend?batch=1", {
        0: { projectId: "p1" },
        1: { projectId: "p1" },
        2: { projectId: "p1" },
      });

      expect(ran).toEqual(["mintForProject", "mintForProject", "spend"]);
      expect(reviewCheck).toHaveBeenCalledTimes(2);
      expect(reviewCheck).toHaveBeenCalledWith({ userId: "sam", failClosed: true });
      expect(reviewCheck).toHaveBeenCalledWith({ userId: "sam" });
    });
  });
});

describe("given a procedure that reaches the workflow runner", () => {
  describe("when one batch spends and runs code", () => {
    /** @scenario "Every door that reaches the workflow runner carries the runsCode mark" */
    it("asks about the person for the runner apart from the spend, and refuses when held", async () => {
      const { mutate, reviewCheck, ran } = served({ userId: "sam", underReview: false });

      await mutate("keys.spend,keys.runCode?batch=1", {
        0: { projectId: "p1" },
        1: { projectId: "p1" },
      });

      // A batch runs its calls together; the spend asks the address first (ADR-220 decision 10).
      expect(ran.toSorted()).toEqual(["runCode", "spend"]);
      expect(reviewCheck).toHaveBeenCalledTimes(2);
      expect(reviewCheck).toHaveBeenCalledWith({ userId: "sam", runsCode: true });
      expect(reviewCheck).toHaveBeenCalledWith({ userId: "sam" });
      const held = served({ userId: "sam", underReview: true });
      expect(refusalOf(await held.mutate("keys.runCode", { projectId: "p1" }))).toEqual(REFUSED);
    });
  });
});

describe("given a request that carries a key and no session", () => {
  /** @scenario "A key with no person behind it is held while a member of its organization waits on review" */
  it("is refused as unauthenticated before any hold or handler, as tRPC has no key door", async () => {
    const { mutate, reviewCheck, ran } = served({ userId: null, underReview: false });

    const answer = await mutate("keys.spend", { projectId: "p1" });

    expect((answer as { error?: { data?: { code?: string } } }).error?.data?.code).toBe(
      "UNAUTHORIZED",
    );
    expect(ran).toEqual([]);
    expect(reviewCheck).not.toHaveBeenCalled();
  });
});
