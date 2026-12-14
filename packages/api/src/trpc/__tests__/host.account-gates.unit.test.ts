/**
 * The door asks a gated procedure's account gates in one fixed order, each at its own marks: the
 * address (ADR-220 decision 10) before the sign-up review (ADR-223 decision 3).
 * @see packages/api/specs/email-confirmed-door.feature
 */

import type { PermissionDecision } from "@langwatch/authorization";
import { HandledError } from "@langwatch/handled-error";
import { defineTrpcContract, moduleApi } from "@langwatch/module";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { createApiDouble } from "../../__tests__/api-double.ts";
import type { Authorize } from "../../access/access.ts";
import { SessionReader } from "../../hosting/session-reader.ts";
import { composeTrpcRouters } from "../compose.ts";
import { TrpcHost } from "../host.ts";
import { defineTrpcRouter } from "../runtime.ts";

/** auth's two refusals as the port raises them. */
class EmailConfirmationRequired extends HandledError {
  constructor() {
    super("email_confirmation_required", "Confirm your email address to continue.", {
      httpStatus: 403,
    });
  }
}

class AccountUnderReview extends HandledError {
  constructor() {
    super("account_under_review", "Your account is being reviewed; this unlocks shortly.", {
      httpStatus: 403,
    });
  }
}

interface GatedApi {
  spend(input: { projectId: string }): { ok: boolean };
  found(input: { name: string }): { ok: boolean };
  warm(input: { projectId: string }): { ok: boolean };
}

const GatedApi = moduleApi<GatedApi>()("organization");

const project = z.object({ projectId: z.string() });
const ok = z.object({ ok: z.boolean() });

const contract = defineTrpcContract("gated")
  .mutation("spend")
  .withInput(project)
  .withOutput(ok)
  .mutation("found")
  .withInput(z.object({ name: z.string() }))
  .withOutput(ok)
  .mutation("warm")
  .withInput(project)
  .withOutput(ok)
  .build();

const procedures = defineTrpcRouter(GatedApi, contract)
  .procedure("spend")
  .spends()
  .withPermission("annotations:view")
  .handle(({ app, input }) => app.spend(input))
  .procedure("found")
  .createsTenant()
  .noPermission({ reason: "a test stand-in that founds a tenant before any membership" })
  .handle(({ app, input }) => app.found(input))
  .procedure("warm")
  .runsCode()
  .withPermission("annotations:view")
  .handle(({ app, input }) => app.warm(input))
  .build();

function served({ confirmed, underReview }: { confirmed: boolean; underReview: boolean }) {
  const asked: string[] = [];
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
      asked.push("address");
      if (!confirmed) throw new EmailConfirmationRequired();
    },
    assertReviewSettled: async () => {
      asked.push("review");
      if (underReview) throw new AccountUnderReview();
    },
  });
  const ran: string[] = [];
  const answer = (name: string) => () => {
    ran.push(name);
    return { ok: true };
  };
  const application: GatedApi = {
    spend: answer("spend"),
    found: answer("found"),
    warm: answer("warm"),
  };
  const trpc = TrpcHost.create({
    sessions: SessionReader.create({
      verify: async () => ({ userId: "sam", sessionId: "session-1" }),
    }),
    authz,
  });
  trpc.mount(composeTrpcRouters("gated", [procedures]), () => application);

  const mutate = async (path: string, body: unknown) => {
    const response = await fetchRequestHandler({
      endpoint: TrpcHost.path,
      req: new Request(`http://api.test${TrpcHost.path}/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      router: trpc.router,
      createContext: ({ req }) => trpc.context({ request: req }),
    });

    return (await response.json()) as unknown;
  };

  return { mutate, asked, ran };
}

/** The refusal a single tRPC answer carries: the handled code and the HTTP status, or none. */
function refusalOf(answer: unknown): { code: string | null; httpStatus: number | null } {
  const error = (answer as { error?: { message?: string; data?: { httpStatus?: number } } }).error;

  return { code: error?.message ?? null, httpStatus: error?.data?.httpStatus ?? null };
}

const PASSED = { code: null, httpStatus: null };

describe("given a person whose address is unconfirmed and whose account waits on review", () => {
  describe("when they call a procedure that spends, then confirm and call it again", () => {
    /** @scenario "An account both unconfirmed and under review is told to confirm its address first" */
    it("refuses first for the address without asking the review, then for the review", async () => {
      const unconfirmed = served({ confirmed: false, underReview: true });
      const confirmed = served({ confirmed: true, underReview: true });

      const first = refusalOf(await unconfirmed.mutate("gated.spend", { projectId: "p1" }));
      const second = refusalOf(await confirmed.mutate("gated.spend", { projectId: "p1" }));

      expect({ first, second }).toEqual({
        first: { code: "email_confirmation_required", httpStatus: 403 },
        second: { code: "account_under_review", httpStatus: 403 },
      });
      expect({ unconfirmed: unconfirmed.asked, confirmed: confirmed.asked }).toEqual({
        unconfirmed: ["address"],
        confirmed: ["address", "review"],
      });
      expect([...unconfirmed.ran, ...confirmed.ran]).toEqual([]);
    });
  });
});

describe("given a person whose account waits on review", () => {
  describe("when they create a tenant, first unconfirmed and then confirmed", () => {
    /** @scenario "Creating a tenant asks the address and never the review" */
    it("refuses the unconfirmed call, runs the confirmed one and never asks the review", async () => {
      const unconfirmed = served({ confirmed: false, underReview: true });
      const confirmed = served({ confirmed: true, underReview: true });

      const refused = refusalOf(await unconfirmed.mutate("gated.found", { name: "Acme" }));
      const founded = refusalOf(await confirmed.mutate("gated.found", { name: "Acme" }));

      expect({ refused, founded }).toEqual({
        refused: { code: "email_confirmation_required", httpStatus: 403 },
        founded: PASSED,
      });
      expect([...unconfirmed.asked, ...confirmed.asked]).toEqual(["address", "address"]);
      expect(confirmed.ran).toEqual(["found"]);
    });
  });
});

describe("given a person whose address is unconfirmed and whose account does not wait on review", () => {
  describe("when they call a procedure marked only as reaching the workflow runner", () => {
    /** @scenario "A procedure that reaches the workflow runner asks the review and not the address" */
    it("runs it, having asked only the review", async () => {
      const { mutate, asked, ran } = served({ confirmed: false, underReview: false });

      expect(refusalOf(await mutate("gated.warm", { projectId: "p1" }))).toEqual(PASSED);
      expect(asked).toEqual(["review"]);
      expect(ran).toEqual(["warm"]);
    });
  });
});
