/**
 * An agent suspends one account after its operator approved with a passkey (ADR-209), against
 * Postgres when `LANGWATCH_TEST_DATABASE_URL` names one and the memory twins always.
 * @see modules/staff-access/specs/staff-access-suspend.feature
 */
import { ClientAddress } from "@langwatch/api/policy";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { StaffAccessDoorSession } from "@langwatch/staff-access-contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import { PostgresStaffAccessRepositories } from "../../repositories/prisma/prisma.staff-access.repositories.ts";
import type { StaffAccessRepositories } from "../../repositories/staff-access.repositories.ts";
import {
  AGENT_IP,
  OLIVIA,
  PEDRO,
  requestBody,
  staffAccessWorld,
  VERIFIER,
  type StaffAccessWorld,
} from "./support/staff-access-world.ts";

type Backend = Readonly<{ name: string; repositories: () => StaffAccessRepositories }>;
type Agent = Awaited<ReturnType<StaffAccessWorld["enrol"]>>;

const SAM = "user_sam";
const SAM_EMAIL = "user_sam@langwatch.test";

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

function requestFrom({ bearer, ip = AGENT_IP }: { bearer: string; ip?: string }): Request {
  const request = new Request("https://app.langwatch.test/api/staff-access/ops/suspensions", {
    headers: { authorization: `Bearer ${bearer}`, "user-agent": "langwatch-cli" },
  });
  ClientAddress.fromTrustedProxies({}).handle({ request, socketAddress: ip });
  return request;
}

async function pendingSuspend({ w, agent }: { w: StaffAccessWorld; agent: Agent }) {
  return w.app.createRequest({
    session: agent.session,
    body: requestBody({
      scopes: ["account:suspend"],
      subjectUserId: SAM,
      reason: "suspend an abusive account",
    }),
  });
}

/** Approved by Olivia with Sam's email typed, redeemed, and read back through the door. */
async function liveSuspend({ w, agent }: { w: StaffAccessWorld; agent: Agent }) {
  const created = await pendingSuspend({ w, agent });
  await w.approve({
    choice: { requestId: created.requestId, spendApproved: false, typedAccountEmail: SAM_EMAIL },
  });
  const answer = await w.app.redeem({
    session: agent.session,
    requestId: created.requestId,
    codeVerifier: VERIFIER,
  });
  return { requestId: created.requestId, answer, session: await doorSession({ w, answer }) };
}

async function doorSession({
  w,
  answer,
}: {
  w: StaffAccessWorld;
  answer: { opsToken?: string | undefined };
}): Promise<StaffAccessDoorSession> {
  const caller = await w.app.staffAccessDoor.identify?.({
    request: requestFrom({ bearer: answer.opsToken ?? "" }),
  });
  return caller?.session as StaffAccessDoorSession;
}

