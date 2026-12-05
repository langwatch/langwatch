/**
 * An agent sets one feature flag rule after its operator approved it with a passkey (ADR-222),
 * on Postgres when `LANGWATCH_TEST_DATABASE_URL` names one and on the memory twins always.
 * @see modules/staff-access/specs/staff-access-feature-flag-rule.feature
 */
import { ClientAddress } from "@langwatch/api/policy";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { StaffAccessDoorSession } from "@langwatch/staff-access-contract";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import { PostgresStaffAccessRepositories } from "../../repositories/prisma/prisma.staff-access.repositories.ts";
import type { StaffAccessRepositories } from "../../repositories/staff-access.repositories.ts";
import {
  ACME,
  AGENT_IP,
  codeOf,
  GLOBEX,
  INITECH,
  OLIVIA,
  PEDRO,
  requestBody,
  staffAccessWorld,
  VERIFIER,
  type StaffAccessWorld,
} from "./support/staff-access-world.ts";

type Agent = Awaited<ReturnType<StaffAccessWorld["enrol"]>>;
type Backend = Readonly<{ name: string; repositories: () => StaffAccessRepositories }>;

const FLAG = "release_pii_redaction_model_free";
const ON_FOR_ACME_AND_GLOBEX = {
  flagKey: FLAG,
  enabled: true,
  organizationIds: [GLOBEX.id, ACME.id],
};

async function doorSession({
  w,
  opsToken,
}: {
  w: StaffAccessWorld;
  opsToken: string | undefined;
}): Promise<StaffAccessDoorSession> {
  const request = new Request(
    "https://app.langwatch.test/api/staff-access/ops/feature-flag-rules",
    {
      headers: { authorization: `Bearer ${opsToken ?? ""}`, "user-agent": "langwatch-cli" },
    },
  );
  ClientAddress.fromTrustedProxies({}).handle({ request, socketAddress: AGENT_IP });
  const caller = await w.app.staffAccessDoor.identify?.({ request });
  return caller?.session as StaffAccessDoorSession;
}

function pendingRule({
  w,
  agent,
  rule = ON_FOR_ACME_AND_GLOBEX,
}: {
  w: StaffAccessWorld;
  agent: Agent;
  rule?: { flagKey: string; enabled: boolean; organizationIds: string[] };
}) {
  return w.app.createRequest({
    session: agent.session,
    body: requestBody({
      scopes: ["platform:feature-flag-rule"],
      featureFlagRule: rule,
      reason: "Free PII model",
    }),
  });
}

/** Approved by Olivia with her passkey, redeemed, and read back through the door. */
async function liveRule({
  w,
  agent,
  rule = ON_FOR_ACME_AND_GLOBEX,
}: {
  w: StaffAccessWorld;
  agent: Agent;
  rule?: { flagKey: string; enabled: boolean; organizationIds: string[] };
}) {
  const created = await pendingRule({ w, agent, rule });
  await w.approve({ choice: { requestId: created.requestId, spendApproved: false } });
  const answer = await w.app.redeem({
    session: agent.session,
    requestId: created.requestId,
    codeVerifier: VERIFIER,
  });
  return {
    requestId: created.requestId,
    session: await doorSession({ w, opsToken: answer.opsToken }),
  };
}

