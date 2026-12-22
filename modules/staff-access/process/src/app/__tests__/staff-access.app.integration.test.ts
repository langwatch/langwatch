/**
 * Staff access end to end through its module, against Postgres when `LANGWATCH_TEST_DATABASE_URL`
 * names one and against the memory twins always. Peers are stand-ins (see support/).
 * @see modules/staff-access/specs/staff-access-approval.feature
 * @see modules/staff-access/specs/staff-access-use.feature
 * @see modules/staff-access/specs/staff-access-pages.feature
 */
import { ClientAddress } from "@langwatch/api/policy";
import type { RestStaffAccessRequest } from "@langwatch/api/rest";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import {
  staffAccessRequestBodySchema,
  type StaffAccessDoorSession,
} from "@langwatch/staff-access-contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { MemoryStaffAccessEventRepository } from "../../repositories/memory/memory.staff-access-event.repository.ts";
import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import { PostgresStaffAccessRepositories } from "../../repositories/prisma/prisma.staff-access.repositories.ts";
import type { StaffAccessRepositories } from "../../repositories/staff-access.repositories.ts";
import {
  ACME,
  AGENT_IP,
  assertionOver,
  OLIVIA,
  PEDRO,
  GLOBEX,
  INITECH,
  requestBody,
  staffAccessWorld,
  VERIFIER,
  codeOf,
} from "./support/staff-access-world.ts";

type Backend = Readonly<{ name: string; repositories: () => StaffAccessRepositories }>;

function requestFrom({ bearer, ip = AGENT_IP }: { bearer: string; ip?: string }): Request {
  const request = new Request("https://app.langwatch.test/api/staff-access/requests", {
    headers: { authorization: `Bearer ${bearer}`, "user-agent": "langwatch-cli" },
  });
  ClientAddress.fromTrustedProxies({}).handle({ request, socketAddress: ip });
  return request;
}

function gateRequest(overrides: Partial<RestStaffAccessRequest> & { apiKeyId: string }) {
  return {
    method: "GET",
    path: "/api/traces/search",
    operation: "traces.search",
    permissions: ["traces:view"],
    scope: { tier: "project" as const, id: `${ACME.id}_project` },
    spends: false,
    writes: false,
    confirms: false,
    servesContent: false,
    sendsToUrl: false,
    ipAddress: AGENT_IP,
    userAgent: "langwatch-cli",
    ...overrides,
  } satisfies RestStaffAccessRequest;
}