function scenarios(backend: Backend): void {
  const world = () => staffAccessWorld({ repositories: backend.repositories() });

  describe(`on ${backend.name}`, () => {
    /** @scenario "The approval page shows the account to suspend" */
    it("shows Sam's email, id and what a suspension would change beside the reason", async () => {
      const w = world();
      const agent = await w.enrol();
      const created = await pendingSuspend({ w, agent });

      const page = await w.app.getApprovalRequest({
        ...w.operator(OLIVIA),
        requestId: created.requestId,
      });

      expect(page).toMatchObject({
        scopes: ["account:suspend"],
        subjectUserId: SAM,
        subjectEmail: SAM_EMAIL,
        typedAccountEmailRequired: true,
        reason: "suspend an abusive account",
        suspendPreview: { userId: SAM, ownOrganizations: [{ organizationId: "org_own" }] },
      });
    });

    /** @scenario "The approval page shows the account to suspend" */
    it("refuses an approval without the account's email typed", async () => {
      const w = world();
      const agent = await w.enrol();
      const created = await pendingSuspend({ w, agent });

      await expect(
        codeOf(
          w.approve({
            choice: {
              requestId: created.requestId,
              spendApproved: false,
              typedAccountEmail: "someone@else.test",
            },
          }),
        ),
      ).resolves.toBe("account_email_mismatch");
    });

    /** @scenario "An unapproved agent call is refused" */
    it("refuses an unapproved request's redeem and suspends nobody", async () => {
      const w = world();
      const agent = await w.enrol();
      const created = await pendingSuspend({ w, agent });

      await expect(
        codeOf(
          w.app.redeem({
            session: agent.session,
            requestId: created.requestId,
            codeVerifier: VERIFIER,
          }),
        ),
      ).resolves.toBe("request_not_approved");
      await expect(
        codeOf(w.app.suspendAccount({ session: agent.session, body: { userId: SAM } })),
      ).resolves.toBe("not_found");
      expect(w.state.suspensions).toEqual([]);
    });

    /** @scenario "A suspend approval mints only an ops token" */
    it("answers an ops token and no organization key", async () => {
      const w = world();
      const { answer } = await liveSuspend({ w, agent: await w.enrol() });

      expect(answer.opsToken).toEqual(expect.stringMatching(/^lwsa_/));
      expect(answer.apiKey).toBeUndefined();
      expect(w.state.minted).toEqual([]);
    });

    /** @scenario "The door answers opsSuspend:create only for an account:suspend session" */
    it("permits opsSuspend:create to the suspend session and refuses it to ops:read", async () => {
      const w = world();
      const agent = await w.enrol();
      const suspend = await liveSuspend({ w, agent });
      const read = await w.app.createRequest({
        session: agent.session,
        body: requestBody({ scopes: ["ops:read"] }),
      });
      await w.approve({ choice: { requestId: read.requestId, spendApproved: false } });
      const readAnswer = await w.app.redeem({
        session: agent.session,
        requestId: read.requestId,
        codeVerifier: VERIFIER,
      });
      const readSession = await doorSession({ w, answer: readAnswer });
      const ask = (
        session: StaffAccessDoorSession,
        permission: "opsSuspend:create" | "opsRead:view",
      ) =>
        w.app.staffAccessDoor.authorizePlatform?.({
          caller: { actor: null, scope: null, session } as never,
          permission,
        });

      expect(ask(suspend.session, "opsSuspend:create")).toEqual({ permitted: true });
      expect(ask(suspend.session, "opsRead:view")).toEqual({ permitted: false });
      expect(ask(readSession, "opsSuspend:create")).toEqual({ permitted: false });
    });

    /** @scenario "An approved agent suspends the person the passkey signed" */
    it("suspends Sam naming the agent, Olivia and the request, then ends the session", async () => {
      const w = world();
      const agent = await w.enrol();
      const { requestId, session } = await liveSuspend({ w, agent });

      const result = await w.app.suspendAccount({ session, body: { userId: SAM } });

      expect(result.suspension.status).toBe("active");
      expect(w.state.suspensions).toEqual([
        {
          userId: SAM,
          reason: "suspend an abusive account",
          actor: {
            kind: "agent",
            operatorUserId: OLIVIA,
            requesterId: agent.requester.id,
            requesterName: agent.requester.name,
            requestId,
          },
        },
      ]);
      const [row] = await w.repositories.requests.findById({ id: requestId });
      expect(row?.revokedAt).not.toBeNull();
      const trail = await w.repositories.events.findByRequest({ requestId });
      expect(trail.map((event) => event.permissions)).toEqual([["opsSuspend:create"]]);
    });

    /** @scenario "An approval suspends nobody else" */
    it("refuses a person the passkey did not sign and suspends nobody", async () => {
      const w = world();
      const { session } = await liveSuspend({ w, agent: await w.enrol() });

      await expect(
        codeOf(w.app.suspendAccount({ session, body: { userId: "user_ravi" } })),
      ).resolves.toBe("staff_suspend_subject_mismatch");
      expect(w.state.suspensions).toEqual([]);
    });

    /** @scenario "An approval is used once" */
    it("refuses the same ops token after the suspension ran", async () => {
      const w = world();
      const { answer, session } = await liveSuspend({ w, agent: await w.enrol() });
      await w.app.suspendAccount({ session, body: { userId: SAM } });

      await expect(codeOf(doorSession({ w, answer }))).resolves.toBe("staff_access_revoked");
      await expect(codeOf(w.app.suspendAccount({ session, body: { userId: SAM } }))).resolves.toBe(
        "staff_access_revoked",
      );
      expect(w.state.suspensions).toHaveLength(1);
    });

    /** @scenario "An expired approval is never redeemed" */
    it("refuses a redeem past the request's window and suspends nobody", async () => {
      const w = world();
      const agent = await w.enrol();
      const created = await pendingSuspend({ w, agent });
      await w.approve({
        choice: {
          requestId: created.requestId,
          spendApproved: false,
          typedAccountEmail: SAM_EMAIL,
        },
      });
      w.advance({ minutes: 3 * 60 });

      await expect(
        codeOf(
          w.app.redeem({
            session: agent.session,
            requestId: created.requestId,
            codeVerifier: VERIFIER,
          }),
        ),
      ).resolves.toBe("request_expired");
      expect(w.state.suspensions).toEqual([]);
    });

    /** @scenario "The agent's own keys cannot approve its request" */
    it("never treats the agent's requester session as an operator", async () => {
      const w = world();
      const agent = await w.enrol();
      const created = await pendingSuspend({ w, agent });

      await expect(
        codeOf(
          w.app.approve({
            actor: { type: "api_key", id: agent.requester.id },
            requestId: created.requestId,
            spendApproved: false,
            typedAccountEmail: SAM_EMAIL,
            assertion: {
              id: "x",
              rawId: "x",
              type: "public-key",
              response: { clientDataJSON: "e30", authenticatorData: "AA", signature: "AA" },
              clientExtensionResults: {},
            },
          }),
        ),
      ).resolves.toBe("not_found");
      expect(w.state.suspensions).toEqual([]);
    });

    /** @scenario "The agents page lists the requests waiting for your approval" */
    it("lists Olivia's own pending request as waiting for her and nobody else's", async () => {
      const w = world();
      const created = await pendingSuspend({ w, agent: await w.enrol() });

      const mine = await w.app.overview(w.operator(OLIVIA));
      const theirs = await w.app.overview(w.operator(PEDRO));
      const idsOf = (views: { requestId: string }[]) => views.map((view) => view.requestId);

      expect(mine.awaitingYou.find((view) => view.requestId === created.requestId)).toMatchObject({
        subjectEmail: SAM_EMAIL,
      });
      expect(mine.awaitingYou.every((view) => view.ownerUserId === OLIVIA)).toBe(true);
      expect(idsOf(theirs.awaitingYou)).not.toContain(created.requestId);
      w.advance({ minutes: 3 * 60 });
      const later = await w.app.overview(w.operator(OLIVIA));
      expect(idsOf(later.awaitingYou)).not.toContain(created.requestId);
    });
  });
}

