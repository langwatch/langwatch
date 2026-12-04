/**
 * Single-use approval ceremonies, the marked approval passkey and a redeem a revoke cannot outrun,
 * against Postgres when `LANGWATCH_TEST_DATABASE_URL` names one and the memory twins always.
 * @see modules/staff-access/specs/staff-access-approval.feature
 */
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import { PostgresStaffAccessRepositories } from "../../repositories/prisma/prisma.staff-access.repositories.ts";
import type { StaffAccessRepositories } from "../../repositories/staff-access.repositories.ts";
import {
  approvalChallengeOf,
  approvalFieldsOf,
  approvalPurposeOf,
} from "../../rules/staff-access.rules.ts";
import {
  ACME,
  assertionOver,
  codeOf,
  OLIVIA,
  PASSKEY,
  PEDRO,
  requestBody,
  staffAccessWorld,
  VERIFIER,
} from "./support/staff-access-world.ts";

type Backend = Readonly<{ name: string; repositories: () => StaffAccessRepositories }>;

function scenarios(backend: Backend): void {
  const world = () => staffAccessWorld({ repositories: backend.repositories() });

  async function pending(w: ReturnType<typeof world>, { userId = OLIVIA } = {}) {
    const agent = await w.enrol({ userId });
    const { requestId } = await w.app.createRequest({
      session: agent.session,
      body: requestBody({ scopes: ["org:metadata"] }),
    });
    return { agent, requestId };
  }

  const choiceOf = (requestId: string) => ({ requestId, spendApproved: false });

  describe(`on ${backend.name}`, () => {
    describe("when Olivia asks for the approval ceremony", () => {
      let w: ReturnType<typeof world>;
      let requestId: string;

      beforeEach(async () => {
        w = world();
        await w.ensureMarked(OLIVIA);
        ({ requestId } = await pending(w));
      });

      /** @scenario "Each approval ceremony signs a fresh single-use nonce" */
      it("hashes the shown fields with a new stored nonce each time", async () => {
        const first = await w.app.approvalOptions({
          ...w.operator(OLIVIA),
          ...choiceOf(requestId),
        });
        const second = await w.app.approvalOptions({
          ...w.operator(OLIVIA),
          ...choiceOf(requestId),
        });

        expect(first.challenge).not.toBe(second.challenge);
        expect(first.allowCredentials.map((credential) => credential.id)).toEqual([PASSKEY]);
        const [row] = await w.repositories.requests.findById({ id: requestId });
        const open = await w.repositories.challenges.findOpen({
          userId: OLIVIA,
          purpose: approvalPurposeOf(requestId),
          at: w.state.at,
        });
        const signed = open.map(({ challenge: nonce }) =>
          approvalChallengeOf(
            approvalFieldsOf({ row: row!, spendApproved: false, subjectBases: [], nonce }),
          ),
        );
        expect(signed.toSorted()).toEqual([first.challenge, second.challenge].toSorted());
      });

      /** @scenario "A captured approval signature is spent once and lapses with its ceremony" */
      it("refuses a signature after its ceremony lapsed and spends the one that approved", async () => {
        const stale = await w.app.approvalOptions({
          ...w.operator(OLIVIA),
          ...choiceOf(requestId),
        });
        w.advance({ minutes: 6 });

        await expect(
          codeOf(
            w.app.approve({
              ...w.operator(OLIVIA),
              ...choiceOf(requestId),
              assertion: assertionOver({ challenge: stale.challenge }),
            }),
          ),
        ).resolves.toBe("passkey_assertion_refused");
        await expect(
          w.app.getApprovalRequest({ ...w.operator(OLIVIA), requestId }),
        ).resolves.toMatchObject({ status: "pending" });

        const fresh = await w.app.approvalOptions({
          ...w.operator(OLIVIA),
          ...choiceOf(requestId),
        });
        await w.app.approve({
          ...w.operator(OLIVIA),
          ...choiceOf(requestId),
          assertion: assertionOver({ challenge: fresh.challenge }),
        });

        const open = await w.repositories.challenges.findOpen({
          userId: OLIVIA,
          purpose: approvalPurposeOf(requestId),
          at: w.state.at,
        });
        expect(open).toEqual([]);
        const [row] = await w.repositories.requests.findById({ id: requestId });
        expect(row?.status).toBe("approved");
        expect(row?.approvalNonce).toEqual(expect.any(String));
        expect(row?.signedHash).toBe(fresh.challenge);
      });

      /** @scenario "A signature over a ceremony the server never issued is refused" */
      it("refuses a signature over the shown fields without a nonce", async () => {
        await w.app.approvalOptions({ ...w.operator(OLIVIA), ...choiceOf(requestId) });
        const [row] = await w.repositories.requests.findById({ id: requestId });
        const withoutNonce = approvalChallengeOf(
          approvalFieldsOf({ row: row!, spendApproved: false, subjectBases: [], nonce: null }),
        );

        await expect(
          codeOf(
            w.app.approve({
              ...w.operator(OLIVIA),
              ...choiceOf(requestId),
              assertion: assertionOver({ challenge: withoutNonce }),
            }),
          ),
        ).resolves.toBe("passkey_assertion_refused");
        await expect(
          w.app.getApprovalRequest({ ...w.operator(OLIVIA), requestId }),
        ).resolves.toMatchObject({ status: "pending" });
      });
    });

    describe("when an operator marks a passkey for approvals", () => {
      /** @scenario "An operator marks a passkey for approvals from a fresh sign-in" */
      it("shows the marked passkey on the agents page and emails the other operators", async () => {
        const w = world();
        w.state.mail.length = 0;

        const view = await w.markPasskey({ userId: OLIVIA });

        expect(view).toMatchObject({
          name: `${PASSKEY} name`,
          createdAt: "2026-10-01T00:00:00.000Z",
          usableFrom: "2026-10-02T00:00:00.000Z",
        });
        await expect(w.app.overview(w.operator(OLIVIA))).resolves.toMatchObject({
          approvalPasskey: view,
        });
        expect(w.state.mail.map((mail) => mail.to)).toEqual([`${PEDRO}@langwatch.test`]);
      });

      /** @scenario "Marking a passkey for approvals needs a fresh sign-in" */
      it("refuses a session that is not a fresh sign-in and marks nothing", async () => {
        const w = world();
        w.state.passkeys.add(PEDRO);
        w.state.freshSessions.delete(`session_${PEDRO}`);

        await expect(
          codeOf(
            w.app.markApprovalPasskeyOptions({
              ...w.operator(PEDRO),
              sessionId: `session_${PEDRO}`,
            }),
          ),
        ).resolves.toBe("identity_reauthentication_required");
        await expect(
          codeOf(
            w.app.markApprovalPasskey({
              ...w.operator(PEDRO),
              sessionId: null,
              assertion: assertionOver({ challenge: "x".repeat(43) }),
            }),
          ),
        ).resolves.toBe("identity_reauthentication_required");
        await expect(w.app.overview(w.operator(PEDRO))).resolves.toMatchObject({
          approvalPasskey: null,
        });
      });
    });

    describe("when the approving passkey is not the marked one", () => {
      /** @scenario "An approval without a marked passkey is refused" */
      it("refuses the ceremony to an operator who marked no passkey", async () => {
        const w = world();
        w.state.passkeys.add(PEDRO);
        const { requestId } = await pending(w, { userId: PEDRO });

        await expect(
          codeOf(w.app.approvalOptions({ ...w.operator(PEDRO), ...choiceOf(requestId) })),
        ).resolves.toBe("staff_approval_passkey_not_marked");
      });

      /** @scenario "A passkey that is not the marked one never approves" */
      it("refuses a signature by another of the operator's passkeys", async () => {
        const w = world();
        await w.ensureMarked(OLIVIA);
        const { requestId } = await pending(w);
        const options = await w.app.approvalOptions({
          ...w.operator(OLIVIA),
          ...choiceOf(requestId),
        });

        await expect(
          codeOf(
            w.app.approve({
              ...w.operator(OLIVIA),
              ...choiceOf(requestId),
              assertion: assertionOver({
                challenge: options.challenge,
                credentialId: "credential2",
              }),
            }),
          ),
        ).resolves.toBe("staff_approval_passkey_not_marked");
        await expect(
          w.app.getApprovalRequest({ ...w.operator(OLIVIA), requestId }),
        ).resolves.toMatchObject({ status: "pending" });
      });

      /** @scenario "A passkey replaced during the ceremony no longer approves" */
      it("refuses the claim when another passkey was marked while the signature was checked", async () => {
        const w = world();
        await w.ensureMarked(OLIVIA);
        const { requestId } = await pending(w);
        const options = await w.app.approvalOptions({
          ...w.operator(OLIVIA),
          ...choiceOf(requestId),
        });
        w.state.whileVerifying = async () => {
          w.state.whileVerifying = null;
          await w.markPasskey({ userId: OLIVIA, credentialId: "credential2" });
        };

        await expect(
          codeOf(
            w.app.approve({
              ...w.operator(OLIVIA),
              ...choiceOf(requestId),
              assertion: assertionOver({ challenge: options.challenge }),
            }),
          ),
        ).resolves.toBe("staff_approval_passkey_not_marked");
        await expect(
          w.app.getApprovalRequest({ ...w.operator(OLIVIA), requestId }),
        ).resolves.toMatchObject({ status: "pending" });
      });
    });

    describe("when the marked passkey is new", () => {
      /** @scenario "A marked passkey under a day old cannot approve and says when it can" */
      it("refuses with the time 24 hours after the passkey was added", async () => {
        const w = world();
        w.state.passkeyCreatedAt.set(
          "credential_new",
          w.state.at.subtract({ hours: 2 }).toString(),
        );
        w.advance({ minutes: 1 });
        const { requestId } = await pending(w);
        await w.markPasskey({ userId: OLIVIA, credentialId: "credential_new" });

        const refused = await w.app
          .approvalOptions({ ...w.operator(OLIVIA), ...choiceOf(requestId) })
          .catch((error: { code: string; meta: unknown }) => error);

        expect(refused).toMatchObject({
          code: "staff_passkey_too_new",
          meta: { reason: "too_new", usableFrom: "2026-11-03T08:00:00.000Z" },
        });
      });

      /** @scenario "A marked passkey newer than the request cannot approve it" */
      it("refuses a passkey registered after the request was made", async () => {
        const w = world();
        const { requestId } = await pending(w);
        w.advance({ minutes: 5 });
        w.state.passkeyCreatedAt.set("credential_later", w.state.at.toString());
        await w.markPasskey({ userId: OLIVIA, credentialId: "credential_later" });

        const refused = await w.app
          .approvalOptions({ ...w.operator(OLIVIA), ...choiceOf(requestId) })
          .catch((error: { code: string; meta: unknown }) => error);

        expect(refused).toMatchObject({
          code: "staff_passkey_too_new",
          meta: { reason: "newer_than_request" },
        });
      });

      /** @scenario "A passkey held for days approves right after it is marked" */
      it("approves a minute after marking a passkey registered a week ago", async () => {
        const w = world();
        w.state.passkeyCreatedAt.set(
          "credential_old",
          w.state.at.subtract({ hours: 7 * 24 }).toString(),
        );
        const { requestId } = await pending(w);
        await w.markPasskey({ userId: OLIVIA, credentialId: "credential_old" });
        w.advance({ minutes: 1 });

        const options = await w.app.approvalOptions({
          ...w.operator(OLIVIA),
          ...choiceOf(requestId),
        });
        await expect(
          w.app.approve({
            ...w.operator(OLIVIA),
            ...choiceOf(requestId),
            assertion: assertionOver({
              challenge: options.challenge,
              credentialId: "credential_old",
            }),
          }),
        ).resolves.toMatchObject({ status: "approved" });
      });
    });

    describe("when a revoke lands while a redeem mints", () => {
      /** @scenario "A revoke that lands while a redeem mints leaves no live key" */
      it("refuses the redeem, revokes the minted key and stores no credentials", async () => {
        const w = world();
        const agent = await w.enrol();
        const { requestId } = await w.app.createRequest({
          session: agent.session,
          body: requestBody({ scopes: ["org:content"] }),
        });
        await w.approve({
          choice: { requestId, spendApproved: false, typedOrganizationName: ACME.name },
        });
        w.state.whileMinting = () => w.app.revokeSession({ ...w.operator(PEDRO), requestId });

        await expect(
          codeOf(w.app.redeem({ session: agent.session, requestId, codeVerifier: VERIFIER })),
        ).resolves.toBe("staff_access_revoked");

        const [minted] = w.state.minted;
        expect(minted).toBeDefined();
        expect(w.state.revokedKeys).toContain(minted?.apiKeyId);
        const [row] = await w.repositories.requests.findById({ id: requestId });
        expect(row).toMatchObject({
          status: "revoked",
          apiKeyId: null,
          hashedOpsToken: null,
          opsTokenLookupId: null,
        });
      });
    });
  });
}