function scenarios(backend: Backend): void {
  const world = () => staffAccessWorld({ repositories: backend.repositories() });

  /** A pending request from Olivia's agent. */
  async function pending(
    w: ReturnType<typeof world>,
    scopes: Parameters<typeof requestBody>[0]["scopes"],
    functions?: string[],
  ) {
    const agent = await w.enrol();
    const created = await w.app.createRequest({
      session: agent.session,
      body: requestBody({ scopes, ...(functions ? { functions } : {}) }),
    });
    return { agent, created, requestId: created.requestId };
  }

  /** An approved and redeemed session on ACME. */
  async function redeemed(
    w: ReturnType<typeof world>,
    {
      scopes,
      spendApproved = false,
      functions,
    }: {
      scopes: Parameters<typeof requestBody>[0]["scopes"];
      spendApproved?: boolean;
      functions?: string[];
    },
  ) {
    const { agent, requestId } = await pending(w, scopes, functions);
    const typed = scopes.includes("org:content") || scopes.includes("org:support");
    await w.approve({
      choice: {
        requestId,
        spendApproved,
        ...(typed ? { typedOrganizationName: ACME.name } : {}),
      },
    });
    const answer = await w.app.redeem({
      session: agent.session,
      requestId,
      codeVerifier: VERIFIER,
    });
    return { agent, requestId, answer };
  }

  describe(`given the ${backend.name} store`, () => {
    describe("when cloud ops or the flag is off", () => {
      /** @scenario "The surface is hidden unless cloud ops and the flag are both on" */
      it("answers not_found at the door and on every operator procedure", async () => {
        const w = world();
        const agent = await w.enrol();
        w.state.flag = false;

        await expect(
          codeOf(
            Promise.resolve(
              w.app.staffAccessDoor.identify?.({
                request: requestFrom({ bearer: agent.requesterKey }),
              }),
            ),
          ),
        ).resolves.toBe("not_found");
        await expect(codeOf(w.app.overview(w.operator(OLIVIA)))).resolves.toBe("not_found");
        await expect(codeOf(w.app.enrolOptions(w.operator(OLIVIA)))).resolves.toBe("not_found");

        w.state.flag = true;
        w.state.cloudOps = false;
        await expect(codeOf(w.app.overview(w.operator(OLIVIA)))).resolves.toBe("not_found");
      });
    });

    describe("when two operators read the overview", () => {
      /** @scenario "The server says which sessions are the reader's own" */
      it("marks only each reader's own agent's request as theirs", async () => {
        const w = world();
        w.state.passkeys.add(PEDRO);
        const { requestId } = await pending(w, ["org:metadata"]);
        const ownership = async (userId: string) =>
          (await w.app.overview(w.operator(userId))).sessions.find(
            (session) => session.requestId === requestId,
          )?.isOwnedByViewer;

        await expect(ownership(OLIVIA)).resolves.toBe(true);
        await expect(ownership(PEDRO)).resolves.toBe(false);
      });
    });

    describe("when an operator's agents were revoked", () => {
      /** @scenario "Agents revoked more than seven days ago leave the agents list" */
      it("lists an agent revoked up to seven days ago and drops one revoked earlier", async () => {
        const w = world();
        const run = Math.random().toString(36).slice(2, 8);
        const [oldName, recentName, liveName] = ["old", "recent", "live"].map(
          (label) => `${label} agent ${run}`,
        );
        const listedNames = async () =>
          (await w.app.overview(w.operator(OLIVIA))).requesters.map((requester) => requester.name);
        const old = await w.enrol({ name: oldName });
        await w.app.revokeRequester({ ...w.operator(OLIVIA), requesterId: old.requester.id });
        w.advance({ minutes: 7 * 24 * 60 });
        const recent = await w.enrol({ name: recentName });
        await w.app.revokeRequester({ ...w.operator(OLIVIA), requesterId: recent.requester.id });
        await w.enrol({ name: liveName });

        await expect(listedNames()).resolves.toEqual(
          expect.arrayContaining([oldName, recentName, liveName]),
        );

        w.advance({ minutes: 1 });
        const names = await listedNames();
        expect(names).toEqual(expect.arrayContaining([recentName, liveName]));
        expect(names).not.toContain(oldName);
        const overview = await w.app.overview(w.operator(OLIVIA));
        expect(
          overview.requesters.find((requester) => requester.name === recentName)?.revokedAt,
        ).not.toBeNull();

        w.advance({ minutes: 7 * 24 * 60 - 1 });
        await expect(listedNames()).resolves.toEqual(
          expect.arrayContaining([recentName, liveName]),
        );
        w.advance({ minutes: 1 });
        const afterTheWeek = await listedNames();
        expect(afterTheWeek).toContain(liveName);
        expect(afterTheWeek).not.toContain(recentName);
      }, 180_000);
    });

    describe("when an operator enrols an agent", () => {
      /** @scenario "An operator without a passkey cannot enrol an agent" */
      it("refuses an operator with no passkey and mints nothing", async () => {
        const w = world();

        await expect(codeOf(w.app.enrolOptions(w.operator(PEDRO)))).resolves.toBe(
          "passkey_required",
        );
        await expect(w.app.overview(w.operator(PEDRO))).resolves.toMatchObject({
          hasPasskey: false,
          requesters: [],
        });
      });

      /** @scenario "An operator enrols an agent with a passkey and gets a 90 day requester key" */
      it("shows an lwsr_ key once, valid 90 days, and emails the other operators", async () => {
        const w = world();
        const enrolled = await w.enrol();

        expect(enrolled.requesterKey).toMatch(/^lwsr_/);
        expect(Date.parse(enrolled.requester.expiresAt) - Date.parse("2026-11-02T10:00:00Z")).toBe(
          90 * 24 * 60 * 60 * 1000,
        );
        expect(w.state.mail.map((mail) => mail.to)).toEqual([`${PEDRO}@langwatch.test`]);
        expect(w.state.mail[0]?.subject).toBe("An operator enrolled an agent for staff access");
        expect(w.state.mail[0]?.html).toContain("laptop agent");
        const overview = await w.app.overview(w.operator(OLIVIA));
        expect(JSON.stringify(overview)).not.toContain(enrolled.requesterKey);
      });

      it("refuses an enrolment signed over a challenge it never offered", async () => {
        const w = world();
        await w.app.enrolOptions(w.operator(OLIVIA));

        await expect(
          codeOf(
            w.app.enrol({
              ...w.operator(OLIVIA),
              name: "agent",
              assertion: assertionOver({ challenge: "c".repeat(43) }),
            }),
          ),
        ).resolves.toBe("passkey_assertion_refused");
      });
    });

    describe("when an agent asks for access", () => {
      /** @scenario "A request needs a valid shape" */
      it("refuses a missing scope, an org scope without an organization and a long reason", () => {
        const valid = requestBody({ scopes: ["org:content"] });

        expect(staffAccessRequestBodySchema.validate(valid)).toBe(true);
        for (const body of [
          { ...valid, scopes: [] },
          { ...valid, organization: undefined },
          { ...valid, reason: "x".repeat(501) },
          { ...requestBody({ scopes: ["ops:read"] }), organization: "acme" },
        ]) {
          expect(staffAccessRequestBodySchema.validate(body)).toBe(false);
        }
      });

      /** @scenario "An agent asks for access and gets an approval URL that lasts two hours" */
      it("answers a request id and an approval URL that lapses in two hours, and emails the owner", async () => {
        const w = world();
        const { created } = await pending(w, ["org:content"]);

        expect(created.approvalUrl).toBe(
          `https://app.langwatch.test/ops/agents/approve/${created.requestId}`,
        );
        expect(Date.parse(created.expiresAt) - Date.parse("2026-11-02T10:00:00Z")).toBe(
          2 * 60 * 60 * 1000,
        );
        const asked = w.state.mail.filter((mail) => mail.to === `${OLIVIA}@langwatch.test`);
        expect(asked.map((mail) => mail.subject)).toEqual([
          "Your agent is waiting for your approval",
        ]);
        expect(asked[0]?.html).toContain(created.approvalUrl);
        await expect(
          w.app.getApprovalRequest({ ...w.operator(OLIVIA), requestId: created.requestId }),
        ).resolves.toMatchObject({ organizationId: ACME.id, organizationName: ACME.name });
      });

      /** @scenario "A sixth request in one hour is refused" */
      it("refuses the sixth request in an hour with 429", async () => {
        const w = world();
        const agent = await w.enrol();
        const ask = () =>
          w.app.createRequest({
            session: agent.session,
            body: requestBody({ scopes: ["ops:read"] }),
          });
        for (let index = 0; index < 5; index += 1) await ask();

        const refused = await ask().catch((error: { code: string; httpStatus: number }) => error);
        expect(refused).toMatchObject({ code: "staff_access_rate_limited", httpStatus: 429 });
      });

      /** @scenario "A request is refused when the deployment has no public base URL" */
      it("refuses the request with 503 when no approval link can be built", async () => {
        const w = staffAccessWorld({ repositories: backend.repositories(), publicBaseUrl: "" });
        const agent = await w.enrol();

        const refused = await w.app
          .createRequest({ session: agent.session, body: requestBody({ scopes: ["ops:read"] }) })
          .catch((error: { code: string; httpStatus: number }) => error);
        expect(refused).toMatchObject({ code: "staff_access_not_configured", httpStatus: 503 });
      });

      it("refuses an organization that does not exist as not found", async () => {
        const w = world();
        const agent = await w.enrol();

        await expect(
          codeOf(
            w.app.createRequest({
              session: agent.session,
              body: requestBody({ scopes: ["org:metadata"], organization: "nope" }),
            }),
          ),
        ).resolves.toBe("not_found");
      });
    });

    describe("when the operator opens and decides a request", () => {
      /** @scenario "The approval page opens only for the requester's owner" */
      it("answers not found to another operator and the full request to its owner", async () => {
        const w = world();
        w.state.passkeys.add(PEDRO);
        const { requestId } = await pending(w, ["org:content"]);

        await expect(
          codeOf(w.app.getApprovalRequest({ ...w.operator(PEDRO), requestId })),
        ).resolves.toBe("not_found");
        await expect(
          w.app.getApprovalRequest({ ...w.operator(OLIVIA), requestId }),
        ).resolves.toMatchObject({
          organizationName: ACME.name,
          scopes: ["org:content"],
          reason: "fix ACME's broken evaluator",
          machine: "olivia-macbook",
          requestIp: AGENT_IP,
          expiresAt: "2026-11-02T12:00:00.000Z",
          status: "pending",
        });
      });

      /** @scenario "Content access needs the organization name typed" */
      it("refuses a content approval whose typed name does not match", async () => {
        const w = world();
        const { requestId } = await pending(w, ["org:content"]);

        await expect(
          codeOf(
            w.app.approvalOptions({
              ...w.operator(OLIVIA),
              requestId,
              spendApproved: false,
              typedOrganizationName: "ACME Corp",
            }),
          ),
        ).resolves.toBe("organization_name_mismatch");
      });

      /** @scenario "Support needs the organization name typed, with or without spend" */
      it("asks for the typed name with or without the spend tick", async () => {
        const w = world();
        const { requestId } = await pending(w, ["org:support"]);

        for (const spendApproved of [true, false]) {
          await expect(
            codeOf(w.app.approvalOptions({ ...w.operator(OLIVIA), requestId, spendApproved })),
          ).resolves.toBe("organization_name_mismatch");
        }
        await expect(
          w.app.approvalOptions({
            ...w.operator(OLIVIA),
            requestId,
            spendApproved: false,
            typedOrganizationName: ACME.name,
          }),
        ).resolves.toMatchObject({ userVerification: "required" });
      });

      /** @scenario "The passkey signs a hash of exactly what is shown" */
      it("refuses an assertion made over the choice with spend on for an approval with spend off", async () => {
        const w = world();
        const { requestId } = await pending(w, ["org:support"]);
        const withSpend = await w.app.approvalOptions({
          ...w.operator(OLIVIA),
          requestId,
          spendApproved: true,
          typedOrganizationName: ACME.name,
        });

        await expect(
          codeOf(
            w.app.approve({
              ...w.operator(OLIVIA),
              requestId,
              spendApproved: false,
              typedOrganizationName: ACME.name,
              assertion: assertionOver({ challenge: withSpend.challenge }),
            }),
          ),
        ).resolves.toBe("passkey_assertion_refused");
        await expect(
          w.app.getApprovalRequest({ ...w.operator(OLIVIA), requestId }),
        ).resolves.toMatchObject({ status: "pending" });
      });

      /** @scenario "Approval needs user verification" */
      it("refuses an assertion without user verification and leaves the request pending", async () => {
        const w = world();
        const { requestId } = await pending(w, ["org:metadata"]);
        const options = await w.app.approvalOptions({
          ...w.operator(OLIVIA),
          requestId,
          spendApproved: false,
        });

        await expect(
          codeOf(
            w.app.approve({
              ...w.operator(OLIVIA),
              requestId,
              spendApproved: false,
              assertion: assertionOver({ challenge: options.challenge, userVerified: false }),
            }),
          ),
        ).resolves.toBe("passkey_assertion_refused");
        await expect(
          w.app.getApprovalRequest({ ...w.operator(OLIVIA), requestId }),
        ).resolves.toMatchObject({ status: "pending" });
      });

      /** @scenario "An approval lands in the customer's audit log and notifies the other operators" */
      /** @scenario "A customer's audit log shows the staff agent's network, not its machine" */
      it("writes staffAccess.approved to ACME's log and emails the other operators", async () => {
        const w = world();
        const { requestId } = await pending(w, ["org:support"]);
        w.state.mail.length = 0;

        await w.approve({
          choice: { requestId, spendApproved: false, typedOrganizationName: ACME.name },
        });

        expect(w.state.audit).toEqual([
          expect.objectContaining({
            organizationId: ACME.id,
            action: "staffAccess.approved",
            userId: OLIVIA,
            ipAddress: "203.0.113.0/24",
            metadata: expect.objectContaining({
              principal: "LangWatch Support",
              approvedBy: expect.objectContaining({ name: "Olivia" }),
              reason: "fix ACME's broken evaluator",
            }),
          }),
        ]);
        expect(w.state.mail.map((mail) => mail.to)).toEqual([`${PEDRO}@langwatch.test`]);
      });

      /** @scenario "An expired request cannot be approved or redeemed" */
      it("refuses approving and redeeming a request past its two hours", async () => {
        const w = world();
        const { agent, requestId } = await pending(w, ["org:metadata"]);
        w.advance({ minutes: 121 });

        await expect(
          codeOf(w.approve({ choice: { requestId, spendApproved: false } })),
        ).resolves.toBe("request_expired");
        await expect(
          codeOf(w.app.redeem({ session: agent.session, requestId, codeVerifier: VERIFIER })),
        ).resolves.toBe("request_expired");
      });

      /** @scenario "A denied request cannot be redeemed" */
      it("refuses redeeming a denied request", async () => {
        const w = world();
        const { agent, requestId } = await pending(w, ["org:metadata"]);
        await w.app.deny({ ...w.operator(OLIVIA), requestId });

        await expect(
          codeOf(w.app.redeem({ session: agent.session, requestId, codeVerifier: VERIFIER })),
        ).resolves.toBe("request_not_approved");
      });

      it("lets only one of two racing approvals win", async () => {
        const w = world();
        const { requestId } = await pending(w, ["org:metadata"]);
        const options = await w.app.approvalOptions({
          ...w.operator(OLIVIA),
          requestId,
          spendApproved: false,
        });
        const approve = () =>
          w.app.approve({
            ...w.operator(OLIVIA),
            requestId,
            spendApproved: false,
            assertion: assertionOver({ challenge: options.challenge }),
          });

        const results = await Promise.allSettled([approve(), approve()]);
        expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
        expect(w.state.audit.filter((row) => row.action === "staffAccess.approved")).toHaveLength(
          1,
        );
      });
    });

    describe("when the agent redeems", () => {
      /** @scenario "Redeem needs the right verifier and does not spend the request on a wrong one" */
      it("refuses a wrong verifier and still accepts the right one", async () => {
        const w = world();
        const { agent, requestId } = await pending(w, ["org:metadata"]);
        await w.approve({ choice: { requestId, spendApproved: false } });

        await expect(
          codeOf(w.app.redeem({ session: agent.session, requestId, codeVerifier: "w".repeat(43) })),
        ).resolves.toBe("invalid_code_verifier");
        await expect(
          w.app.redeem({ session: agent.session, requestId, codeVerifier: VERIFIER }),
        ).resolves.toMatchObject({ organizationId: ACME.id });
      });

      /** @scenario "Redeem needs the requester key that made the request" */
      it("answers not found to another requester key", async () => {
        const w = world();
        const { requestId } = await pending(w, ["org:metadata"]);
        await w.approve({ choice: { requestId, spendApproved: false } });
        const other = await w.enrol({ name: "second agent" });

        await expect(
          codeOf(w.app.redeem({ session: other.session, requestId, codeVerifier: VERIFIER })),
        ).resolves.toBe("not_found");
      });

      /** @scenario "A request is redeemed once and the key lasts one hour" */
      it("mints a one-hour Staff Read key once", async () => {
        const w = world();
        const { agent, requestId, answer } = await redeemed(w, { scopes: ["org:content"] });

        expect(answer).toMatchObject({
          apiKey: expect.any(String),
          organizationId: ACME.id,
          projects: [{ slug: "acme-support" }],
          expiresAt: "2026-11-02T11:00:00.000Z",
        });
        expect(answer.opsToken).toBeUndefined();
        expect(w.state.minted).toEqual([
          expect.objectContaining({ kind: "read", organizationId: ACME.id }),
        ]);
        expect(w.state.minted[0]?.expiresAt.toISOString()).toBe("2026-11-02T11:00:00.000Z");
        await expect(
          codeOf(w.app.redeem({ session: agent.session, requestId, codeVerifier: VERIFIER })),
        ).resolves.toBe("already_redeemed");
      });

      /** @scenario "Ops read alone mints no organization key" */
      it("answers an lwsa_ ops token and no API key for ops:read alone", async () => {
        const w = world();
        const { answer } = await redeemed(w, { scopes: ["ops:read"] });

        expect(answer.opsToken).toMatch(/^lwsa_/);
        expect(answer.apiKey).toBeUndefined();
        expect(w.state.minted).toEqual([]);
      });
    });

    describe("when a redeemed key is used", () => {
      /** @scenario "A support key without the spend tick cannot start a run" */
      it("refuses a spending route with staff_spend_not_approved", async () => {
        const w = world();
        await redeemed(w, { scopes: ["org:support"] });
        const apiKeyId = w.state.minted[0]?.apiKeyId ?? "";

        await expect(
          codeOf(
            w.app.staffAccessGate.admit(gateRequest({ apiKeyId, method: "POST", spends: true })),
          ),
        ).resolves.toBe("staff_spend_not_approved");
      });

      /** @scenario "A customer's audit log shows the staff agent's network, not its machine" */
      it("admits a spending route once spend was approved and writes staffAccess.write", async () => {
        const w = world();
        const { requestId } = await redeemed(w, { scopes: ["org:support"], spendApproved: true });
        const apiKeyId = w.state.minted[0]?.apiKeyId ?? "";

        const receipt = await w.app.staffAccessGate.admit(
          gateRequest({
            apiKeyId,
            method: "POST",
            path: "/api/suites/run",
            permissions: ["scenarios:create"],
            spends: true,
            writes: true,
          }),
        );
        await receipt.finish({ status: 201, errorCode: null, durationMs: 12 });

        expect(w.state.audit.at(-1)).toMatchObject({
          action: "staffAccess.write",
          organizationId: ACME.id,
          userId: OLIVIA,
          ipAddress: "203.0.113.0/24",
          metadata: { principal: "LangWatch Support", reason: "fix ACME's broken evaluator" },
        });
        await expect(w.repositories.events.findByRequest({ requestId })).resolves.toEqual([
          expect.objectContaining({ path: "/api/suites/run", status: 201, ipAddress: AGENT_IP }),
        ]);
      });

      /** @scenario "A support key without the spend tick changes datasets only" */
      it("admits a dataset write and refuses an evaluator edit without the spend tick", async () => {
        const w = world();
        await redeemed(w, { scopes: ["org:support"] });
        const apiKeyId = w.state.minted[0]?.apiKeyId ?? "";
        const write = { apiKeyId, method: "POST", writes: true } as const;

        await expect(
          w.app.staffAccessGate.admit(gateRequest({ ...write, permissions: ["datasets:create"] })),
        ).resolves.toMatchObject({ spendApproved: false });
        await expect(
          codeOf(
            w.app.staffAccessGate.admit(
              gateRequest({ ...write, method: "PUT", permissions: ["evaluations:update"] }),
            ),
          ),
        ).resolves.toBe("staff_spend_not_approved");
      });

      /** @scenario "A staff key fails closed on writes no bag names" */
      it("refuses a write that asks no permission, unless the session may spend", async () => {
        const w = world();
        await redeemed(w, { scopes: ["org:support"] });
        const apiKeyId = w.state.minted[0]?.apiKeyId ?? "";

        await expect(
          codeOf(
            w.app.staffAccessGate.admit(
              gateRequest({ apiKeyId, method: "POST", writes: true, permissions: [] }),
            ),
          ),
        ).resolves.toBe("staff_spend_not_approved");
      });

      /** @scenario "A staff key never removes or switches off a record" */
      it("refuses a route that asks for a confirmation, even with spend approved", async () => {
        const w = world();
        await redeemed(w, { scopes: ["org:support"], spendApproved: true });
        const apiKeyId = w.state.minted[0]?.apiKeyId ?? "";

        await expect(
          codeOf(
            w.app.staffAccessGate.admit(
              gateRequest({
                apiKeyId,
                method: "POST",
                writes: true,
                confirms: true,
                permissions: ["evaluations:update"],
              }),
            ),
          ),
        ).resolves.toBe("staff_write_not_allowed");
      });

      /** @scenario "A support key never points a trigger at a webhook" */
      it("refuses a request that sends to a URL, even with spend, and trails it", async () => {
        const w = world();
        const { requestId } = await redeemed(w, { scopes: ["org:support"], spendApproved: true });
        const apiKeyId = w.state.minted[0]?.apiKeyId ?? "";
        const trigger = {
          apiKeyId,
          method: "POST",
          path: "/api/triggers",
          operation: "triggers.postApiTriggers",
          permissions: ["triggers:create"],
          writes: true,
        };

        await expect(
          codeOf(w.app.staffAccessGate.admit(gateRequest({ ...trigger, sendsToUrl: true }))),
        ).resolves.toBe("staff_webhook_not_allowed");
        await expect(w.app.staffAccessGate.admit(gateRequest(trigger))).resolves.toMatchObject({
          spendApproved: true,
        });

        await expect(w.repositories.events.findByRequest({ requestId })).resolves.toEqual([
          expect.objectContaining({
            path: "/api/triggers",
            status: 403,
            errorCode: "staff_webhook_not_allowed",
          }),
          expect.objectContaining({ path: "/api/triggers", status: null, errorCode: null }),
        ]);
      });

      /** @scenario "A key without org:content cannot read run results or stored files" */
      it("refuses a content route to a key approved without org:content", async () => {
        const w = world();
        await redeemed(w, { scopes: ["org:support"] });
        const apiKeyId = w.state.minted[0]?.apiKeyId ?? "";
        const results = gateRequest({
          apiKeyId,
          path: "/api/experiments/runs/run-1/results",
          permissions: ["evaluations:view"],
          servesContent: true,
        });

        await expect(codeOf(w.app.staffAccessGate.admit(results))).resolves.toBe(
          "staff_content_not_approved",
        );
      });

      it("admits a content route to a key approved with org:content", async () => {
        const w = world();
        await redeemed(w, { scopes: ["org:content"] });
        const apiKeyId = w.state.minted[0]?.apiKeyId ?? "";

        await expect(
          w.app.staffAccessGate.admit(gateRequest({ apiKeyId, servesContent: true })),
        ).resolves.toMatchObject({ spendApproved: false });
      });

      /** @scenario "The customer's log tells reads from writes by the route's declared kind" */
      it("writes staffAccess.write for a declared write, not for a read sent as a POST", async () => {
        const w = world();
        await redeemed(w, { scopes: ["org:support"], spendApproved: true });
        const apiKeyId = w.state.minted[0]?.apiKeyId ?? "";
        const written = () => w.state.audit.filter(({ action }) => action === "staffAccess.write");

        await w.app.staffAccessGate.admit(
          gateRequest({ apiKeyId, method: "POST", path: "/api/v1/query", permissions: [] }),
        );
        expect(written()).toEqual([]);

        await w.app.staffAccessGate.admit(
          gateRequest({
            apiKeyId,
            method: "POST",
            path: "/api/onboarding/complete",
            permissions: ["project:view"],
            writes: true,
          }),
        );
        expect(written()).toEqual([
          expect.objectContaining({
            metadata: expect.objectContaining({ path: "/api/onboarding/complete" }),
          }),
        ]);
      });

      /** @scenario "Refused staff calls leave a trail row" */
      it("trails a refusal at the gate and one the runtime reports before it", async () => {
        const w = world();
        const { requestId } = await redeemed(w, { scopes: ["org:content"] });
        const apiKeyId = w.state.minted[0]?.apiKeyId ?? "";

        await codeOf(
          w.app.staffAccessGate.admit(gateRequest({ apiKeyId, ipAddress: "198.51.100.9" })),
        );
        await w.app.staffAccessGate.refused({
          ...gateRequest({ apiKeyId, path: "/api/secrets", permissions: ["secrets:view"] }),
          status: 403,
          errorCode: "api_key_permission_denied",
        });

        await expect(w.repositories.events.findByRequest({ requestId })).resolves.toEqual([
          expect.objectContaining({
            ipAddress: "198.51.100.9",
            status: 403,
            errorCode: "staff_access_ip_mismatch",
          }),
          expect.objectContaining({
            path: "/api/secrets",
            status: 403,
            errorCode: "api_key_permission_denied",
          }),
        ]);
      });

      /** @scenario "The key is pinned to the address that redeemed it" */
      it("refuses the key from another address", async () => {
        const w = world();
        await redeemed(w, { scopes: ["org:content"] });
        const apiKeyId = w.state.minted[0]?.apiKeyId ?? "";

        await expect(
          codeOf(w.app.staffAccessGate.admit(gateRequest({ apiKeyId, ipAddress: "198.51.100.9" }))),
        ).resolves.toBe("staff_access_ip_mismatch");
      });

      /** @scenario "A key stops working after one hour" */
      it("refuses the key after its hour", async () => {
        const w = world();
        await redeemed(w, { scopes: ["org:content"] });
        const apiKeyId = w.state.minted[0]?.apiKeyId ?? "";
        await w.app.staffAccessGate.admit(gateRequest({ apiKeyId }));
        w.advance({ minutes: 61 });

        await expect(codeOf(w.app.staffAccessGate.admit(gateRequest({ apiKeyId })))).resolves.toBe(
          "staff_access_expired",
        );
      });

      /** @scenario "Revoking an undecided request means it can no longer be approved" */
      it("ends a pending request so it cannot be approved, with no customer audit row", async () => {
        const w = world();
        const { requestId } = await pending(w, ["org:metadata"]);

        await w.app.revokeSession({ ...w.operator(PEDRO), requestId });

        await expect(
          codeOf(w.approve({ choice: { requestId, spendApproved: false } })),
        ).resolves.toBe("request_not_pending");
        expect(w.state.audit.filter((row) => row.targetId === requestId)).toEqual([]);
      });

      /** @scenario "Revoking a session that already ended is refused" */
      it("refuses to revoke a session its agent already ended", async () => {
        const w = world();
        const { agent, requestId } = await redeemed(w, { scopes: ["org:content"] });
        await w.app.endSession({ session: agent.session, requestId });

        await expect(
          codeOf(w.app.revokeSession({ ...w.operator(PEDRO), requestId })),
        ).resolves.toBe("staff_access_already_ended");
      });

      /** @scenario "Revoking a session whose hour ran out is refused" */
      it("refuses to revoke an expired session, before and after the sweep audits it", async () => {
        const w = world();
        const { requestId } = await redeemed(w, { scopes: ["org:content"] });
        w.advance({ minutes: 61 });

        await expect(
          codeOf(w.app.revokeSession({ ...w.operator(PEDRO), requestId })),
        ).resolves.toBe("staff_access_already_ended");
        await w.app.sweepExpiredSessions({ at: w.state.at.epochMilliseconds });
        await expect(
          codeOf(w.app.revokeSession({ ...w.operator(PEDRO), requestId })),
        ).resolves.toBe("staff_access_already_ended");

        const ends = w.state.audit.filter(
          (row) => row.targetId === requestId && row.action !== "staffAccess.approved",
        );
        expect(ends.map((row) => row.action)).toEqual(["staffAccess.expired"]);
      });

      /** @scenario "The kill switch also ends undecided requests" */
      it("ends pending requests too", async () => {
        const w = world();
        const { requestId } = await pending(w, ["org:metadata"]);

        await w.app.revokeAll({ ...w.operator(PEDRO), confirmation: "revoke all" });

        await expect(
          codeOf(w.approve({ choice: { requestId, spendApproved: false } })),
        ).resolves.toBe("request_not_pending");
      });

      /** @scenario "The kill switch revokes every live key" */
      it("revokes every live session after the typed confirmation", async () => {
        const w = world();
        const first = await redeemed(w, { scopes: ["org:content"] });
        const second = await redeemed(w, { scopes: ["org:content"] });
        const keys = w.state.minted.map((key) => key.apiKeyId);

        await expect(
          codeOf(w.app.revokeAll({ ...w.operator(PEDRO), confirmation: "revoke" })),
        ).resolves.toBe("staff_access_confirmation_mismatch");
        const { revoked, failed } = await w.app.revokeAll({
          ...w.operator(PEDRO),
          confirmation: "revoke all",
        });

        expect(revoked).toBeGreaterThanOrEqual(2);
        expect(failed).toBe(0);
        expect(w.state.revokedKeys).toEqual(expect.arrayContaining(keys));
        for (const apiKeyId of keys) {
          await expect(
            codeOf(w.app.staffAccessGate.admit(gateRequest({ apiKeyId }))),
          ).resolves.toBe("staff_access_revoked");
        }
        const revokedRows = w.state.audit.filter((row) => row.action === "staffAccess.revoked");
        expect(revokedRows.map((row) => row.targetId)).toEqual(
          expect.arrayContaining([first.requestId, second.requestId]),
        );
        expect(revokedRows.every((row) => row.organizationId === ACME.id)).toBe(true);
      });

      /** @scenario "A key stops when its approver loses the operator grant" */
      it("refuses the key once its approver is no longer an operator", async () => {
        const w = world();
        await redeemed(w, { scopes: ["org:content"] });
        const apiKeyId = w.state.minted[0]?.apiKeyId ?? "";
        await w.revokeOperator(OLIVIA);

        await expect(codeOf(w.app.staffAccessGate.admit(gateRequest({ apiKeyId })))).resolves.toBe(
          "staff_access_operator_lost",
        );
      });

      /** @scenario "Natural expiry is audited" */
      it("audits a session's natural end once", async () => {
        const w = world();
        const { requestId } = await redeemed(w, { scopes: ["org:content"] });
        w.advance({ minutes: 61 });
        const at = w.state.at.epochMilliseconds;

        await w.app.sweepExpiredSessions({ at });
        await w.app.sweepExpiredSessions({ at });

        expect(
          w.state.audit.filter(
            (row) => row.action === "staffAccess.expired" && row.targetId === requestId,
          ),
        ).toHaveLength(1);
      });

      it("ends the agent's own session on request", async () => {
        const w = world();
        const { agent, requestId } = await redeemed(w, { scopes: ["org:content"] });

        await expect(w.app.endSession({ session: agent.session, requestId })).resolves.toEqual({
          ended: true,
        });
        await expect(
          w.app.getRequestStatus({ session: agent.session, requestId }),
        ).resolves.toMatchObject({ status: "revoked" });
      });
    });

    describe("when the agent redeems from another address", () => {
      /** @scenario "Redeem must come from the address the operator approved" */
      it("refuses a redeem from any other address and spends nothing", async () => {
        const w = world();
        const { agent, requestId } = await pending(w, ["org:metadata"]);
        await w.approve({ choice: { requestId, spendApproved: false } });

        await expect(
          codeOf(
            w.app.redeem({
              session: { ...agent.session, ipAddress: "198.51.100.9" },
              requestId,
              codeVerifier: VERIFIER,
            }),
          ),
        ).resolves.toBe("staff_access_ip_mismatch");
        expect(w.state.minted).toEqual([]);
        await expect(
          w.app.redeem({ session: agent.session, requestId, codeVerifier: VERIFIER }),
        ).resolves.toMatchObject({ organizationId: ACME.id });
      });

      /** @scenario "A request or redeem with no client address is refused" */
      it("refuses to create or redeem a request without an address", async () => {
        const w = world();
        const agent = await w.enrol();
        const noAddress = { ...agent.session, ipAddress: null };

        await expect(
          codeOf(
            w.app.createRequest({
              session: noAddress,
              body: requestBody({ scopes: ["org:metadata"] }),
            }),
          ),
        ).resolves.toBe("staff_access_ip_mismatch");

        const { requestId } = await w.app.createRequest({
          session: agent.session,
          body: requestBody({ scopes: ["org:metadata"] }),
        });
        await w.approve({ choice: { requestId, spendApproved: false } });
        await expect(
          codeOf(w.app.redeem({ session: noAddress, requestId, codeVerifier: VERIFIER })),
        ).resolves.toBe("staff_access_ip_mismatch");
        expect(w.state.minted).toEqual([]);
      });

      /** @scenario "Other operators are told when an agent redeems" */
      it("emails the other operators when a session starts", async () => {
        const w = world();
        const { requestId } = await redeemed(w, { scopes: ["org:content"] });

        expect(
          w.state.mail.filter((mail) =>
            mail.idempotencyKey?.startsWith(`staff-access-redeemed:${requestId}`),
          ),
        ).toEqual([expect.objectContaining({ to: `${PEDRO}@langwatch.test` })]);
      });
    });

    describe("when an approval cannot be fully written", () => {
      const approvalRows = (w: ReturnType<typeof world>, requestId: string) =>
        w.state.audit.filter(
          (row) => row.targetId === requestId && row.action === "staffAccess.approved",
        );

      /** @scenario "An approval whose approver lookup fails is ended" */
      it("refuses the approval when the approver cannot be read, and nothing is redeemable", async () => {
        const w = world();
        const { agent, requestId } = await pending(w, ["org:metadata"]);
        w.state.usersRefused = true;

        await expect(
          codeOf(w.approve({ choice: { requestId, spendApproved: false } })),
        ).resolves.toBe("staff_access_audit_unavailable");
        w.state.usersRefused = false;

        await expect(
          codeOf(w.app.redeem({ session: agent.session, requestId, codeVerifier: VERIFIER })),
        ).resolves.toBe("request_not_approved");
        expect(approvalRows(w, requestId)).toEqual([]);
        expect(w.state.minted).toEqual([]);
      });

      /** @scenario "An approval stays unredeemable when its audit row and its revoke both fail" */
      it("leaves the request approving, never redeemable, when the compensating revoke fails", async () => {
        const w = world();
        const { agent, requestId } = await pending(w, ["org:metadata"]);
        w.state.auditRefused = true;
        const requests = w.repositories.requests;
        const revoke = requests.revoke.bind(requests);
        requests.revoke = async () => {
          throw new Error("store unavailable");
        };

        await expect(
          codeOf(w.approve({ choice: { requestId, spendApproved: false } })),
        ).resolves.toBe("staff_access_audit_unavailable");
        requests.revoke = revoke;
        w.state.auditRefused = false;

        await expect(
          codeOf(w.app.redeem({ session: agent.session, requestId, codeVerifier: VERIFIER })),
        ).resolves.toBe("request_not_approved");
        await expect(
          w.app.getRequestStatus({ session: agent.session, requestId }),
        ).resolves.toMatchObject({ status: "pending" });

        w.advance({ minutes: 121 });
        await w.app.sweepExpiredSessions({ at: w.state.at.epochMilliseconds });
        expect(w.state.audit.filter((row) => row.targetId === requestId)).toEqual([]);
        await expect(
          w.app.getRequestStatus({ session: agent.session, requestId }),
        ).resolves.toMatchObject({ status: "expired" });
      });

      /** @scenario "A crash between the approval claim and its audit row leaves nothing redeemable" */
      it("never redeems a request claimed for approval whose audit row was never written", async () => {
        const w = world();
        const { agent, requestId } = await pending(w, ["org:metadata"]);
        await w.repositories.requests.claimApproval({
          id: requestId,
          at: w.state.at,
          spendApproved: false,
          credentialId: "credential1",
          signature: "c2lnbmVk",
          signedHash: "hash",
        });

        await expect(
          codeOf(w.app.redeem({ session: agent.session, requestId, codeVerifier: VERIFIER })),
        ).resolves.toBe("request_not_approved");
        w.advance({ minutes: 121 });
        await w.app.sweepExpiredSessions({ at: w.state.at.epochMilliseconds });
        expect(w.state.audit.filter((row) => row.targetId === requestId)).toEqual([]);
      });

      /** @scenario "An approval whose confirm fails after its audit row is ended and the end is audited" */
      it("refuses the approval and the sweep tells the customer it ended", async () => {
        const w = world();
        const { agent, requestId } = await pending(w, ["org:metadata"]);
        const requests = w.repositories.requests;
        const confirm = requests.confirmApproval.bind(requests);
        requests.confirmApproval = async () => {
          throw new Error("store unavailable");
        };

        await expect(
          codeOf(w.approve({ choice: { requestId, spendApproved: false } })),
        ).resolves.toBe("staff_access_audit_unavailable");
        requests.confirmApproval = confirm;
        await expect(
          codeOf(w.app.redeem({ session: agent.session, requestId, codeVerifier: VERIFIER })),
        ).resolves.toBe("request_not_approved");

        await w.app.sweepExpiredSessions({ at: w.state.at.epochMilliseconds });
        await w.app.sweepExpiredSessions({ at: w.state.at.epochMilliseconds });
        expect(
          w.state.audit.filter((row) => row.targetId === requestId).map((row) => row.action),
        ).toEqual(["staffAccess.approved", "staffAccess.revoked"]);
      });
    });

    describe("when ending a session cannot be fully written", () => {
      const endRows = (w: ReturnType<typeof world>, requestId: string) =>
        w.state.audit
          .filter((row) => row.targetId === requestId && row.action !== "staffAccess.approved")
          .map((row) => row.action);

      /** @scenario "A revoke whose audit row fails is retried by the sweep" */
      it("writes the revoked row on the next sweep after a failed audit write", async () => {
        const w = world();
        const { requestId } = await redeemed(w, { scopes: ["org:content"] });
        w.state.auditRefused = true;

        await expect(w.app.revokeSession({ ...w.operator(PEDRO), requestId })).rejects.toThrow(
          "unavailable",
        );
        await expect(
          codeOf(w.app.revokeSession({ ...w.operator(PEDRO), requestId })),
        ).resolves.toBe("staff_access_already_ended");
        expect(endRows(w, requestId)).toEqual([]);

        w.state.auditRefused = false;
        await w.app.sweepExpiredSessions({ at: w.state.at.epochMilliseconds });
        await w.app.sweepExpiredSessions({ at: w.state.at.epochMilliseconds });
        expect(endRows(w, requestId)).toEqual(["staffAccess.revoked"]);
        const [revokedRow] = w.state.audit.filter((row) => row.action === "staffAccess.revoked");
        expect(revokedRow).toMatchObject({
          actorUserId: PEDRO,
          metadata: expect.objectContaining({
            approvedBy: expect.objectContaining({ id: OLIVIA, name: "Olivia" }),
            revokedBy: expect.objectContaining({ id: PEDRO, name: "Pedro" }),
          }),
        });
      });

      /** @scenario "A revoke whose key revoke fails is retried by the sweep" */
      it("revokes the key and writes the row on the next sweep after a failed key revoke", async () => {
        const w = world();
        const { requestId } = await redeemed(w, { scopes: ["org:content"] });
        const apiKeyId = w.state.minted[0]?.apiKeyId ?? "";
        w.state.keyRevokeRefused.add(apiKeyId);

        await expect(w.app.revokeSession({ ...w.operator(PEDRO), requestId })).rejects.toThrow(
          "unavailable",
        );
        await expect(codeOf(w.app.staffAccessGate.admit(gateRequest({ apiKeyId })))).resolves.toBe(
          "staff_access_revoked",
        );

        w.state.keyRevokeRefused.clear();
        await w.app.sweepExpiredSessions({ at: w.state.at.epochMilliseconds });
        expect(w.state.revokedKeys).toContain(apiKeyId);
        expect(endRows(w, requestId)).toEqual(["staffAccess.revoked"]);
      });

      /** @scenario "A natural expiry whose audit row fails is retried by the sweep" */
      it("audits the expiry on a later sweep after a failed write", async () => {
        const w = world();
        const { requestId } = await redeemed(w, { scopes: ["org:content"] });
        w.advance({ minutes: 61 });
        w.state.auditRefused = true;

        await expect(
          w.app.sweepExpiredSessions({ at: w.state.at.epochMilliseconds }),
        ).resolves.toEqual({ audited: 0 });
        w.state.auditRefused = false;
        await w.app.sweepExpiredSessions({ at: w.state.at.epochMilliseconds });
        await w.app.sweepExpiredSessions({ at: w.state.at.epochMilliseconds });
        expect(endRows(w, requestId)).toEqual(["staffAccess.expired"]);
      });

      /** @scenario "An approval that was never redeemed is audited when it lapses" */
      it("tells the customer an approved request lapsed unredeemed", async () => {
        const w = world();
        const { requestId } = await pending(w, ["org:metadata"]);
        await w.approve({ choice: { requestId, spendApproved: false } });
        w.advance({ minutes: 121 });

        await w.app.sweepExpiredSessions({ at: w.state.at.epochMilliseconds });
        expect(endRows(w, requestId)).toEqual(["staffAccess.expired"]);
      });

      /** @scenario "The kill switch reports how many sessions ended and how many failed" */
      it("ends the others and counts the one that failed", async () => {
        const w = world();
        const first = await redeemed(w, { scopes: ["org:content"] });
        const second = await redeemed(w, { scopes: ["org:content"] });
        const failing = w.state.minted[0]?.apiKeyId ?? "";
        w.state.keyRevokeRefused.add(failing);

        const killed = await w.app.revokeAll({ ...w.operator(PEDRO), confirmation: "revoke all" });
        expect(killed.failed).toBe(1);
        expect(killed.revoked).toBeGreaterThanOrEqual(1);
        expect(endRows(w, second.requestId)).toEqual(["staffAccess.revoked"]);

        w.state.keyRevokeRefused.clear();
        await w.app.sweepExpiredSessions({ at: w.state.at.epochMilliseconds });
        expect(endRows(w, first.requestId)).toEqual(["staffAccess.revoked"]);
      });
    });

    describe("when an operator revokes an enrolled agent", () => {
      /** @scenario "Revoking an agent ends its live sessions and requests" */
      it("revokes its keys, ends its requests, audits the end and tells the other operators", async () => {
        const w = world();
        const { agent, requestId } = await redeemed(w, { scopes: ["org:content"] });
        const apiKeyId = w.state.minted[0]?.apiKeyId ?? "";
        const asked = await w.app.createRequest({
          session: agent.session,
          body: requestBody({ scopes: ["org:metadata"] }),
        });

        await w.app.revokeRequester({ ...w.operator(OLIVIA), requesterId: agent.requester.id });

        expect(w.state.revokedKeys).toContain(apiKeyId);
        await expect(codeOf(w.app.staffAccessGate.admit(gateRequest({ apiKeyId })))).resolves.toBe(
          "staff_access_revoked",
        );
        await expect(
          codeOf(w.approve({ choice: { requestId: asked.requestId, spendApproved: false } })),
        ).resolves.toBe("request_not_pending");
        expect(
          w.state.audit
            .filter((row) => row.action === "staffAccess.revoked")
            .map((row) => [row.targetId, (row.metadata as { cause?: string }).cause]),
        ).toEqual([[requestId, "requester_revoked"]]);
        expect(
          w.state.mail.filter((mail) =>
            mail.idempotencyKey?.startsWith(`staff-access-requester-revoked:${agent.requester.id}`),
          ),
        ).toEqual([expect.objectContaining({ to: `${PEDRO}@langwatch.test` })]);
      });
    });

    describe("when an ops token reads the allowlist", () => {
      async function opsCaller(w: ReturnType<typeof world>) {
        const { answer, requestId } = await redeemed(w, { scopes: ["ops:read"] });
        const caller = await Promise.resolve(
          w.app.staffAccessDoor.identify?.({
            request: requestFrom({ bearer: answer.opsToken ?? "" }),
          }),
        );
        return { caller, requestId, session: caller?.session as StaffAccessDoorSession };
      }

      /** @scenario "Ops read answers whether an organization still uses coding agents" */
      it("answers usage with the classification and writes a trail row", async () => {
        const w = world();
        const { session, requestId } = await opsCaller(w);

        const usage = await w.app.getOrganizationUsage({ session, organization: ACME.slug });

        expect(usage).toMatchObject({
          organization: { id: ACME.id },
          codingAgentSessions: {
            last7Days: 4,
            last30Days: 9,
            lastSessionAt: "2026-11-01T08:00:00.000Z",
          },
          gateway: { requests30Days: 120, spendUsd30Days: 3.5 },
          apiKeys: [
            { id: "key_customer", kind: "service", lastUsedAt: "2026-11-01T09:00:00.000Z" },
          ],
          membersSignedIn: 2,
        });
        expect(usage.classification).toContain("membersSignedIn");
        await expect(w.repositories.events.findByRequest({ requestId })).resolves.toEqual([
          expect.objectContaining({
            operation: "staffAccess.getOrganizationUsage",
            organizationId: ACME.id,
            status: 200,
          }),
        ]);
      });

      /** @scenario "The usage answer names API keys by id and kind only" */
      it("names each API key by id and kind, never by name", async () => {
        const w = world();
        const { session } = await opsCaller(w);

        const usage = await w.app.getOrganizationUsage({ session, organization: ACME.slug });

        expect(usage.apiKeys.length).toBeGreaterThan(0);
        for (const key of usage.apiKeys) {
          expect(Object.keys(key).toSorted()).toEqual(["id", "kind", "lastUsedAt"]);
        }
        expect(JSON.stringify(usage)).not.toContain('"CI"');
      });

      /** @scenario "Ops read is an allowlist" */
      it("answers opsRead:view for an ops token and no other platform permission", async () => {
        const w = world();
        const { caller } = await opsCaller(w);
        const door = w.app.staffAccessDoor;

        expect(
          door.authorizePlatform?.({ caller: caller as never, permission: "opsRead:view" }),
        ).toEqual({ permitted: true });
        expect(
          door.authorizePlatform?.({ caller: caller as never, permission: "ops:view" }),
        ).toEqual({ permitted: false });
      });

      /** @scenario "An organization key cannot call ops read routes" */
      it("refuses an organization key at the ops door", async () => {
        const w = world();
        const { answer } = await redeemed(w, { scopes: ["org:content"] });

        await expect(
          codeOf(
            Promise.resolve(
              w.app.staffAccessDoor.identify?.({
                request: requestFrom({ bearer: answer.apiKey ?? "" }),
              }),
            ),
          ),
        ).resolves.toBe("invalid_credentials");
      });

      it("refuses the ops token from another address", async () => {
        const w = world();
        const { answer } = await redeemed(w, { scopes: ["ops:read"] });

        await expect(
          codeOf(
            Promise.resolve(
              w.app.staffAccessDoor.identify?.({
                request: requestFrom({ bearer: answer.opsToken ?? "", ip: "198.51.100.9" }),
              }),
            ),
          ),
        ).resolves.toBe("staff_access_ip_mismatch");
      });
    });

    describe("when a session calls ops functions", () => {
      async function functionCaller(
        w: ReturnType<typeof world>,
        {
          scopes = ["org:metadata"],
          functions,
        }: { scopes?: Parameters<typeof requestBody>[0]["scopes"]; functions: string[] },
      ) {
        const { answer, requestId } = await redeemed(w, { scopes, functions });
        const caller = await Promise.resolve(
          w.app.staffAccessDoor.identify?.({
            request: requestFrom({ bearer: answer.opsToken ?? "" }),
          }),
        );
        return { answer, requestId, session: caller?.session as StaffAccessDoorSession };
      }

      /** @scenario "A request names only functions that exist and fit its scopes" */
      it("refuses an unknown function, one its scopes cannot reach, and metadata naming none", async () => {
        const w = world();
        const agent = await w.enrol();
        const ask = (functions: string[]) =>
          codeOf(
            w.app.createRequest({
              session: agent.session,
              body: requestBody({ scopes: ["org:metadata"], functions }),
            }),
          );

        await expect(ask(["org.nope"])).resolves.toBe("staff_function_unknown");
        await expect(ask(["orgs.find"])).resolves.toBe("staff_function_scope_mismatch");
        expect(
          staffAccessRequestBodySchema.validate({
            ...requestBody({ scopes: ["org:metadata"] }),
            functions: [],
          }),
        ).toBe(false);
      });

      /** @scenario "A metadata session gets an ops token and no organization key" */
      it("answers an ops token and the approved functions, and mints no organization key", async () => {
        const w = world();
        const { answer } = await redeemed(w, {
          scopes: ["org:metadata"],
          functions: ["org.snapshot", "org.api_keys"],
        });

        expect(answer.opsToken).toMatch(/^lwsa_/);
        expect(answer.apiKey).toBeUndefined();
        expect(answer.functions).toEqual(["org.api_keys", "org.snapshot"]);
        expect(w.state.minted).toEqual([]);
      });

      /** @scenario "A metadata session calls only the functions its approval signed" */
      /** @scenario "org.snapshot answers plan, counts, creation and flags" */
      it("runs an approved function and refuses an unapproved or unknown one", async () => {
        const w = world();
        const { session } = await functionCaller(w, { functions: ["org.snapshot"] });

        const answered = await w.app.callFunction({ session, name: "org.snapshot", input: {} });

        expect(answered).toEqual({
          name: "org.snapshot",
          rows: 1,
          output: {
            organizationId: ACME.id,
            createdAt: "2025-01-01T00:00:00.000Z",
            plan: "growth",
            membersCount: 2,
            pendingInvitesCount: 1,
            teamsCount: 1,
            projectIds: [`${ACME.id}_project`],
            flagsOn: ["release_trace_media_extraction"],
          },
        });
        await expect(
          codeOf(w.app.callFunction({ session, name: "org.api_keys", input: {} })),
        ).resolves.toBe("staff_function_not_approved");
        await expect(
          codeOf(w.app.callFunction({ session, name: "org.nope", input: {} })),
        ).resolves.toBe("staff_function_unknown");
      });

      /** @scenario "Support mode still drives the whole CLI against its organization" */
      it("keeps the organization key for support and content, admitted by the gate", async () => {
        const w = world();
        await redeemed(w, { scopes: ["org:support", "org:content"], spendApproved: true });
        const apiKeyId = w.state.minted[0]?.apiKeyId ?? "";

        expect(w.state.minted).toEqual([expect.objectContaining({ kind: "support" })]);
        await expect(
          w.app.staffAccessGate.admit(
            gateRequest({
              apiKeyId,
              method: "POST",
              writes: true,
              permissions: ["prompts:update"],
            }),
          ),
        ).resolves.toMatchObject({ spendApproved: true });
      });

      /** @scenario "A function call writes its trail row with the function, its input and the rows read" */
      /** @scenario "org.ingestion_health answers trace counts per project and the last trace time" */
      it("trails the function, its input and the rows it answered", async () => {
        const w = world();
        const { session, requestId } = await functionCaller(w, {
          functions: ["org.ingestion_health"],
        });
        const input = { since: "2026-10-26T10:00:00Z" };

        const answered = await w.app.callFunction({ session, name: "org.ingestion_health", input });

        expect(answered.output).toEqual({
          items: [
            {
              projectId: `${ACME.id}_project`,
              traces: 42,
              lastTraceAt: "2026-11-02T09:30:00.000Z",
              planLimitRefusals: 3,
            },
          ],
          total: 1,
          truncated: false,
          nextCursor: null,
        });
        const trail = await w.repositories.events.findByRequest({ requestId });
        expect(trail).toEqual([
          expect.objectContaining({
            operation: "staffAccess.callFunction",
            functionName: "org.ingestion_health",
            functionInput: JSON.stringify(input),
            rowCount: 1,
            organizationId: ACME.id,
            status: 200,
          }),
        ]);
      });

      /** @scenario "A function range is at most 31 days" */
      it("refuses a range over 31 days and one that ends before it starts", async () => {
        const w = world();
        const { session } = await functionCaller(w, { functions: ["org.ingestion_health"] });
        const call = (input: unknown) =>
          codeOf(w.app.callFunction({ session, name: "org.ingestion_health", input }));

        await expect(call({ since: "2026-09-20T00:00:00Z" })).resolves.toBe(
          "staff_function_bad_input",
        );
        await expect(
          call({ since: "2026-11-01T00:00:00Z", until: "2026-10-30T00:00:00Z" }),
        ).resolves.toBe("staff_function_bad_input");
      });

      /** @scenario "A function's input is checked against its schema" */
      /** @scenario "org.trace_presence says whether a trace exists in a project of the organization" */
      it("answers presence in the organization's project and refuses another or a stray field", async () => {
        const w = world();
        const { session } = await functionCaller(w, { functions: ["org.trace_presence"] });
        const call = (input: unknown) =>
          w.app.callFunction({ session, name: "org.trace_presence", input });

        await expect(
          call({ projectId: `${ACME.id}_project`, traceId: "trace_stored" }),
        ).resolves.toMatchObject({
          output: { stored: true, spanCount: 7, firstSeenAt: "2026-11-02T09:00:00.000Z" },
        });
        await expect(
          codeOf(call({ projectId: `${GLOBEX.id}_project`, traceId: "trace_stored" })),
        ).resolves.toBe("staff_function_not_found");
        await expect(
          codeOf(call({ projectId: `${ACME.id}_project`, traceId: "t", text: "x" })),
        ).resolves.toBe("staff_function_bad_input");
      });

      /** @scenario "org.api_keys answers ids, kinds and times, never names or secrets" */
      /** @scenario "org.usage_limits answers the plan's limits beside what the organization used" */
      /** @scenario "org.evaluator_errors answers runs and failures per evaluator by code" */
      /** @scenario "queues.tenant answers the queue groups of one organization" */
      it("answers keys, limits, evaluator errors and queues in page shape", async () => {
        const w = world();
        const { session } = await functionCaller(w, {
          functions: ["org.api_keys", "org.usage_limits", "org.evaluator_errors", "queues.tenant"],
        });
        const call = (name: string, input: unknown = {}) =>
          w.app.callFunction({ session, name, input });

        const keys = await call("org.api_keys");
        expect(keys.output).toMatchObject({
          items: [{ id: "key_customer", kind: "service", lastUsedAt: "2026-11-01T09:00:00.000Z" }],
        });
        expect(JSON.stringify(keys.output)).not.toContain("CI");
        await expect(call("org.usage_limits")).resolves.toMatchObject({
          rows: 2,
          output: {
            items: [{ limit: "members", cap: null, used: null }, { limit: "traces_per_month" }],
          },
        });
        await expect(
          call("org.evaluator_errors", { since: "2026-10-30T00:00:00Z" }),
        ).resolves.toMatchObject({
          output: {
            items: [
              {
                evaluatorId: "monitor_1",
                errorsByCode: { provider_rate_limited: 4 },
                createdByUserId: "user_creator",
                disabledAt: "2026-11-02T07:00:00.000Z",
                disabledReasonCode: "error_rate",
              },
            ],
          },
        });
        await expect(call("queues.tenant")).resolves.toMatchObject({
          output: { items: [{ queue: "events", pendingGroups: 2, dlqGroups: 1 }] },
        });
      });

      /** @scenario "user.sign_in answers one exact email and nothing about anyone else" */
      it("answers one account's sign-in state and nothing for an unknown email", async () => {
        const w = world();
        const { session } = await functionCaller(w, {
          scopes: ["ops:read"],
          functions: ["user.sign_in"],
        });
        const call = (email: string) =>
          w.app.callFunction({ session, name: "user.sign_in", input: { email } });

        await expect(call("olivia@acme.test")).resolves.toMatchObject({
          output: { exists: true, methods: ["password", "google"], locked: false },
        });
        await expect(call("nobody@acme.test")).resolves.toMatchObject({
          output: { exists: false, userId: null, methods: [] },
        });
      });

      /** @scenario "Listing organizations answers a page and never cuts silently" */
      it("pages organizations with a total, truncated and a cursor that reads on", async () => {
        const w = world();
        const { session } = await functionCaller(w, {
          scopes: ["ops:read"],
          functions: ["orgs.find"],
        });

        const first = await w.app.callFunction({
          session,
          name: "orgs.find",
          input: { query: "a", limit: 1 },
        });
        const page = first.output as { total: number; truncated: boolean; nextCursor: string };
        expect(page).toMatchObject({ total: 1, truncated: false });

        const listed = await w.app.listOrganizations({ session, limit: 2 });
        expect(listed).toMatchObject({ total: 3, truncated: true });
        expect(listed.items.map((item) => item.id)).toEqual([ACME.id, GLOBEX.id]);
        const rest = await w.app.listOrganizations({
          session,
          limit: 2,
          cursor: listed.nextCursor ?? "",
        });
        expect(rest).toMatchObject({ total: 3, truncated: false, nextCursor: null });
        expect(rest.items.map((item) => item.id)).toEqual([INITECH.id]);
        await expect(
          codeOf(w.app.listOrganizations({ session, cursor: "bm90LWEtY3Vyc29y" })),
        ).resolves.toBe("staff_function_bad_cursor");
      });

      /** @scenario "The server lists the functions an agent may ask for" */
      it("lists every function with its scope and input schema to a requester key", async () => {
        const w = world();
        const agent = await w.enrol();

        const listed = await w.app.listFunctions({ session: agent.session });

        expect(listed.total).toBe(listed.items.length);
        expect(listed.items.find((fn) => fn.name === "org.trace_presence")).toMatchObject({
          scope: "org",
          personal: false,
          inputSchema: { type: "object", required: ["projectId", "traceId"] },
        });
      });
    });

    describe("when a requester withdraws a request", () => {
      /** @scenario "The requester withdraws a request it no longer needs" */
      it("revokes an undecided request so it cannot be approved, and only for its requester", async () => {
        const w = world();
        const { agent, requestId } = await pending(w, ["org:content"]);
        const other = await w.enrol({ name: "second agent" });

        await expect(
          codeOf(w.app.withdrawRequest({ session: other.session, requestId })),
        ).resolves.toBe("not_found");
        await expect(w.app.withdrawRequest({ session: agent.session, requestId })).resolves.toEqual(
          {
            withdrawn: true,
          },
        );
        await expect(
          w.app.getRequestStatus({ session: agent.session, requestId }),
        ).resolves.toMatchObject({ status: "revoked" });
        await expect(
          codeOf(
            w.approve({
              choice: { requestId, spendApproved: false, typedOrganizationName: ACME.name },
            }),
          ),
        ).resolves.toBe("request_not_pending");
      });

      /** @scenario "A request that was decided cannot be withdrawn" */
      it("refuses to withdraw an approved request", async () => {
        const w = world();
        const { agent, requestId } = await pending(w, ["org:content"]);
        await w.approve({
          choice: { requestId, spendApproved: false, typedOrganizationName: ACME.name },
        });

        await expect(
          codeOf(w.app.withdrawRequest({ session: agent.session, requestId })),
        ).resolves.toBe("request_not_pending");
      });
    });
  });
}