describe("StaffAccessModule account suspension", () => {
  scenarios({ name: "memory", repositories: () => MemoryStaffAccessRepositories.create() });
});

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("staff-access-suspend-test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

/** Every row these tests write belongs to the two test operators. */
async function removeTestRows(): Promise<void> {
  const prisma = connection?.client;
  if (!prisma) return;
  const owners = { in: [OLIVIA, PEDRO] };
  const requests = await prisma.staffAccessRequest.findMany({
    where: { ownerUserId: owners },
    select: { id: true },
  });
  await prisma.staffAccessEvent.deleteMany({
    where: { requestId: { in: requests.map((request) => request.id) } },
  });
  await prisma.staffAccessRequest.deleteMany({ where: { ownerUserId: owners } });
  await prisma.staffAccessRequester.deleteMany({ where: { ownerUserId: owners } });
  await prisma.staffAccessChallenge.deleteMany({ where: { userId: owners } });
}

describe.skipIf(!connection)("StaffAccessModule account suspension on Postgres", () => {
  beforeAll(removeTestRows);
  afterAll(async () => {
    await removeTestRows();
    await connection?.client.$disconnect();
  });

  scenarios({
    name: "Postgres",
    repositories: () => {
      if (!connection) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");
      return PostgresStaffAccessRepositories.create({ prisma: connection.client });
    },
  });
});
