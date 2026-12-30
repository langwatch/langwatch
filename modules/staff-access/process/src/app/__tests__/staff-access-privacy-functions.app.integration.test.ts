/**
 * The PII model scope ops functions end to end through the module: request, passkey approval,
 * redeem, call. Data privacy is a stand-in that holds each organization's one project at Strict.
 * @see modules/staff-access/specs/staff-access-functions-privacy.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import {
  ACME,
  codeOf,
  GLOBEX,
  OLIVIA,
  redeemedSession,
  requestBody,
  staffAccessWorld,
  VERIFIER,
} from "./support/staff-access-world.ts";

type World = ReturnType<typeof staffAccessWorld>;

const ACME_PROJECT = `${ACME.id}_project`;
const SET = "privacy.set_pii_model_scope";
const READ = "privacy.pii_model_scope";
const ESTIMATES = "privacy.pii_read_around_estimates";
const KEEP_FREE = "privacy.set_pii_model_kept_free";
const CHECK_TERMS = "privacy.set_pii_check_terms";

function world(): World {
  return staffAccessWorld({ repositories: MemoryStaffAccessRepositories.create() });
}

async function caller({
  w,
  scopes,
  name,
}: {
  w: World;
  scopes: Parameters<typeof requestBody>[0]["scopes"];
  name: typeof SET | typeof READ | typeof KEEP_FREE | typeof CHECK_TERMS | typeof ESTIMATES;
}) {
  const session = await redeemedSession({
    world: w,
    scopes,
    functions: [name],
    typedOrganizationName: ACME.name,
  });
  const call = (input: unknown) => w.app.callFunction({ session, name, input });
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

const SCOPE_INPUT = {
  projectId: ACME_PROJECT,
  scopeType: "ORGANIZATION",
  fields: ["user_name", "counterparty"],
  skipCategories: ["system"],
} as const;

describe("the PII model scope ops functions", () => {
  describe("given a redeemed org:metadata session on ACME naming privacy.pii_model_scope", () => {
    /** @scenario "privacy.pii_model_scope answers each project's model scope and the rule that sets it" */
    it("asks data privacy for ACME's projects only and answers each scope", async () => {
      const w = world();
      const call = await caller({ w, scopes: ["org:metadata"], name: READ });

      const all = await call({});
      const one = await call({ projectId: ACME_PROJECT });

      const scope = {
        projectId: ACME_PROJECT,
        level: "strict",
        fields: [],
        skipCategories: [],
        setAt: "ORGANIZATION",
        personalOnly: false,
      };
      expect(all.output).toEqual({ items: [scope], total: 1, truncated: false, nextCursor: null });
      expect(one.output).toEqual(all.output);
      expect(w.state.privacy.reads).toEqual([
        { organizationId: ACME.id, projectId: ACME_PROJECT },
        { organizationId: ACME.id, projectId: ACME_PROJECT },
      ]);
      expect(writesOf(w)).toEqual([]);
    });

    /** @scenario "privacy.pii_model_scope refuses a project of another organization whatever the cursor" */
    it("answers project_not_found for a Globex project even with a cursor past it", async () => {
      const w = world();
      const call = await caller({ w, scopes: ["org:metadata"], name: READ });
      const projectId = `${GLOBEX.id}_project`;
      const cursor = Buffer.from(JSON.stringify({ f: READ, k: projectId })).toString("base64url");

      await expect(codeOf(call({ projectId, cursor }))).resolves.toBe("project_not_found");
    });
  });

  describe("given a redeemed org:metadata session on ACME naming the estimates", () => {
    /** @scenario "privacy.pii_read_around_estimates answers a project's counted days as numbers" */
    it("answers the days of an ACME project, and refuses one of Globex", async () => {
      const w = world();
      const call = await caller({ w, scopes: ["org:metadata"], name: ESTIMATES });

      const { output } = await call({ projectId: ACME_PROJECT, days: 7 });
      expect(output).toEqual({
        items: ["2026-12-21", "2026-12-22"].map((day) =>
          expect.objectContaining({ day, windows: 7, characters: 50_000 }),
        ),
        total: 2,
        truncated: false,
        nextCursor: null,
      });
      const asked = { projectId: ACME_PROJECT, days: 7, limit: 1 };
      const first = await call(asked);
      expect(first.output).toMatchObject({ items: [{ day: "2026-12-21" }], truncated: true });
      const { nextCursor: cursor } = first.output as { nextCursor: string };
      const second = await call({ ...asked, cursor });
      expect(second.output).toMatchObject({ items: [{ day: "2026-12-22" }], truncated: false });
      const other = call({ projectId: `${GLOBEX.id}_project`, days: 7 });
      await expect(codeOf(other)).resolves.toBe("project_not_found");
      await expect(codeOf(call({ projectId: ACME_PROJECT, days: 31 }))).resolves.toBe(
        "staff_function_bad_input",
      );
    });
  });

  describe("given a redeemed org:support session on ACME naming privacy.set_pii_model_scope", () => {
    /** @scenario "privacy.set_pii_model_scope sets, keeps and takes away the patterns" */
    it("passes the patterns on as given: set, left out or null", async () => {
      const w = world();
      const call = await caller({ w, scopes: ["org:support"], name: SET });
      const readAround = {
        mode: "count",
        patterns: [
          { named: "sign_off" },
          { pattern: "Contact:", unit: "characters", before: 0, after: 60 },
        ],
      };

      const answered = await call({ ...SCOPE_INPUT, readAround });
      await call(SCOPE_INPUT);
      await call({ ...SCOPE_INPUT, readAround: null });

      expect(answered.output).toMatchObject({ readAround });
      expect(w.state.privacy.writes.map((write) => write.readAround)).toEqual([
        readAround,
        undefined,
        null,
      ]);
      const unknownMode = call({ ...SCOPE_INPUT, readAround: { ...readAround, mode: "compare" } });
      await expect(codeOf(unknownMode)).resolves.toBe("staff_function_bad_input");
    });

    /** @scenario "privacy.set_pii_model_scope writes the scope through data privacy after the audit row" */
    it("writes the scope for ACME's project after the audit row and answers the scope", async () => {
      const w = world();
      const call = await caller({ w, scopes: ["org:support"], name: SET });

      const answered = await call(SCOPE_INPUT);

      expect(answered.output).toEqual({
        projectId: ACME_PROJECT,
        level: "strict",
        fields: ["user_name", "counterparty"],
        skipCategories: ["system"],
        setAt: "ORGANIZATION",
        personalOnly: false,
      });
      const [asked] = w.state.privacy.writes;
      expect(w.state.privacy.writes).toEqual([
        {
          organizationId: ACME.id,
          ...SCOPE_INPUT,
          personalOnly: false,
          auditRowsBefore: asked?.auditRowsBefore,
        },
      ]);
      const writes = writesOf(w);
      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatchObject({
        userId: OLIVIA,
        actorUserId: OLIVIA,
        targetKind: "staffAccess",
        metadata: {
          functionName: SET,
          operation: "staffAccess.callFunction",
          approvedBy: { id: OLIVIA },
          reason: expect.any(String),
        },
      });
      expect(w.state.audit.indexOf(writes[0]!)).toBeLessThan(asked?.auditRowsBefore ?? 0);
    });

    /** @scenario "privacy.set_pii_model_scope passes on the refusal for a project of another organization" */
    it("answers project_not_found for a Globex project and trails the refusal", async () => {
      const w = world();
      const call = await caller({ w, scopes: ["org:support"], name: SET });

      await expect(
        codeOf(call({ ...SCOPE_INPUT, projectId: `${GLOBEX.id}_project` })),
      ).resolves.toBe("project_not_found");
      expect((await call.trail()).at(-1)).toMatchObject({
        functionName: SET,
        status: 404,
        errorCode: "project_not_found",
      });
      expect(w.state.privacy.scopes.size).toBe(0);
    });

    /** @scenario "privacy.set_pii_model_scope passes on the refusal for a rule below Strict" */
    it("answers data_privacy_pii_model_scope_needs_strict for a rule that is not Strict", async () => {
      const w = world();
      const call = await caller({ w, scopes: ["org:support"], name: SET });

      await expect(codeOf(call({ ...SCOPE_INPUT, scopeType: "TEAM" }))).resolves.toBe(
        "data_privacy_pii_model_scope_needs_strict",
      );
      expect((await call.trail()).at(-1)).toMatchObject({ status: 422 });
    });

    /** @scenario "privacy.set_pii_model_scope refuses bad field names before anything is written" */
    it("refuses a blank field, an unknown category, a department or an extra field", async () => {
      const w = world();
      const call = await caller({ w, scopes: ["org:support"], name: SET });

      for (const input of [
        { ...SCOPE_INPUT, fields: ["  "] },
        { ...SCOPE_INPUT, skipCategories: ["memory"] },
        { ...SCOPE_INPUT, scopeType: "DEPARTMENT" },
        { ...SCOPE_INPUT, level: "strict" },
        { ...SCOPE_INPUT, projectId: undefined },
      ]) {
        await expect(codeOf(call(input)), JSON.stringify(input)).resolves.toBe(
          "staff_function_bad_input",
        );
      }
      expect(w.state.privacy.writes).toEqual([]);
      expect(writesOf(w)).toEqual([]);
    });

    /** @scenario "privacy.set_pii_model_scope writes nothing when the audit row cannot be written" */
    it("refuses with staff_access_audit_unavailable and asks data privacy nothing", async () => {
      const w = world();
      const call = await caller({ w, scopes: ["org:support"], name: SET });
      w.state.auditRefusedFor = { organizationId: ACME.id, action: "staffAccess.write" };

      await expect(codeOf(call(SCOPE_INPUT))).resolves.toBe("staff_access_audit_unavailable");
      expect(w.state.privacy.writes).toEqual([]);
    });
  });

  describe("given a redeemed org:support session on ACME naming privacy.set_pii_model_kept_free", () => {
    /** @scenario "privacy.set_pii_model_kept_free marks the approved organization after the audit row" */
    it("marks ACME after the audit row and answers the mark", async () => {
      const w = world();
      const call = await caller({ w, scopes: ["org:support"], name: KEEP_FREE });

      const answered = await call({ keptFree: true });

      expect(answered.output).toEqual({ keptFree: true, onFreeList: true });
      const [asked] = w.state.privacy.keptFree;
      expect(w.state.privacy.keptFree).toEqual([
        { organizationId: ACME.id, keptFree: true, auditRowsBefore: asked?.auditRowsBefore },
      ]);
      const [write] = writesOf(w);
      expect(write).toMatchObject({
        userId: OLIVIA,
        metadata: { functionName: KEEP_FREE, reason: expect.any(String) },
      });
      expect(w.state.audit.indexOf(write!)).toBeLessThan(asked?.auditRowsBefore ?? 0);
    });

    /** @scenario "privacy.set_pii_model_kept_free takes no organization of its own" */
    it("refuses an input that names an organization or no mark", async () => {
      const w = world();
      const call = await caller({ w, scopes: ["org:support"], name: KEEP_FREE });

      for (const input of [{}, { keptFree: true, organizationId: GLOBEX.id }]) {
        await expect(codeOf(call(input)), JSON.stringify(input)).resolves.toBe(
          "staff_function_bad_input",
        );
      }
      expect(w.state.privacy.keptFree).toEqual([]);
    });
  });

  describe("given a redeemed org:support session on ACME naming privacy.set_pii_check_terms", () => {
    /** @scenario "privacy.set_pii_check_terms sets the approved organization's monthly maximum after the audit row" */
    it("sets each of the three on ACME after the audit row and answers the terms", async () => {
      const w = world();
      const call = await caller({ w, scopes: ["org:support"], name: CHECK_TERMS });

      const keptFree = await call({ kind: "kept_free", monthlyMaximumUsd: 2.35 });
      const [write] = writesOf(w);
      const maximum = await call({ kind: "maximum", monthlyMaximumUsd: 500 });
      const none = await call({ kind: "none" });

      expect(keptFree.output).toEqual({
        terms: "kept_free",
        chargedBy: null,
        chargedSince: null,
        monthlyMaximumNanoUsd: 2_350_000_000,
        usedNanoUsd: 2_400_000_000,
        pausedUntil: "2027-01-01T00:00:00.000Z",
      });
      expect(maximum.output).toMatchObject({
        monthlyMaximumNanoUsd: 500_000_000_000,
        pausedUntil: null,
      });
      expect(none.output).toMatchObject({ monthlyMaximumNanoUsd: 100_000_000_000 });
      const asked = w.state.privacy.checkTerms;
      const auditRowsBefore = expect.any(Number);
      expect(asked).toEqual([
        { organizationId: ACME.id, kind: "kept_free", monthlyMaximumUsd: 2.35, auditRowsBefore },
        { organizationId: ACME.id, kind: "maximum", monthlyMaximumUsd: 500, auditRowsBefore },
        { organizationId: ACME.id, kind: "none", auditRowsBefore },
      ]);
      expect(write).toMatchObject({
        userId: OLIVIA,
        metadata: { functionName: CHECK_TERMS, reason: expect.any(String) },
      });
      expect(w.state.audit.indexOf(write!)).toBeLessThan(asked[0]?.auditRowsBefore ?? 0);
    });

    /** @scenario "privacy.set_pii_check_terms charges the approved organization, with or without an amount" */
    it("charges ACME after the audit row and answers since when and by whom", async () => {
      const w = world();
      const call = await caller({ w, scopes: ["org:support"], name: CHECK_TERMS });

      const charged = await call({ kind: "charged" });
      const [write] = writesOf(w);
      const upTo = await call({ kind: "charged", monthlyMaximumUsd: 25 });

      expect(charged.output).toEqual({
        terms: "charged",
        chargedBy: "staff",
        chargedSince: "2026-12-27T06:30:00.000Z",
        monthlyMaximumNanoUsd: 100_000_000_000,
        usedNanoUsd: 2_400_000_000,
        pausedUntil: null,
      });
      expect(upTo.output).toMatchObject({ monthlyMaximumNanoUsd: 25_000_000_000 });
      const asked = w.state.privacy.checkTerms;
      const auditRowsBefore = expect.any(Number);
      expect(asked).toEqual([
        { organizationId: ACME.id, kind: "charged", auditRowsBefore },
        { organizationId: ACME.id, kind: "charged", monthlyMaximumUsd: 25, auditRowsBefore },
      ]);
      expect(write).toMatchObject({
        userId: OLIVIA,
        metadata: { functionName: CHECK_TERMS, reason: expect.any(String) },
      });
      expect(w.state.audit.indexOf(write!)).toBeLessThan(asked[0]?.auditRowsBefore ?? 0);
    });

    /** @scenario "privacy.set_pii_check_terms refuses an amount that does not go with the kind" */
    it("refuses an amount missing, zero or beside none, and an organization", async () => {
      const w = world();
      const call = await caller({ w, scopes: ["org:support"], name: CHECK_TERMS });

      for (const input of [
        {},
        { kind: "kept_free" },
        { kind: "maximum", monthlyMaximumUsd: 0 },
        { kind: "charged", monthlyMaximumUsd: 0 },
        { kind: "none", monthlyMaximumUsd: 5 },
        { kind: "none", organizationId: GLOBEX.id },
      ]) {
        await expect(codeOf(call(input)), JSON.stringify(input)).resolves.toBe(
          "staff_function_bad_input",
        );
      }
      expect(w.state.privacy.checkTerms).toEqual([]);
    });
  });

  describe("given a request that does not hold org:support", () => {
    /** @scenario "privacy.set_pii_model_scope is reached only by an org:support approval" */
    it("refuses an org:metadata or org:content request naming it", async () => {
      const w = world();
      const agent = await w.enrol();

      for (const scopes of [["org:metadata"], ["org:content"]] as const) {
        await expect(
          codeOf(
            w.app.createRequest({
              session: agent.session,
              body: requestBody({ scopes: [...scopes], functions: [SET] }),
            }),
          ),
        ).resolves.toBe("staff_function_scope_mismatch");
      }
    });
  });

  describe("given an org:support request Olivia has not approved", () => {
    /** @scenario "privacy.set_pii_model_scope cannot run on a request nobody approved" */
    it("refuses to redeem it and asks data privacy nothing", async () => {
      const w = world();
      const agent = await w.enrol();
      const { requestId } = await w.app.createRequest({
        session: agent.session,
        body: requestBody({ scopes: ["org:support"], functions: [SET] }),
      });

      await expect(
        codeOf(w.app.redeem({ session: agent.session, requestId, codeVerifier: VERIFIER })),
      ).resolves.toBe("request_not_approved");
      expect(w.state.privacy.writes).toEqual([]);
    });
  });
});