function scenarios(backend: Backend): void {
  const world = () => staffAccessWorld({ repositories: backend.repositories() });

  describe(`on ${backend.name}`, () => {
    /** @scenario "The approval page shows the flag, the value and every organization by name" */
    it("shows the flag, on, and each organization with its name", async () => {
      const w = world();
      const created = await pendingRule({ w, agent: await w.enrol() });

      const page = await w.app.getApprovalRequest({
        ...w.operator(OLIVIA),
        requestId: created.requestId,
      });

      expect(page).toMatchObject({
        scopes: ["platform:feature-flag-rule"],
        reason: "Free PII model",
        featureFlagRule: {
          flagKey: FLAG,
          enabled: true,
          organizations: [
            { id: ACME.id, name: ACME.name },
            { id: GLOBEX.id, name: GLOBEX.name },
          ],
        },
      });
    });

    /** @scenario "The approved session writes the rule, keeps the other rules and ends" */
    it("writes one rule per organization first, keeps the Initech rule and ends the session", async () => {
      const w = world();
      const initech = { match: { organizationId: INITECH.id }, enabled: true };
      w.state.flagRules.set(FLAG, [initech]);
      const { requestId, session } = await liveRule({ w, agent: await w.enrol() });

      const answer = await w.app.setFeatureFlagRule({ session, body: ON_FOR_ACME_AND_GLOBEX });

      expect(answer).toEqual({
        flagKey: FLAG,
        enabled: true,
        organizationIds: [ACME.id, GLOBEX.id],
        rulesBefore: 1,
        rulesAfter: 3,
      });
      expect(w.state.flagRules.get(FLAG)).toEqual([
        { match: { organizationId: ACME.id }, enabled: true },
        { match: { organizationId: GLOBEX.id }, enabled: true },
        initech,
      ]);
      expect(w.state.flagWrites.map((write) => write.lastEditedBy)).toEqual([OLIVIA]);
      const [row] = await w.repositories.requests.findById({ id: requestId });
      expect(row?.revokedAt).not.toBeNull();
      const trail = await w.repositories.events.findByRequest({ requestId });
      expect(trail.map((event) => [event.permissions, event.status, event.errorCode])).toEqual([
        [["opsFeatureFlag:update"], 200, null],
      ]);
      expect(JSON.parse(trail[0]?.functionInput ?? "{}")).toEqual({
        flagKey: FLAG,
        enabled: true,
        organizationIds: [ACME.id, GLOBEX.id],
      });
    });

    /** @scenario "A request naming an unknown flag is refused before approval" */
    it("refuses an unknown flag and asks nobody", async () => {
      const w = world();
      const agent = await w.enrol();

      await expect(
        codeOf(
          pendingRule({
            w,
            agent,
            rule: { flagKey: "release_no_such_flag", enabled: true, organizationIds: [ACME.id] },
          }),
        ),
      ).resolves.toBe("staff_feature_flag_unknown");
      await expect(
        w.repositories.requests.countSince({ requesterId: agent.requester.id, since: w.state.at }),
      ).resolves.toBe(0);
    });

    /** @scenario "A request naming a system flag is refused before approval" */
    it("refuses a system flag", async () => {
      const w = world();
      await expect(
        codeOf(
          pendingRule({
            w,
            agent: await w.enrol(),
            rule: {
              flagKey: "ops_agent_access_enabled",
              enabled: true,
              organizationIds: [ACME.id],
            },
          }),
        ),
      ).resolves.toBe("staff_feature_flag_unknown");
    });

    /** @scenario "A request naming an unknown organization is refused before approval" */
    it("refuses an unknown organization by id and asks nobody", async () => {
      const w = world();
      const agent = await w.enrol();

      const refused = await pendingRule({
        w,
        agent,
        rule: { flagKey: FLAG, enabled: true, organizationIds: [ACME.id, "org_missing"] },
      }).catch((error: unknown) => error as { code?: string; meta?: unknown });

      expect(refused).toMatchObject({
        code: "staff_feature_flag_organization_unknown",
        meta: { organizationIds: ["org_missing"] },
      });
      await expect(
        w.repositories.requests.countSince({ requesterId: agent.requester.id, since: w.state.at }),
      ).resolves.toBe(0);
    });

    /** @scenario "A rule that would take the flag past its rule cap is refused" */
    it("refuses a rule that would make 51 rules", async () => {
      const w = world();
      w.state.flagRules.set(
        FLAG,
        Array.from({ length: 50 }, (_, index) => ({
          match: { projectId: `project_${index}` },
          enabled: true,
        })),
      );

      await expect(
        codeOf(
          pendingRule({
            w,
            agent: await w.enrol(),
            rule: { flagKey: FLAG, enabled: true, organizationIds: [ACME.id] },
          }),
        ),
      ).resolves.toBe("staff_feature_flag_rules_full");
    });

    /** @scenario "A body naming another rule than the passkey signed is refused" */
    it("refuses another value or another organization and keeps the session", async () => {
      const w = world();
      const signed = { flagKey: FLAG, enabled: true, organizationIds: [ACME.id] };
      const { requestId, session } = await liveRule({ w, agent: await w.enrol(), rule: signed });

      for (const body of [
        { ...signed, enabled: false },
        { ...signed, organizationIds: [GLOBEX.id] },
        { ...signed, organizationIds: [ACME.id, GLOBEX.id] },
      ]) {
        await expect(codeOf(w.app.setFeatureFlagRule({ session, body }))).resolves.toBe(
          "staff_feature_flag_mismatch",
        );
      }
      expect(w.state.flagWrites).toEqual([]);
      const [row] = await w.repositories.requests.findById({ id: requestId });
      expect(row?.revokedAt).toBeNull();
    });

    /** @scenario "An organization gone since approval is refused at write and the approval stays usable" */
    it("refuses an organization deleted after approval before the session ends", async () => {
      const w = world();
      const { requestId, session } = await liveRule({ w, agent: await w.enrol() });
      w.state.organizationsGone.add(GLOBEX.id);

      const refused = w.app.setFeatureFlagRule({ session, body: ON_FOR_ACME_AND_GLOBEX });

      await expect(refused).rejects.toMatchObject({
        code: "staff_feature_flag_organization_unknown",
        meta: { organizationIds: [GLOBEX.id] },
      });
      expect(w.state.flagWrites).toEqual([]);
      const [row] = await w.repositories.requests.findById({ id: requestId });
      expect(row?.revokedAt).toBeNull();
    });

    /** @scenario "A second write on the same session is refused as ended" */
    it("writes once and refuses the second post as revoked", async () => {
      const w = world();
      const { session } = await liveRule({ w, agent: await w.enrol() });
      await w.app.setFeatureFlagRule({ session, body: ON_FOR_ACME_AND_GLOBEX });

      await expect(
        codeOf(w.app.setFeatureFlagRule({ session, body: ON_FOR_ACME_AND_GLOBEX })),
      ).resolves.toBe("staff_access_revoked");
      expect(w.state.flagWrites).toHaveLength(1);
    });

    /** @scenario "A request nobody approved cannot be redeemed to write" */
    it("refuses to redeem a request Olivia has not approved", async () => {
      const w = world();
      const agent = await w.enrol();
      const created = await pendingRule({ w, agent });

      await expect(
        codeOf(
          w.app.redeem({
            session: agent.session,
            requestId: created.requestId,
            codeVerifier: VERIFIER,
          }),
        ),
      ).resolves.toBe("request_not_approved");
      expect(w.state.flagWrites).toEqual([]);
    });

    /** @scenario "Only a feature flag session reaches the feature flag route" */
    it("answers opsFeatureFlag:update only to a feature flag session", async () => {
      const w = world();
      const agent = await w.enrol();
      const rule = await liveRule({ w, agent });
      const readRequest = await w.app.createRequest({
        session: agent.session,
        body: requestBody({ scopes: ["ops:read"] }),
      });
      await w.approve({ choice: { requestId: readRequest.requestId, spendApproved: false } });
      const readAnswer = await w.app.redeem({
        session: agent.session,
        requestId: readRequest.requestId,
        codeVerifier: VERIFIER,
      });
      const read = await doorSession({ w, opsToken: readAnswer.opsToken });
      const ask = (
        session: StaffAccessDoorSession,
        permission: "opsFeatureFlag:update" | "opsRead:view",
      ) =>
        w.app.staffAccessDoor.authorizePlatform?.({
          caller: { actor: null, scope: null, session } as never,
          permission,
        });

      expect(ask(rule.session, "opsFeatureFlag:update")).toEqual({ permitted: true });
      expect(ask(rule.session, "opsRead:view")).toEqual({ permitted: false });
      expect(ask(read, "opsFeatureFlag:update")).toEqual({ permitted: false });
      await expect(
        codeOf(w.app.setFeatureFlagRule({ session: read, body: ON_FOR_ACME_AND_GLOBEX })),
      ).resolves.toBe("not_found");
      expect(w.state.flagWrites).toEqual([]);
    });
  });
}

scenarios({ name: "memory", repositories: () => MemoryStaffAccessRepositories.create() });

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const connection = DB_URL
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:staff-access:test:feature-flag-rule"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL, log: ["error"] }))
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

describe.skipIf(!connection)("StaffAccessModule feature flag rules on Postgres", () => {
  beforeEach(removeTestRows);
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
