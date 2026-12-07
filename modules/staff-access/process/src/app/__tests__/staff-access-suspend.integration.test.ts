/**
 * An agent suspends accounts after its operator approved with a passkey (ADR-209), against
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
import { ownOrganizationOf } from "./support/staff-access-suspension-peers.ts";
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
const TOM = "user_tom";
const TOM_EMAIL = "user_tom@langwatch.test";
const RAVI = "user_ravi";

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

async function pendingSuspend({
  w,
  agent,
  subjects = [SAM],
}: {
  w: StaffAccessWorld;
  agent: Agent;
  subjects?: string[];
}) {
  return w.app.createRequest({
    session: agent.session,
    body: requestBody({
      scopes: ["account:suspend"],
      subjectUserIds: subjects,
      reason: "suspend an abusive account",
    }),
  });
}

/** Approved by Olivia with every email typed, redeemed, and read back through the door. */
async function liveSuspend({
  w,
  agent,
  subjects = [SAM],
}: {
  w: StaffAccessWorld;
  agent: Agent;
  subjects?: string[];
}) {
  const created = await pendingSuspend({ w, agent, subjects });
  await w.approve({
    choice: {
      requestId: created.requestId,
      spendApproved: false,
      typedAccountEmail: subjects.map((id) => `${id}@langwatch.test`).join("\n"),
    },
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

/** Pedro suspends the person in Ops, through the account suspension module itself. */
async function suspendInOps({ w, userId }: { w: StaffAccessWorld; userId: string }) {
  const suspensions = await w.accountSuspensions();
  const { outcomes } = await suspensions.suspend({
    userIds: [userId],
    reason: "abuse report",
    actor: { kind: "operator", operatorUserId: PEDRO },
  });
  expect(outcomes).toMatchObject([{ outcome: "suspended" }]);
}

/** Pedro lifts the person's suspension in Ops; a stalled lift stays under way. */
async function liftInOps({
  w,
  userId,
  stalls = false,
}: {
  w: StaffAccessWorld;
  userId: string;
  stalls?: boolean;
}) {
  const suspensions = await w.accountSuspensions();
  w.state.suspension.liftStalls = stalls;
  const lifted = await suspensions.unsuspend({
    userId,
    reason: "appeal upheld",
    operatorUserId: PEDRO,
  });
  w.state.suspension.liftStalls = false;
  expect(lifted.suspension.status).toBe(stalls ? "lifting" : "lifted");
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
        subjects: [{ userId: SAM, email: SAM_EMAIL }],
        typedAccountEmailRequired: true,
        reason: "suspend an abusive account",
        suspendPreviews: {
          accounts: [
            {
              userId: SAM,
              outcome: "previewed",
              preview: {
                userId: SAM,
                ownOrganizations: [{ organizationId: ownOrganizationOf(SAM) }],
              },
            },
          ],
        },
      });
    });

    /** @scenario "The approval page lists every account to suspend" */
    it("shows Sam and Tom, each with what suspending them would change", async () => {
      const w = world();
      const created = await pendingSuspend({ w, agent: await w.enrol(), subjects: [SAM, TOM] });

      const page = await w.app.getApprovalRequest({
        ...w.operator(OLIVIA),
        requestId: created.requestId,
      });

      expect(page.subjects).toEqual([
        { userId: SAM, email: SAM_EMAIL },
        { userId: TOM, email: TOM_EMAIL },
      ]);
      expect(page.suspendPreviews?.accounts.map((account) => account.userId)).toEqual([SAM, TOM]);
    });

    /** @scenario "A suspend request naming an account with no email is refused when it is made" */
    it("refuses a request naming Ravi, who has no email, by his user id, and creates none", async () => {
      const w = world();
      w.state.withoutEmail.add(RAVI);
      const agent = await w.enrol();

      const refusal = await pendingSuspend({ w, agent, subjects: [SAM, RAVI] }).then(
        () => undefined,
        (error: unknown) => error as { code?: string; message?: string },
      );

      expect(refusal?.code).toBe("staff_suspend_subject_without_email");
      expect(refusal?.message).toContain(RAVI);
      const since = w.state.at.subtract({ hours: 24 });
      await expect(
        w.repositories.requests.countSince({ requesterId: agent.requester.id, since }),
      ).resolves.toBe(0);
    });

    /** @scenario "A suspend request naming an account with no email is refused when it is made" */
    it("refuses Ravi's request by his missing email while his preview is refused for a lift", async () => {
      const w = world();
      w.state.withoutEmail.add(RAVI);
      await suspendInOps({ w, userId: RAVI });
      await liftInOps({ w, userId: RAVI, stalls: true });
      const suspensions = await w.accountSuspensions();
      const preview = await suspensions.previewSuspension({
        ...w.operator(OLIVIA),
        userIds: [RAVI],
      });
      expect(preview.accounts).toMatchObject([{ code: "account_suspension_lift_unfinished" }]);
      const agent = await w.enrol();

      await expect(codeOf(pendingSuspend({ w, agent, subjects: [RAVI] }))).resolves.toBe(
        "staff_suspend_subject_without_email",
      );
      const since = w.state.at.subtract({ hours: 24 });
      await expect(
        w.repositories.requests.countSince({ requesterId: agent.requester.id, since }),
      ).resolves.toBe(0);
    });

    /** @scenario "A batch approval asks for every account's email" */
    it("refuses one email of two, and approves both typed in any order", async () => {
      const w = world();
      const created = await pendingSuspend({ w, agent: await w.enrol(), subjects: [SAM, TOM] });
      const choice = { requestId: created.requestId, spendApproved: false };

      await expect(
        codeOf(w.approve({ choice: { ...choice, typedAccountEmail: SAM_EMAIL } })),
      ).resolves.toBe("account_email_mismatch");
      const [pending] = await w.repositories.requests.findById({ id: created.requestId });
      expect(pending?.status).toBe("pending");

      await w.approve({ choice: { ...choice, typedAccountEmail: `${TOM_EMAIL}\n${SAM_EMAIL}` } });
      const [approved] = await w.repositories.requests.findById({ id: created.requestId });
      expect(approved?.status).toBe("approved");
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
        codeOf(w.app.suspendAccount({ session: agent.session, body: { userIds: [SAM] } })),
      ).resolves.toBe("not_found");
      await expect(w.suspensions()).resolves.toEqual([]);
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

      const result = await w.app.suspendAccount({ session, body: { userIds: [SAM] } });

      expect(result.outcomes).toMatchObject([
        { userId: SAM, outcome: "suspended", result: { suspension: { status: "active" } } },
      ]);
      const suspended = await w.suspensions();
      expect(suspended.map(({ userId, reason, actor }) => ({ userId, reason, actor }))).toEqual([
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
      expect(trail.map((event) => [event.status, event.errorCode])).toEqual([[200, null]]);
    });

    /** @scenario "An approval suspends nobody else" */
    it("refuses a person the passkey did not sign and suspends nobody", async () => {
      const w = world();
      const { session } = await liveSuspend({ w, agent: await w.enrol() });

      await expect(
        codeOf(w.app.suspendAccount({ session, body: { userIds: ["user_ravi"] } })),
      ).resolves.toBe("staff_suspend_subject_mismatch");
      await expect(w.suspensions()).resolves.toEqual([]);
    });

    /** @scenario "An approval never runs after a signed person's suspension changed" */
    it.each([
      {
        change: "lifted after the passkey signed it",
        signedOver: (w: StaffAccessWorld) => suspendInOps({ w, userId: SAM }),
        since: (w: StaffAccessWorld) => liftInOps({ w, userId: SAM }),
      },
      {
        change: "a lift under way when it was signed that has since finished",
        signedOver: async (w: StaffAccessWorld) => {
          await suspendInOps({ w, userId: SAM });
          await liftInOps({ w, userId: SAM, stalls: true });
        },
        since: (w: StaffAccessWorld) => liftInOps({ w, userId: SAM }),
      },
      {
        change: "signed with a lift under way that is still under way",
        signedOver: async (w: StaffAccessWorld) => {
          await suspendInOps({ w, userId: SAM });
          await liftInOps({ w, userId: SAM, stalls: true });
        },
        since: async () => undefined,
      },
      {
        change: "suspended anew after a passkey signed over none",
        signedOver: async () => undefined,
        since: (w: StaffAccessWorld) => suspendInOps({ w, userId: SAM }),
      },
    ])(
      "refuses the run when Sam's suspension was $change, and ends the session",
      async ({ signedOver, since }) => {
        const w = world();
        await signedOver(w);
        const { requestId, session } = await liveSuspend({ w, agent: await w.enrol() });
        await since(w);
        const before = await w.suspensions();

        await expect(
          codeOf(w.app.suspendAccount({ session, body: { userIds: [SAM] } })),
        ).resolves.toBe("account_suspension_decision_changed");

        await expect(w.suspensions()).resolves.toEqual(before);
        const [row] = await w.repositories.requests.findById({ id: requestId });
        expect(row?.revokedAt).not.toBeNull();
        const trail = await w.repositories.events.findByRequest({ requestId });
        expect(trail.map((event) => [event.status, event.errorCode])).toEqual([
          [409, "account_suspension_decision_changed"],
        ]);
      },
    );

    /** @scenario "An approval never runs after a signed person's suspension changed" */
    it("refuses the whole batch when one signed person's suspension changed", async () => {
      const w = world();
      await suspendInOps({ w, userId: TOM });
      const { session } = await liveSuspend({ w, agent: await w.enrol(), subjects: [SAM, TOM] });
      await liftInOps({ w, userId: TOM });
      const before = await w.suspensions();

      await expect(
        codeOf(w.app.suspendAccount({ session, body: { userIds: [SAM, TOM] } })),
      ).resolves.toBe("account_suspension_decision_changed");
      await expect(w.suspensions()).resolves.toEqual(before);
    });

    /** @scenario "An unchanged approval runs over the bases it signed" */
    it("reruns Sam's open suspension and writes Tom's first, as the passkey signed them", async () => {
      const w = world();
      await suspendInOps({ w, userId: SAM });
      const [open] = await w.suspensions();
      const { session } = await liveSuspend({ w, agent: await w.enrol(), subjects: [SAM, TOM] });

      const result = await w.app.suspendAccount({ session, body: { userIds: [TOM, SAM] } });

      expect(result.outcomes).toMatchObject([
        { userId: SAM, outcome: "suspended", result: { suspension: { id: open?.id } } },
        { userId: TOM, outcome: "suspended" },
      ]);
      const suspended = await w.suspensions();
      expect(Object.fromEntries(suspended.map(({ userId, status }) => [userId, status]))).toEqual({
        [SAM]: "active",
        [TOM]: "active",
      });
    });

    /** @scenario "An unchanged approval runs over the bases it signed" */
    it("refuses Sam when he is suspended anew between the check and the write", async () => {
      const w = world();
      const { session } = await liveSuspend({ w, agent: await w.enrol() });
      w.state.suspension.beforeOperatorCheck = () => suspendInOps({ w, userId: SAM });

      const result = await w.app.suspendAccount({ session, body: { userIds: [SAM] } });

      expect(result.outcomes).toMatchObject([
        { userId: SAM, outcome: "refused", code: "account_suspension_decision_changed" },
      ]);
      const suspended = await w.suspensions();
      expect(suspended.map(({ actor }) => actor.kind)).toEqual(["operator"]);
    });

    /** @scenario "An approved agent suspends every person the passkey signed in one call" */
    it("suspends Sam and Tom on one call, one outcome each, then ends the session", async () => {
      const w = world();
      const agent = await w.enrol();
      const { requestId, session } = await liveSuspend({ w, agent, subjects: [SAM, TOM] });

      const result = await w.app.suspendAccount({ session, body: { userIds: [TOM, SAM] } });

      expect(result.outcomes.map((outcome) => [outcome.userId, outcome.outcome])).toEqual([
        [SAM, "suspended"],
        [TOM, "suspended"],
      ]);
      const suspended = await w.suspensions();
      expect(suspended.map((suspension) => suspension.actor)).toEqual([
        expect.objectContaining({ kind: "agent", operatorUserId: OLIVIA, requestId }),
        expect.objectContaining({ kind: "agent", operatorUserId: OLIVIA, requestId }),
      ]);
      const [row] = await w.repositories.requests.findById({ id: requestId });
      expect(row?.revokedAt).not.toBeNull();
    });

    /** @scenario "An approval runs exactly the signed list" */
    it("refuses a subset or a superset of the signed people and suspends nobody", async () => {
      const w = world();
      const { session } = await liveSuspend({ w, agent: await w.enrol(), subjects: [SAM, TOM] });

      for (const userIds of [[SAM], [SAM, TOM, "user_ravi"]]) {
        await expect(codeOf(w.app.suspendAccount({ session, body: { userIds } }))).resolves.toBe(
          "staff_suspend_subject_mismatch",
        );
      }
      await expect(w.suspensions()).resolves.toEqual([]);
    });

    /** @scenario "One refused person does not stop the rest of an approved batch" */
    it("suspends Sam and answers Priya refused as an operator", async () => {
      const w = world();
      w.state.operators.push("user_priya");
      const { session } = await liveSuspend({
        w,
        agent: await w.enrol(),
        subjects: [SAM, "user_priya"],
      });

      const result = await w.app.suspendAccount({
        session,
        body: { userIds: [SAM, "user_priya"] },
      });

      expect(
        result.outcomes.map((outcome) => [
          outcome.userId,
          outcome.outcome === "refused" ? outcome.code : outcome.outcome,
        ]),
      ).toEqual([
        [SAM, "suspended"],
        ["user_priya", "account_suspension_operator_refused"],
      ]);
    });

    /** @scenario "An approval is used once" */
    it("refuses the same ops token after the suspension ran", async () => {
      const w = world();
      const { answer, session } = await liveSuspend({ w, agent: await w.enrol() });
      await w.app.suspendAccount({ session, body: { userIds: [SAM] } });

      await expect(codeOf(doorSession({ w, answer }))).resolves.toBe("staff_access_revoked");
      await expect(
        codeOf(w.app.suspendAccount({ session, body: { userIds: [SAM] } })),
      ).resolves.toBe("staff_access_revoked");
      await expect(w.suspensions()).resolves.toHaveLength(1);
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
      await expect(w.suspensions()).resolves.toEqual([]);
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
      await expect(w.suspensions()).resolves.toEqual([]);
    });

    /** @scenario "The agents page lists the requests waiting for your approval" */
    it("lists Olivia's own pending request as waiting for her and nobody else's", async () => {
      const w = world();
      const created = await pendingSuspend({ w, agent: await w.enrol() });

      const mine = await w.app.overview(w.operator(OLIVIA));
      const theirs = await w.app.overview(w.operator(PEDRO));
      const idsOf = (views: { requestId: string }[]) => views.map((view) => view.requestId);

      expect(mine.awaitingYou.find((view) => view.requestId === created.requestId)).toMatchObject({
        subjects: [{ userId: SAM, email: SAM_EMAIL }],
      });
      expect(mine.awaitingYou.every((view) => view.ownerUserId === OLIVIA)).toBe(true);
      expect(idsOf(theirs.awaitingYou)).not.toContain(created.requestId);
      w.advance({ minutes: 3 * 60 });
      const later = await w.app.overview(w.operator(OLIVIA));
      expect(idsOf(later.awaitingYou)).not.toContain(created.requestId);
    });

    /** @scenario "A request waiting for you stays listed however many sessions came after it" */
    it("still lists Olivia's pending request after more than a page of newer requests", async () => {
      const w = world();
      const created = await pendingSuspend({ w, agent: await w.enrol() });
      const [row] = await w.repositories.requests.findById({ id: created.requestId });
      if (!row) throw new Error("the request was not written");
      w.advance({ minutes: 1 });
      for (let index = 0; index < 101; index += 1) {
        await w.repositories.requests.create({
          ...row,
          id: `request_newer_${index}`,
          ownerUserId: PEDRO,
          createdAt: w.state.at,
        });
      }

      const mine = await w.app.overview(w.operator(OLIVIA));

      expect(mine.sessions.map((view) => view.requestId)).not.toContain(created.requestId);
      expect(mine.awaitingYou.map((view) => view.requestId)).toContain(created.requestId);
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
