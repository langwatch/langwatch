/**
 * The write ops function `project.temporary_api_key` end to end through the module: an
 * `org:support` request naming it, passkey approval, redeem, call. The api-key module is a fixture.
 * @see modules/staff-access/specs/staff-access-functions-project-key.feature
 */
import { STAFF_PROJECT_KEY_PERMISSIONS } from "@langwatch/authz-contract";
import { describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import {
  ACME,
  codeOf,
  GLOBEX,
  OLIVIA,
  PEDRO,
  redeemedSession,
  requestBody,
  staffAccessWorld,
} from "./support/staff-access-world.ts";

type World = ReturnType<typeof staffAccessWorld>;

const ACME_PROJECT = `${ACME.id}_project`;
const NAME = "project.temporary_api_key";

function world(): World {
  return staffAccessWorld({ repositories: MemoryStaffAccessRepositories.create() });
}

async function supportCaller({
  w,
  spendApproved,
  scopes = ["org:support", "org:content"],
}: {
  w: World;
  spendApproved: boolean;
  scopes?: Parameters<typeof redeemedSession>[0]["scopes"];
}) {
  const session = await redeemedSession({
    world: w,
    scopes,
    functions: [NAME],
    typedOrganizationName: ACME.name,
    spendApproved,
  });
  return {
    requestId: session.requestId,
    call: (input: unknown) => w.app.callFunction({ session, name: NAME, input }),
  };
}

const writesOf = (w: World) =>
  w.state.audit.filter(
    (row) => row.action === "staffAccess.write" && row.organizationId === ACME.id,
  );

describe("the project.temporary_api_key write function", () => {
  describe("given a redeemed org:support session on ACME approved to spend", () => {
    /** @scenario "project.temporary_api_key mints a key for one project that expires with the session" */
    it("mints a project key expiring with the session, after the audit row", async () => {
      const w = world();
      const { requestId, call } = await supportCaller({ w, spendApproved: true });
      const [row] = await w.repositories.requests.findById({ id: requestId });

      const answered = await call({ projectId: ACME_PROJECT });

      expect(w.state.projectKeys).toHaveLength(1);
      const [minted] = w.state.projectKeys;
      expect(minted).toMatchObject({ organizationId: ACME.id, projectId: ACME_PROJECT });
      const [called] = (await w.repositories.events.findByRequest({ requestId })).filter(
        (event) => event.functionName === NAME,
      );
      expect(minted?.staffCallId).toBe(`${requestId}/${called?.id}`);
      expect(minted?.expiresAt.getTime()).toBe(row?.accessExpiresAt?.epochMilliseconds);
      expect(answered.output).toEqual({
        token: expect.stringMatching(/^sk-lw-project-/),
        apiKeyId: minted?.apiKeyId,
        projectId: ACME_PROJECT,
        expiresAt: expect.any(String),
        permissions: [...STAFF_PROJECT_KEY_PERMISSIONS],
      });
      expect(Date.parse((answered.output as { expiresAt: string }).expiresAt)).toBe(
        minted?.expiresAt.getTime(),
      );
      expect(writesOf(w)).toHaveLength(1);
      expect(writesOf(w)[0]).toMatchObject({ userId: OLIVIA, metadata: { functionName: NAME } });
      expect(w.state.audit.indexOf(writesOf(w)[0]!)).toBeLessThan(minted?.auditRowsBefore ?? 0);
      const trail = await w.repositories.events.findByRequest({ requestId });
      const own = trail.filter((event) => event.functionName === NAME);
      expect(own.map((event) => [event.status, event.functionInput])).toEqual([
        [200, JSON.stringify({ projectId: ACME_PROJECT })],
      ]);
      expect(JSON.stringify(trail)).not.toContain("sk-lw-project-");
    });

    /** @scenario "project.temporary_api_key refuses a member's personal workspace" */
    it("refuses a personal workspace of the organization and mints nothing", async () => {
      const w = world();
      const { call } = await supportCaller({ w, spendApproved: true });

      await expect(codeOf(call({ projectId: `${ACME.id}_personal` }))).resolves.toBe(
        "staff_function_not_found",
      );
      expect(w.state.projectKeys).toEqual([]);
    });

    /** @scenario "project.temporary_api_key refuses a project of another organization" */
    it("refuses another organization's project and mints nothing", async () => {
      const w = world();
      const { call } = await supportCaller({ w, spendApproved: true });

      await expect(codeOf(call({ projectId: `${GLOBEX.id}_project` }))).resolves.toBe(
        "staff_function_not_found",
      );
      expect(w.state.projectKeys).toEqual([]);
    });
  });

  describe("given a redeemed org:support session on ACME approved without org:content", () => {
    /** @scenario "project.temporary_api_key needs org:content as well as org:support" */
    it("refuses with staff_content_not_approved and mints nothing", async () => {
      const w = world();
      const { call } = await supportCaller({ w, spendApproved: true, scopes: ["org:support"] });

      await expect(codeOf(call({ projectId: ACME_PROJECT }))).resolves.toBe(
        "staff_content_not_approved",
      );
      expect(w.state.projectKeys).toEqual([]);
    });
  });

  describe("when the operator revokes the session", () => {
    /** @scenario "Revoking the session revokes every project key it minted" */
    it("revokes every project key the session minted", async () => {
      const w = world();
      const { requestId, call } = await supportCaller({ w, spendApproved: true });
      await call({ projectId: ACME_PROJECT });
      await call({ projectId: ACME_PROJECT });
      const [row] = await w.repositories.requests.findById({ id: requestId });
      expect(row?.projectApiKeyIds).toEqual(w.state.projectKeys.map((key) => key.apiKeyId));

      await w.app.revokeSession({ ...w.operator(PEDRO), requestId });

      for (const key of w.state.projectKeys) expect(w.state.revokedKeys).toContain(key.apiKeyId);
    });
  });

  describe("given a redeemed org:support session on ACME approved without the spend tick", () => {
    /** @scenario "project.temporary_api_key refuses a session not approved to spend" */
    it("refuses with staff_spend_not_approved and mints nothing", async () => {
      const w = world();
      const { call } = await supportCaller({ w, spendApproved: false });

      await expect(codeOf(call({ projectId: ACME_PROJECT }))).resolves.toBe(
        "staff_spend_not_approved",
      );
      expect(w.state.projectKeys).toEqual([]);
    });
  });

  describe("given a request that does not hold org:support", () => {
    /** @scenario "project.temporary_api_key is reached only by an org:support approval" */
    it("refuses an org:metadata or org:content request naming it", async () => {
      const w = world();
      const agent = await w.enrol();

      for (const scopes of [["org:metadata"], ["org:content"]] as const) {
        await expect(
          codeOf(
            w.app.createRequest({
              session: agent.session,
              body: requestBody({ scopes: [...scopes], functions: [NAME] }),
            }),
          ),
        ).resolves.toBe("staff_function_scope_mismatch");
      }
    });
  });
});