scenarios({ name: "memory", repositories: () => MemoryStaffAccessRepositories.create() });

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("staff-access-hardening-test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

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
  await prisma.staffAccessApprovalPasskey.deleteMany({ where: { userId: owners } });
}

describe.skipIf(!connection)("on Postgres", () => {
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

  describe("when a re-mark is being written while the approval claim runs", () => {
    /** @scenario "An approval claim waits for a passkey re-mark that is being written" */
    it("waits for the re-mark to commit and refuses the claim", async () => {
      const prisma = connection!.client;
      const w = staffAccessWorld({
        repositories: PostgresStaffAccessRepositories.create({ prisma }),
      });
      await w.ensureMarked(OLIVIA);
      const agent = await w.enrol({ userId: OLIVIA });
      const { requestId } = await w.app.createRequest({
        session: agent.session,
        body: requestBody({ scopes: ["org:metadata"] }),
      });
      let commitRemark = () => {};
      const committing = new Promise<void>((resolve) => (commitRemark = resolve));
      let remarkWritten = () => {};
      const written = new Promise<void>((resolve) => (remarkWritten = resolve));
      const remark = prisma.$transaction(
        async (tx) => {
          await tx.staffAccessApprovalPasskey.update({
            where: { userId: OLIVIA },
            data: { credentialId: "credential2" },
          });
          remarkWritten();
          await committing;
        },
        { timeout: 10_000 },
      );
      await written;

      const claim = w.repositories.requests.claimApproval({
        id: requestId,
        at: w.state.at,
        spendApproved: false,
        credentialId: PASSKEY,
        signature: "c2lnbmVk",
        signedHash: "hash",
        nonce: "nonce",
      });
      const settledEarly = await Promise.race([
        claim.then(() => true),
        new Promise<false>((resolve) => setTimeout(() => resolve(false), 300)),
      ]);
      commitRemark();
      await remark;

      expect(settledEarly).toBe(false);
      await expect(claim).resolves.toBe(false);
      await expect(
        w.app.getApprovalRequest({ ...w.operator(OLIVIA), requestId }),
      ).resolves.toMatchObject({ status: "pending" });
    });
  });
});
