/**
 * The write ops function `digest.send_test` end to end through the module: an `org:support`
 * request naming it, passkey approval, redeem, call. The digest module is a stand-in.
 * @see modules/staff-access/specs/staff-access-functions-digest.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import {
  ACME,
  codeOf,
  DIGEST_MEMBER,
  DIGEST_STRANGER,
  OLIVIA,
  redeemedSession,
  requestBody,
  staffAccessWorld,
} from "./support/staff-access-world.ts";

type World = ReturnType<typeof staffAccessWorld>;

function world(): World {
  return staffAccessWorld({ repositories: MemoryStaffAccessRepositories.create() });
}

/** A redeemed `org:support` session on ACME that names `digest.send_test`. */
async function supportCaller(w: World) {
  const session = await redeemedSession({
    world: w,
    scopes: ["org:support"],
    functions: ["digest.send_test"],
    typedOrganizationName: ACME.name,
  });
  const call = (input: unknown) => w.app.callFunction({ session, name: "digest.send_test", input });
  const trail = () =>
    session.kind === "ops"
      ? w.repositories.events.findByRequest({ requestId: session.requestId })
      : [];
  return Object.assign(call, { trail });
}

const writesOf = (w: World) =>
  w.state.audit.filter(
    (row) => row.action === "staffAccess.write" && row.organizationId === ACME.id,
  );

describe("the digest.send_test write function", () => {
  describe("given a redeemed org:support session on ACME naming digest.send_test", () => {
    /** @scenario "digest.send_test mails test digests to a member of the approved organization" */
    it("asks the digest module for the member's tests in ACME, after the audit row", async () => {
      const w = world();
      const call = await supportCaller(w);

      const answered = await call({
        member: DIGEST_MEMBER,
        templates: ["auto", "every-row", "stats"],
      });

      expect(answered.output).toEqual({
        userId: DIGEST_MEMBER,
        tests: {
          items: [
            { template: "auto", outcome: "sent", templateId: "digest-week", reason: null },
            { template: "every-row", outcome: "sent", templateId: "digest-week", reason: null },
            { template: "stats", outcome: "sent", templateId: "digest-traces-week", reason: null },
          ],
          total: 3,
          truncated: false,
          nextCursor: null,
        },
      });
      expect(w.state.digestTests).toEqual([
        {
          organizationId: ACME.id,
          member: { userId: DIGEST_MEMBER },
          templates: ["auto", "every-row", "stats"],
          approverUserId: OLIVIA,
          auditRowsBefore: w.state.digestTests[0]?.auditRowsBefore,
        },
      ]);
      const writes = writesOf(w);
      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatchObject({
        userId: OLIVIA,
        actorUserId: OLIVIA,
        targetKind: "staffAccess",
        metadata: { functionName: "digest.send_test", operation: "staffAccess.callFunction" },
      });
      expect(w.state.audit.indexOf(writes[0]!)).toBeLessThan(
        w.state.digestTests[0]?.auditRowsBefore ?? 0,
      );
    });

    it("sends what the member would get when no template is named, by email", async () => {
      const w = world();
      const call = await supportCaller(w);

      await call({ member: " Member@ACME.test " });

      expect(w.state.digestTests.map(({ member, templates }) => ({ member, templates }))).toEqual([
        { member: { email: "member@acme.test" }, templates: ["auto"] },
      ]);
    });

    /** @scenario "digest.send_test passes on the refusal for anyone who is not a member" */
    it("answers digest_member_not_found for a person outside the organization", async () => {
      const w = world();
      const call = await supportCaller(w);

      await expect(codeOf(call({ member: DIGEST_STRANGER }))).resolves.toBe(
        "digest_member_not_found",
      );
      expect((await call.trail()).at(-1)).toMatchObject({
        functionName: "digest.send_test",
        status: 404,
        errorCode: "digest_member_not_found",
      });
    });

    /** @scenario "digest.send_test refuses an input with no member or with an address to mail" */
    it("refuses no member, or a field naming where to mail, asking the digest module nothing", async () => {
      const w = world();
      const call = await supportCaller(w);

      await expect(codeOf(call({}))).resolves.toBe("staff_function_bad_input");
      await expect(codeOf(call({ member: DIGEST_MEMBER, to: "x@evil.test" }))).resolves.toBe(
        "staff_function_bad_input",
      );
      await expect(
        codeOf(call({ member: DIGEST_MEMBER, templates: ["auto", "every-row", "stats", "auto"] })),
      ).resolves.toBe("staff_function_bad_input");
      expect(w.state.digestTests).toEqual([]);
      expect(writesOf(w)).toEqual([]);
    });

    /** @scenario "digest.send_test sends nothing when the audit row cannot be written" */
    it("refuses with staff_access_audit_unavailable and mails no one", async () => {
      const w = world();
      const call = await supportCaller(w);
      w.state.auditRefusedFor = { organizationId: ACME.id, action: "staffAccess.write" };

      await expect(codeOf(call({ member: DIGEST_MEMBER }))).resolves.toBe(
        "staff_access_audit_unavailable",
      );
      expect(w.state.digestTests).toEqual([]);
      expect((await call.trail()).at(-1)).toMatchObject({
        functionName: "digest.send_test",
        errorCode: "staff_access_audit_unavailable",
      });
    });
  });

  describe("given a request that does not hold org:support", () => {
    /** @scenario "digest.send_test is reached only by an org:support approval" */
    it("refuses an org:metadata or org:content request naming it", async () => {
      const w = world();
      const agent = await w.enrol();

      for (const scopes of [["org:metadata"], ["org:content"]] as const) {
        await expect(
          codeOf(
            w.app.createRequest({
              session: agent.session,
              body: requestBody({ scopes: [...scopes], functions: ["digest.send_test"] }),
            }),
          ),
        ).resolves.toBe("staff_function_scope_mismatch");
      }
      expect(w.state.digestTests).toEqual([]);
    });
  });
});