scenarios({ name: "memory", repositories: () => MemoryStaffAccessRepositories.create() });

describe("given a trail store that refuses writes", () => {
  /** @scenario "A failed trail write refuses the request" */
  it("refuses the request with 503 staff_access_audit_unavailable", async () => {
    const repositories = MemoryStaffAccessRepositories.create();
    const w = staffAccessWorld({ repositories });
    const agent = await w.enrol();
    const { requestId } = await w.app.createRequest({
      session: agent.session,
      body: requestBody({ scopes: ["org:content"] }),
    });
    await w.approve({
      choice: { requestId, spendApproved: false, typedOrganizationName: ACME.name },
    });
    await w.app.redeem({ session: agent.session, requestId, codeVerifier: VERIFIER });
    (repositories.events as MemoryStaffAccessEventRepository).refuseWrites = true;

    const refused = await w.app.staffAccessGate
      .admit(gateRequest({ apiKeyId: w.state.minted[0]?.apiKeyId ?? "" }))
      .catch((error: { code: string; httpStatus: number }) => error);
    expect(refused).toMatchObject({ code: "staff_access_audit_unavailable", httpStatus: 503 });
  });
});

describe("given a customer audit log that refuses the approval row", () => {
  /** @scenario "An approval the customer audit log did not take is ended" */
  it("refuses the approval with 503 and the agent can never redeem it", async () => {
    const w = staffAccessWorld({ repositories: MemoryStaffAccessRepositories.create() });
    const agent = await w.enrol();
    const { requestId } = await w.app.createRequest({
      session: agent.session,
      body: requestBody({ scopes: ["org:content"] }),
    });
    w.state.auditRefused = true;

    const refused = await codeOf(
      w.approve({ choice: { requestId, spendApproved: false, typedOrganizationName: ACME.name } }),
    );
    const redeem = await codeOf(
      w.app.redeem({ session: agent.session, requestId, codeVerifier: VERIFIER }),
    );

    expect(refused).toBe("staff_access_audit_unavailable");
    expect(redeem).toBe("request_not_approved");
    expect(w.state.minted).toEqual([]);
  });
});

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("staff-access-test"),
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
});
