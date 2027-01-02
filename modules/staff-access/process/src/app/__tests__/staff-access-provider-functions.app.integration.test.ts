/**
 * The provider ops functions through the staff access module, over the memory twins with model
 * provider and gateway as stand-ins; the gateway's own chain read is proven against Postgres in
 * modules/gateway.
 * @see modules/staff-access/specs/staff-access-functions-providers.feature
 */
import type { StaffAccessFunctionOutput } from "@langwatch/staff-access-contract";
import { describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import { budgetOf } from "./support/staff-access-provider-peers.ts";
import {
  ACME,
  GLOBEX,
  codeOf,
  redeemedSession,
  requestBody,
  staffAccessWorld,
} from "./support/staff-access-world.ts";

const PROJECT = `${ACME.id}_project`;

/** A redeemed `org:metadata` session on ACME naming `functions`, and a caller for them. */
async function sessionFor({ functions }: { functions: string[] }) {
  const w = staffAccessWorld({ repositories: MemoryStaffAccessRepositories.create() });
  const session = await redeemedSession({ world: w, scopes: ["org:metadata"], functions });
  return {
    providers: w.state.providers,
    call: (name: string, input: unknown) => w.app.callFunction({ session, name, input }),
  };
}

describe("given ACME holds model provider rows at several scopes", () => {
  describe("when the agent calls org.model_providers", () => {
    /** @scenario "org.model_providers answers every provider row at organization, team and project scope" */
    /** @scenario "org.model_providers reads only the approved organization" */
    it("answers each row's settings, scopes and key fingerprint, and only ACME's", async () => {
      const { call, providers } = await sessionFor({ functions: ["org.model_providers"] });

      const answered = await call("org.model_providers", {});

      expect(answered.output).toEqual({
        items: [
          {
            id: "mp_openai",
            provider: "openai",
            scopeType: "ORGANIZATION",
            scopeId: ACME.id,
            enabled: true,
            fallbackPriority: 1,
            createdAt: "2026-10-01T00:00:00.000Z",
            updatedAt: "2026-11-01T00:00:00.000Z",
            hasStoredKey: true,
            keyFingerprint: "1a2b3c4d",
          },
          {
            id: "mp_anthropic",
            provider: "anthropic",
            scopeType: "TEAM",
            scopeId: "team_acme",
            enabled: true,
            fallbackPriority: null,
            createdAt: "2026-10-02T00:00:00.000Z",
            updatedAt: "2026-10-02T00:00:00.000Z",
            hasStoredKey: true,
            keyFingerprint: "5e6f7a8b",
          },
          {
            id: "mp_azure",
            provider: "azure",
            scopeType: "PROJECT",
            scopeId: PROJECT,
            enabled: false,
            fallbackPriority: null,
            createdAt: "2026-10-03T00:00:00.000Z",
            updatedAt: "2026-10-03T00:00:00.000Z",
            hasStoredKey: false,
            keyFingerprint: null,
          },
        ],
        total: 3,
        truncated: false,
        nextCursor: null,
      });
      expect(providers.providerAsks).toEqual([ACME.id]);
      expect(JSON.stringify(answered.output)).not.toContain("mp_globex");
    });
  });
});

describe("given ACME's project has virtual keys on a routing policy", () => {
  describe("when the agent calls org.gateway_key_chain for one key", () => {
    /** @scenario "org.gateway_key_chain answers one key's allowlist, routing policy and dispatch chain" */
    it("answers the allowlist, policy, mode, chain and exclusions, and no secret or name", async () => {
      const { call } = await sessionFor({ functions: ["org.gateway_key_chain"] });

      const answered = await call("org.gateway_key_chain", { virtualKeyId: "vk_acme_one" });

      expect(answered.output).toEqual({
        items: [
          {
            virtualKeyId: "vk_acme_one",
            traceProjectId: PROJECT,
            status: "ACTIVE",
            purpose: "USER",
            routingMode: "POLICY",
            routingPolicyId: "rp_acme",
            providersAllowed: ["mp_anthropic", "mp_openai"],
            chain: {
              items: [
                { modelProviderId: "mp_anthropic", provider: "anthropic" },
                { modelProviderId: "mp_openai", provider: "openai" },
              ],
              total: 2,
              truncated: false,
              nextCursor: null,
            },
            routingExcluded: { items: [], total: 0, truncated: false, nextCursor: null },
            accessExcluded: {
              items: [{ modelProviderId: "mp_azure", provider: "azure" }],
              total: 1,
              truncated: false,
              nextCursor: null,
            },
          },
        ],
        total: 1,
        truncated: false,
        nextCursor: null,
      });
    });
  });

  describe("when the agent calls org.gateway_key_chain for the project", () => {
    /** @scenario "org.gateway_key_chain answers each key of one project" */
    it("answers both keys' chains as one page", async () => {
      const { call, providers } = await sessionFor({ functions: ["org.gateway_key_chain"] });

      const answered = await call("org.gateway_key_chain", { projectId: PROJECT });

      expect(answered.output).toMatchObject({
        items: [{ virtualKeyId: "vk_acme_one" }, { virtualKeyId: "vk_acme_two" }],
        total: 2,
        truncated: false,
      });
      expect(providers.chainAsks).toEqual([["vk_acme_one", "vk_acme_two"]]);
    });

    it("reads only the page it answers", async () => {
      const { call, providers } = await sessionFor({ functions: ["org.gateway_key_chain"] });

      const first = await call("org.gateway_key_chain", { projectId: PROJECT, limit: 1 });

      expect(first.output).toMatchObject({ items: [{ virtualKeyId: "vk_acme_one" }], total: 2 });
      expect(providers.chainAsks).toEqual([["vk_acme_one"]]);
    });
  });

  describe("when the agent names something outside ACME", () => {
    /** @scenario "org.gateway_key_chain refuses a key or project outside the organization" */
    it("refuses another organization's key and project as not found", async () => {
      const { call } = await sessionFor({ functions: ["org.gateway_key_chain"] });

      await expect(
        codeOf(call("org.gateway_key_chain", { virtualKeyId: "vk_globex" })),
      ).resolves.toBe("staff_function_not_found");
      await expect(
        codeOf(call("org.gateway_key_chain", { projectId: `${GLOBEX.id}_project` })),
      ).resolves.toBe("staff_function_not_found");
    });
  });

  describe("when the agent names neither, both, or a key id with a cursor", () => {
    /** @scenario "org.gateway_key_chain needs exactly one of a key id or a project id" */
    it("refuses the input", async () => {
      const { call } = await sessionFor({ functions: ["org.gateway_key_chain"] });

      await expect(codeOf(call("org.gateway_key_chain", {}))).resolves.toBe(
        "staff_function_bad_input",
      );
      await expect(
        codeOf(call("org.gateway_key_chain", { virtualKeyId: "vk_acme_one", projectId: PROJECT })),
      ).resolves.toBe("staff_function_bad_input");
      await expect(
        codeOf(
          call("org.gateway_key_chain", { virtualKeyId: "vk_acme_one", cursor: "vk_acme_one" }),
        ),
      ).resolves.toBe("staff_function_bad_input");
    });
  });
});

describe("given another organization is named like ACME's slug", () => {
  const twin = { id: "org_acme_twin", slug: "acme-x1y2", name: "acme" };

  describe("when an agent asks for access by that slug", () => {
    /** @scenario "A request naming an organization refuses a slug or name several organizations answer to" */
    it("refuses without naming the candidates, and creates the request when named by id", async () => {
      const w = staffAccessWorld({
        repositories: MemoryStaffAccessRepositories.create(),
        extraOrganizations: [twin],
      });
      const agent = await w.enrol();

      const refused = await w.app
        .createRequest({
          session: agent.session,
          body: requestBody({ scopes: ["org:metadata"], organization: "acme" }),
        })
        .catch((error: unknown) => error);

      expect(refused).toMatchObject({ code: "organization_ambiguous", httpStatus: 409 });
      expect(JSON.stringify(refused)).not.toContain(twin.id);
      expect(JSON.stringify(refused)).not.toContain(ACME.id);
      const session = await redeemedSession({
        world: w,
        scopes: ["org:metadata"],
        functions: ["org.snapshot"],
        organization: ACME.id,
      });
      const snapshot = await w.app.callFunction({ session, name: "org.snapshot", input: {} });
      expect(snapshot.output).toMatchObject({ organizationId: ACME.id });
    });
  });
});

describe("given virtual keys of ACME and Globex", () => {
  /** A redeemed `ops:read` session naming gateway.virtual_keys_by_id, and a caller for it. */
  async function opsReadSession() {
    const w = staffAccessWorld({ repositories: MemoryStaffAccessRepositories.create() });
    const session = await redeemedSession({
      world: w,
      scopes: ["ops:read"],
      functions: ["gateway.virtual_keys_by_id"],
    });
    return {
      providers: w.state.providers,
      call: (input: unknown) =>
        w.app.callFunction({ session, name: "gateway.virtual_keys_by_id", input }),
    };
  }

  describe("when the agent calls gateway.virtual_keys_by_id with both ids and an unknown one", () => {
    /** @scenario "gateway.virtual_keys_by_id answers which organization owns each key id" */
    it("answers each key's organization and facts in the order asked, the unknown as not found", async () => {
      const { call, providers } = await opsReadSession();

      const answered = await call({ ids: ["vk_globex", "vk_missing", "vk_acme_one", "vk_globex"] });

      expect(answered.output).toEqual({
        items: [
          {
            virtualKeyId: "vk_globex",
            found: true,
            organizationId: GLOBEX.id,
            organizationSlug: GLOBEX.slug,
            organizationName: GLOBEX.name,
            organizationCreatedAt: "2025-01-01T00:00:00.000Z",
            name: "Langy",
            status: "REVOKED",
            purpose: "LANGY",
            createdAt: "2026-10-02T00:00:00.000Z",
            revokedAt: "2026-11-02T00:00:00.000Z",
            disabledAt: null,
            principalUserId: null,
            traceProjectId: null,
            scopes: [`PROJECT:${GLOBEX.id}_project`],
          },
          {
            virtualKeyId: "vk_missing",
            found: false,
            organizationId: null,
            organizationSlug: null,
            organizationName: null,
            organizationCreatedAt: null,
            name: null,
            status: null,
            purpose: null,
            createdAt: null,
            revokedAt: null,
            disabledAt: null,
            principalUserId: null,
            traceProjectId: null,
            scopes: [],
          },
          {
            virtualKeyId: "vk_acme_one",
            found: true,
            organizationId: ACME.id,
            organizationSlug: ACME.slug,
            organizationName: ACME.name,
            organizationCreatedAt: "2025-01-01T00:00:00.000Z",
            name: "Support bot",
            status: "ACTIVE",
            purpose: "USER",
            createdAt: "2026-10-01T00:00:00.000Z",
            revokedAt: null,
            disabledAt: null,
            principalUserId: "user_acme_ben",
            traceProjectId: PROJECT,
            scopes: [`ORGANIZATION:${ACME.id}`, `PROJECT:${PROJECT}`],
          },
        ],
        total: 3,
        truncated: false,
        nextCursor: null,
      });
      expect(providers.opsFactAsks).toEqual([["vk_globex", "vk_missing", "vk_acme_one"]]);
    });
  });

  describe("when the agent names no ids, or more than 100", () => {
    /** @scenario "gateway.virtual_keys_by_id takes 1 to 100 key ids" */
    it("refuses the input", async () => {
      const { call } = await opsReadSession();
      const tooMany = Array.from({ length: 101 }, (_, index) => `vk_${index}`);

      await expect(codeOf(call({ ids: [] }))).resolves.toBe("staff_function_bad_input");
      await expect(codeOf(call({ ids: tooMany }))).resolves.toBe("staff_function_bad_input");
    });
  });

  describe("when a session that did not sign it calls gateway.virtual_keys_by_id", () => {
    /** @scenario "gateway.virtual_keys_by_id is refused to a session that did not sign it" */
    it("refuses it as not approved", async () => {
      const { call } = await sessionFor({ functions: ["org.model_providers"] });

      await expect(
        codeOf(call("gateway.virtual_keys_by_id", { ids: ["vk_acme_one"] })),
      ).resolves.toBe("staff_function_not_approved");
    });
  });
});

describe("given ACME and Globex have budgets", () => {
  const NAME = "orgs.over_blocking_budget";

  async function opsReadSession() {
    const w = staffAccessWorld({ repositories: MemoryStaffAccessRepositories.create() });
    const session = await redeemedSession({ world: w, scopes: ["ops:read"], functions: [NAME] });
    return {
      w,
      providers: w.state.providers,
      call: () => w.app.callFunction({ session, name: NAME, input: {} }),
    };
  }

  describe("when an ops session asks which organizations are over a blocking budget", () => {
    /** @scenario "orgs.over_blocking_budget answers only the ids of organizations a spent budget blocks" */
    it("answers ACME's id alone, not a budget that warns, has room or belongs to one key", async () => {
      const { call, providers } = await opsReadSession();
      const organizationId = ACME.id;
      providers.budgets.set(organizationId, [
        budgetOf({ organizationId, spentUsd: 12 }),
        budgetOf({ organizationId, spentUsd: 100, scopeType: "TEAM", scopeId: "team_acme" }),
      ]);
      providers.budgets.set(GLOBEX.id, [
        budgetOf({ organizationId: GLOBEX.id, spentUsd: 500, onBreach: "WARN" }),
        budgetOf({ organizationId: GLOBEX.id, spentUsd: 99.9 }),
        budgetOf({ organizationId: GLOBEX.id, spentUsd: 500, scopeType: "VIRTUAL_KEY" }),
      ]);

      const { output } = await call();

      expect(output).toEqual({
        items: [{ organizationId }],
        total: 1,
        truncated: false,
        nextCursor: null,
      });
    });

    /** @scenario "orgs.over_blocking_budget answers nothing when a budget's spend cannot be read" */
    it("fails rather than leave out an organization it could not total", async () => {
      const { call, providers } = await opsReadSession();
      providers.budgets.set(ACME.id, [budgetOf({ organizationId: ACME.id, spentUsd: 0 })]);
      providers.spendUnavailable = true;

      await expect(call()).rejects.toThrow("could not be read");
    });
  });

  describe("when an organization session names it", () => {
    /** @scenario "orgs.over_blocking_budget is not reachable from an organization session" */
    it("refuses it as a scope mismatch", async () => {
      const { w } = await opsReadSession();
      const agent = await w.enrol();

      await expect(
        codeOf(
          w.app.createRequest({
            session: agent.session,
            body: requestBody({ scopes: ["org:metadata"], functions: [NAME] }),
          }),
        ),
      ).resolves.toBe("staff_function_scope_mismatch");
    });
  });
});

describe("given keys that save a guardrail under another direction than its own", () => {
  const NAME = "gateway.guardrail_direction_differences";
  const DELETED = "org_deleted";

  const counts = (organizationId: string, withGuardrail: number, differ: number, off: number) => ({
    organizationId,
    keysWithGuardrail: withGuardrail,
    keysThatDiffer: differ,
    inactiveKeysThatDiffer: off,
  });

  async function opsReadSession() {
    const w = staffAccessWorld({ repositories: MemoryStaffAccessRepositories.create() });
    w.state.providers.directionCounts = [
      counts(DELETED, 0, 0, 5),
      counts(GLOBEX.id, 1, 1, 0),
      counts(ACME.id, 3, 1, 2),
      counts("org_most", 2, 2, 0),
      counts("org_matching", 4, 0, 0),
    ];
    const session = await redeemedSession({ world: w, scopes: ["ops:read"], functions: [NAME] });
    return { w, call: (input: unknown) => w.app.callFunction({ session, name: NAME, input }) };
  }

  describe("when an ops session counts them", () => {
    /** @scenario "gateway.guardrail_direction_differences counts the keys whose saved direction differs" */
    it("answers the counts and each organization, most active keys first, then inactive", async () => {
      const { call } = await opsReadSession();

      const { output } = await call({});

      expect(output).toEqual({
        keysWithGuardrail: 10,
        keysThatDiffer: 4,
        inactiveKeysThatDiffer: 7,
        organizations: {
          items: [
            differing("org_most", null, 2, 0),
            differing(ACME.id, true, 1, 2),
            differing(GLOBEX.id, false, 1, 0),
            differing(DELETED, null, 0, 5),
          ],
          total: 4,
          truncated: false,
          nextCursor: null,
        },
      });
    });

    /** @scenario "gateway.guardrail_direction_differences keeps its counts on every page" */
    it("repeats the counts on each page and goes on with the next organization", async () => {
      const { call } = await opsReadSession();

      const first = (await call({ limit: 1 })).output as DifferencesPage;
      const second = (await call({ limit: 1, cursor: first.organizations.nextCursor }))
        .output as DifferencesPage;

      for (const page of [first, second]) {
        expect(page).toMatchObject({
          keysWithGuardrail: 10,
          keysThatDiffer: 4,
          inactiveKeysThatDiffer: 7,
        });
      }
      expect(first.organizations.items).toMatchObject([{ organizationId: "org_most" }]);
      expect(second.organizations.items).toMatchObject([{ organizationId: ACME.id }]);
    });
  });

  describe("when an organization session names it", () => {
    /** @scenario "gateway.guardrail_direction_differences is not reachable from an organization session" */
    it("refuses it as a scope mismatch", async () => {
      const { w } = await opsReadSession();
      const agent = await w.enrol();

      await expect(
        codeOf(
          w.app.createRequest({
            session: agent.session,
            body: requestBody({ scopes: ["org:metadata"], functions: [NAME] }),
          }),
        ),
      ).resolves.toBe("staff_function_scope_mismatch");
    });
  });
});

function differing(
  organizationId: string,
  paid: boolean | null,
  keysThatDiffer: number,
  inactiveKeysThatDiffer: number,
) {
  return { organizationId, paid, keysThatDiffer, inactiveKeysThatDiffer };
}

type DifferencesPage = StaffAccessFunctionOutput<"gateway.guardrail_direction_differences">;
