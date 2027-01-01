/**
 * The `/api/staff-access` family mounted on a REST runtime behind the module's own door, over
 * the memory twins: what the CLI sends, answered as the CLI reads it.
 * @see modules/staff-access/specs/staff-access-approval.feature
 */
import { ClientAddress } from "@langwatch/api/policy";
import { canonicalErrorResponse, createRestRuntime } from "@langwatch/api/rest";
import { STAFF_ACCESS_OPS_TOKEN_PREFIX } from "@langwatch/staff-access-contract";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it, vi } from "vitest";

import {
  ACME,
  AGENT_IP,
  GLOBEX,
  requestBody,
  staffAccessWorld,
  type StaffAccessWorld,
  VERIFIER,
} from "../../app/__tests__/support/staff-access-world.ts";
import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import { parseToken } from "../../rules/staff-access.rules.ts";
import { staffAccessRest } from "../staff-access.rest.ts";

function mount() {
  const w = staffAccessWorld({ repositories: MemoryStaffAccessRepositories.create() });
  const runtime = createRestRuntime({
    authorization: restTestAuthorization(),
    audit: { record: () => {} },
    identity: w.app.staffAccessDoor,
    doors: { staff_access: w.app.staffAccessDoor },
  });
  const hono = runtime.mount(staffAccessRest.router(), {
    app: () => w.app,
    onError: canonicalErrorResponse,
  });
  const send = async ({
    method = "GET",
    path,
    bearer,
    body,
    ip = AGENT_IP,
  }: {
    method?: string;
    path: string;
    bearer: string;
    body?: unknown;
    ip?: string;
  }) => {
    const request = new Request(`https://app.langwatch.test${path}`, {
      method,
      headers: {
        authorization: `Bearer ${bearer}`,
        "content-type": "application/json",
        "user-agent": "langwatch-cli",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    ClientAddress.fromTrustedProxies({}).handle({ request, socketAddress: ip });
    const response = await hono.fetch(request);
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  return { w, send };
}

describe("given the staff access REST family", () => {
  describe("when an agent walks a request from asking to reading usage", () => {
    it("answers the CLI's wire at each step", async () => {
      const { w, send } = mount();
      const agent = await w.enrol();

      const created = await send({
        method: "POST",
        path: "/api/staff-access/requests",
        bearer: agent.requesterKey,
        body: requestBody({ scopes: ["ops:read", "org:content"] }),
      });
      expect(created).toMatchObject({ status: 200, body: { requestId: expect.any(String) } });
      const requestId = String(created.body.requestId);

      await expect(
        send({ path: `/api/staff-access/requests/${requestId}`, bearer: agent.requesterKey }),
      ).resolves.toMatchObject({ status: 200, body: { status: "pending" } });

      await w.approve({
        choice: { requestId, spendApproved: false, typedOrganizationName: ACME.name },
      });
      const redeemed = await send({
        method: "POST",
        path: `/api/staff-access/requests/${requestId}/redeem`,
        bearer: agent.requesterKey,
        body: { codeVerifier: VERIFIER },
      });
      expect(redeemed).toMatchObject({
        status: 200,
        body: { apiKey: expect.any(String), opsToken: expect.stringMatching(/^lwsa_/) },
      });
      const opsToken = String(redeemed.body.opsToken);

      await expect(
        send({ path: "/api/staff-access/ops/organizations?query=acm", bearer: opsToken }),
      ).resolves.toMatchObject({ status: 200, body: { items: [{ slug: "acme" }], total: 1 } });
      await expect(
        send({ path: `/api/staff-access/ops/organizations/${ACME.slug}/usage`, bearer: opsToken }),
      ).resolves.toMatchObject({ status: 200, body: { organization: { id: ACME.id } } });
      await expect(
        send({ path: "/api/staff-access/ops/queues", bearer: opsToken }),
      ).resolves.toMatchObject({ status: 200, body: { queues: [{ name: "events" }] } });

      await expect(
        send({
          method: "POST",
          path: `/api/staff-access/requests/${requestId}/end`,
          bearer: agent.requesterKey,
          body: {},
        }),
      ).resolves.toMatchObject({ status: 200, body: { ended: true } });
    });
  });

  describe("when an agent copies ACME into Globex over the wire", () => {
    /** @scenario "The source ops token never shows in an answer, a trail row or an audit row" */
    it("answers the copy and never echoes the source token", async () => {
      const { w, send } = mount();
      const agent = await w.enrol();
      const side = async (organization: typeof ACME, other: typeof ACME, scope: string) => {
        const created = await send({
          method: "POST",
          path: "/api/staff-access/requests",
          bearer: agent.requesterKey,
          body: requestBody({
            scopes: [scope as "copy:source" | "copy:target"],
            organization: organization.slug,
            counterpartOrganization: other.slug,
          }),
        });
        const requestId = String(created.body.requestId);
        await w.approve({
          choice: { requestId, spendApproved: false, typedOrganizationName: organization.name },
        });
        const redeemed = await send({
          method: "POST",
          path: `/api/staff-access/requests/${requestId}/redeem`,
          bearer: agent.requesterKey,
          body: { codeVerifier: VERIFIER },
        });
        expect(redeemed.body.apiKey).toBeUndefined();
        return String(redeemed.body.opsToken);
      };
      const sourceToken = await side(ACME, GLOBEX, "copy:source");
      const targetToken = await side(GLOBEX, ACME, "copy:target");

      const dryRun = await send({
        method: "POST",
        path: "/api/staff-access/ops/copies",
        bearer: targetToken,
        body: { sourceOpsToken: sourceToken, dryRun: true },
      });
      const malformed = await send({
        method: "POST",
        path: "/api/staff-access/ops/copies",
        bearer: targetToken,
        body: { sourceOpsToken: sourceToken, dryRun: "yes" },
      });
      const unknown = await send({
        method: "POST",
        path: "/api/staff-access/ops/copies",
        bearer: targetToken,
        body: { sourceOpsToken: `${sourceToken}x` },
      });

      expect(dryRun).toMatchObject({ status: 200, body: { dryRun: true, stoppedBecause: null } });
      expect(malformed.status).toBeGreaterThanOrEqual(400);
      expect(unknown).toMatchObject({ status: 401, body: { code: "staff_copy_source_invalid" } });
      const trail = await Promise.all(
        (await w.app.overview(w.operator("user_olivia"))).sessions.map((session) =>
          w.repositories.events.findByRequest({ requestId: session.requestId }),
        ),
      );
      const written = JSON.stringify([dryRun, malformed, unknown, trail, w.state.audit]);
      const secret = parseToken({
        token: sourceToken,
        prefix: STAFF_ACCESS_OPS_TOKEN_PREFIX,
      })?.secret;
      expect(secret?.length).toBeGreaterThanOrEqual(20);
      expect(written).not.toContain(sourceToken);
      expect(written).not.toContain(secret);
    });
  });

  describe("when an agent suspends an account over the wire", () => {
    const suspendRequest = (send: ReturnType<typeof mount>["send"], bearer: string) =>
      send({
        method: "POST",
        path: "/api/staff-access/requests",
        bearer,
        body: requestBody({
          scopes: ["account:suspend"],
          subjectUserIds: ["user_sam"],
          reason: "suspend an abusive account",
        }),
      });

    /** @scenario "A key that is no staff key never reaches the suspension route" */
    it("refuses an organization API key, a requester key and an ops:read token", async () => {
      const { w, send } = mount();
      const agent = await w.enrol();
      const read = await send({
        method: "POST",
        path: "/api/staff-access/requests",
        bearer: agent.requesterKey,
        body: requestBody({ scopes: ["ops:read"] }),
      });
      const readId = String(read.body.requestId);
      await w.approve({ choice: { requestId: readId, spendApproved: false } });
      const readToken = await send({
        method: "POST",
        path: `/api/staff-access/requests/${readId}/redeem`,
        bearer: agent.requesterKey,
        body: { codeVerifier: VERIFIER },
      });
      const call = (bearer: string) =>
        send({
          method: "POST",
          path: "/api/staff-access/ops/suspensions",
          bearer,
          body: { userIds: ["user_sam"] },
        });

      const answers = await Promise.all([
        call("sk-lw-organizationkey0000000000000000"),
        call(agent.requesterKey),
        call(String(readToken.body.opsToken)),
      ]);

      // The route is hidden from every bearer but an approved suspend session's ops token.
      expect(answers.map((answer) => answer.status)).toEqual([404, 404, 404]);
      await expect(w.suspensions()).resolves.toEqual([]);
    });

    /** @scenario "An approved agent suspends the person the passkey signed" */
    it("answers the suspension to the approved session's ops token", async () => {
      const { w, send } = mount();
      const agent = await w.enrol();
      const created = await suspendRequest(send, agent.requesterKey);
      const requestId = String(created.body.requestId);
      await w.approve({
        choice: {
          requestId,
          spendApproved: false,
          typedAccountEmail: "user_sam@langwatch.test",
        },
      });
      const redeemed = await send({
        method: "POST",
        path: `/api/staff-access/requests/${requestId}/redeem`,
        bearer: agent.requesterKey,
        body: { codeVerifier: VERIFIER },
      });

      const answer = await send({
        method: "POST",
        path: "/api/staff-access/ops/suspensions",
        bearer: String(redeemed.body.opsToken),
        body: { userIds: ["user_sam"] },
      });

      expect(answer).toMatchObject({
        status: 200,
        body: {
          outcomes: [
            {
              userId: "user_sam",
              outcome: "suspended",
              result: { suspension: { status: "active" } },
            },
          ],
        },
      });
      await expect(w.suspensions()).resolves.toHaveLength(1);
    });
  });

  describe("when an ops token is refused", () => {
    const rowsOf = async ({ w, requestId }: { w: StaffAccessWorld; requestId: string }) =>
      (await w.repositories.events.findByRequest({ requestId })).map(({ status, errorCode }) => [
        status,
        errorCode,
      ]);
    const redeemedToken = async ({
      w,
      send,
      agent,
      scopes,
      functions = ["org.snapshot"],
    }: {
      w: ReturnType<typeof mount>["w"];
      send: ReturnType<typeof mount>["send"];
      agent: { requesterKey: string };
      scopes: ("ops:read" | "org:metadata")[];
      functions?: string[];
    }) => {
      const created = await send({
        method: "POST",
        path: "/api/staff-access/requests",
        bearer: agent.requesterKey,
        body: requestBody({ scopes, functions }),
      });
      const requestId = String(created.body.requestId);
      await w.approve({ choice: { requestId, spendApproved: false } });
      const redeemed = await send({
        method: "POST",
        path: `/api/staff-access/requests/${requestId}/redeem`,
        bearer: agent.requesterKey,
        body: { codeVerifier: VERIFIER },
      });
      return { requestId, token: String(redeemed.body.opsToken) };
    };

    /** @scenario "Every refused ops token call leaves exactly one trail row" */
    it("writes one row per refusal, with the status and code it answered", async () => {
      const { w, send } = mount();
      const agent = await w.enrol();
      const { requestId, token } = await redeemedToken({
        w,
        send,
        agent,
        scopes: ["ops:read", "org:metadata"],
      });
      const call = (name: string, body: unknown = { input: {} }, ip?: string) =>
        send({
          method: "POST",
          path: `/api/staff-access/functions/${name}`,
          bearer: token,
          body,
          ...(ip ? { ip } : {}),
        });

      const answers = [
        await call("org.snapshot"),
        await call("org.api_keys"),
        await call("ORG.SNAPSHOT"),
        await call("__proto__"),
        await call(`org.${"x".repeat(64)}`),
        await call("org.snapshot", { input: { nope: 1 } }),
        await call("org.snapshot", { projectId: "p" }),
        await send({ path: `/api/staff-access/requests/${requestId}`, bearer: token }),
        await call("org.snapshot", { input: {} }, "198.51.100.9"),
        await send({
          path: "/api/staff-access/ops/organizations?cursor=bm90LWEtY3Vyc29y",
          bearer: token,
        }),
      ];

      const trail = await w.repositories.events.findByRequest({ requestId });
      const answered = answers.map(({ status, body }) => [
        status,
        status === 200 ? null : (body.code ?? null),
      ]);
      expect(answered.slice(1).every(([status]) => Number(status) >= 400)).toBe(true);
      expect(trail).toHaveLength(answers.length);
      expect(
        trail
          .toSorted((a, b) => a.at.epochMilliseconds - b.at.epochMilliseconds)
          .map(({ status, errorCode }) => [status, errorCode]),
      ).toEqual(answered);
    });

    /** @scenario "Every refused ops token call leaves exactly one trail row" */
    it("writes one row when an ops route its scopes do not reach answers hidden", async () => {
      const { w, send } = mount();
      const agent = await w.enrol();
      const { requestId, token } = await redeemedToken({
        w,
        send,
        agent,
        scopes: ["org:metadata"],
      });

      const answer = await send({ path: "/api/staff-access/ops/organizations", bearer: token });

      expect(answer.status).toBe(404);
      await expect(w.repositories.events.findByRequest({ requestId })).resolves.toMatchObject([
        { status: 404, errorCode: answer.body.code, path: "/api/staff-access/ops/organizations" },
      ]);
    });

    describe("when the call fails after writing its own trail row", () => {
      /** @scenario "A function read, a copy or a suspension refused after its trail row leaves that one row" */
      it("leaves one row for a function read its peer refused", async () => {
        const { w, send } = mount();
        const agent = await w.enrol();
        const { requestId, token } = await redeemedToken({
          w,
          send,
          agent,
          scopes: ["org:metadata"],
          functions: ["org.langy_turn"],
        });

        const answer = await send({
          method: "POST",
          path: "/api/staff-access/functions/org.langy_turn",
          bearer: token,
          body: { input: { projectId: `${ACME.id}_project`, conversationId: "conv_nope" } },
        });

        expect(answer).toMatchObject({ status: 404, body: { code: "staff_function_not_found" } });
        await expect(rowsOf({ w, requestId })).resolves.toEqual([
          [404, "staff_function_not_found"],
        ]);
      });

      /** @scenario "A function read, a copy or a suspension refused after its trail row leaves that one row" */
      it("names the store a log read is missing, and leaves one row", async () => {
        const { w, send } = mount();
        const agent = await w.enrol();
        const { requestId, token } = await redeemedToken({
          w,
          send,
          agent,
          scopes: ["ops:read"],
          functions: ["platform.logs"],
        });

        const answer = await send({
          method: "POST",
          path: "/api/staff-access/functions/platform.logs",
          bearer: token,
          body: { input: { log: "handoff_kept_for_redrive", since: "2026-11-02T07:30:00Z" } },
        });

        const code = "staff_observability_not_configured";
        expect(answer).toMatchObject({ status: 503, body: { code, meta: { store: "logs" } } });
        await expect(rowsOf({ w, requestId })).resolves.toEqual([[503, code]]);
      });

      /** @scenario "A function read, a copy or a suspension refused after its trail row leaves that one row" */
      it("leaves one row on each side for a copy whose audit row failed", async () => {
        const { w, send } = mount();
        const agent = await w.enrol();
        const side = async (organization: typeof ACME, other: typeof ACME, scope: string) => {
          const created = await send({
            method: "POST",
            path: "/api/staff-access/requests",
            bearer: agent.requesterKey,
            body: requestBody({
              scopes: [scope as "copy:source" | "copy:target"],
              organization: organization.slug,
              counterpartOrganization: other.slug,
            }),
          });
          const requestId = String(created.body.requestId);
          await w.approve({
            choice: { requestId, spendApproved: false, typedOrganizationName: organization.name },
          });
          const redeemed = await send({
            method: "POST",
            path: `/api/staff-access/requests/${requestId}/redeem`,
            bearer: agent.requesterKey,
            body: { codeVerifier: VERIFIER },
          });
          return { requestId, token: String(redeemed.body.opsToken) };
        };
        const source = await side(ACME, GLOBEX, "copy:source");
        const target = await side(GLOBEX, ACME, "copy:target");
        w.state.auditRefused = true;

        const answer = await send({
          method: "POST",
          path: "/api/staff-access/ops/copies",
          bearer: target.token,
          body: { sourceOpsToken: source.token, dryRun: true },
        });

        // A platform-fault 5xx answers a masked body; the row keeps the error's own code.
        expect(answer).toMatchObject({ status: 503, body: { code: "internal_error" } });
        const written = [503, "staff_access_audit_unavailable"];
        await expect(rowsOf({ w, requestId: source.requestId })).resolves.toEqual([written]);
        await expect(rowsOf({ w, requestId: target.requestId })).resolves.toEqual([written]);
      });

      /** @scenario "A function read, a copy or a suspension refused after its trail row leaves that one row" */
      it("leaves one row for a suspension the account store failed", async () => {
        const { w, send } = mount();
        const agent = await w.enrol();
        const created = await send({
          method: "POST",
          path: "/api/staff-access/requests",
          bearer: agent.requesterKey,
          body: requestBody({
            scopes: ["account:suspend"],
            subjectUserIds: ["user_sam"],
            reason: "suspend an abusive account",
          }),
        });
        const requestId = String(created.body.requestId);
        await w.approve({
          choice: {
            requestId,
            spendApproved: false,
            typedAccountEmail: "user_sam@langwatch.test",
          },
        });
        const redeemed = await send({
          method: "POST",
          path: `/api/staff-access/requests/${requestId}/redeem`,
          bearer: agent.requesterKey,
          body: { codeVerifier: VERIFIER },
        });
        w.state.suspendRefused = true;

        const answer = await send({
          method: "POST",
          path: "/api/staff-access/ops/suspensions",
          bearer: String(redeemed.body.opsToken),
          body: { userIds: ["user_sam"] },
        });

        // An unhandled failure answers 500; the trail records no code for it.
        expect(answer.status).toBe(500);
        await expect(rowsOf({ w, requestId })).resolves.toEqual([[500, null]]);
      });
    });

    describe("when the trail cannot be written", () => {
      /** @scenario "A refused call whose trail row cannot be written is answered as before" */
      it("answers the refusal as before", async () => {
        const { w, send } = mount();
        const agent = await w.enrol();
        const { requestId, token } = await redeemedToken({
          w,
          send,
          agent,
          scopes: ["org:metadata"],
        });
        vi.spyOn(w.repositories.events, "create").mockRejectedValue(new Error("trail store down"));

        const answer = await send({
          method: "POST",
          path: "/api/staff-access/functions/org.api_keys",
          bearer: token,
          body: { input: {} },
        });

        expect(answer).toMatchObject({
          status: 403,
          body: { code: "staff_function_not_approved" },
        });
        await expect(rowsOf({ w, requestId })).resolves.toEqual([]);
      });
    });
  });

  describe("when the surface is off", () => {
    /** @scenario "The surface is hidden unless cloud ops and the flag are both on" */
    it("answers 404 not_found to a requester key", async () => {
      const { w, send } = mount();
      const agent = await w.enrol();
      w.state.flag = false;

      await expect(
        send({
          method: "POST",
          path: "/api/staff-access/requests",
          bearer: agent.requesterKey,
          body: requestBody({ scopes: ["ops:read"] }),
        }),
      ).resolves.toMatchObject({ status: 404, body: { code: "not_found" } });
    });
  });

  describe("when a requester key reaches for the ops allowlist", () => {
    it("refuses it as hidden", async () => {
      const { w, send } = mount();
      const agent = await w.enrol();

      const answer = await send({
        path: "/api/staff-access/ops/organizations",
        bearer: agent.requesterKey,
      });
      expect(answer.status).toBe(404);
    });
  });

  describe("when a request body is malformed", () => {
    /** @scenario "A request needs a valid shape" */
    it("refuses it and stores nothing", async () => {
      const { w, send } = mount();
      const agent = await w.enrol();

      const answer = await send({
        method: "POST",
        path: "/api/staff-access/requests",
        bearer: agent.requesterKey,
        body: { ...requestBody({ scopes: ["org:content"] }), organization: undefined },
      });
      expect(answer.status).toBeGreaterThanOrEqual(400);
      expect(answer.status).toBeLessThan(500);
      await expect(w.app.overview(w.operator("user_olivia"))).resolves.toMatchObject({
        sessions: [],
      });
    });
  });
});
