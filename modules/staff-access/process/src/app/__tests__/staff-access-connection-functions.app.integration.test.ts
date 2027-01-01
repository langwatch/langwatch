/**
 * orgs.model_provider_connections through the staff access module, over the memory twins with
 * model provider and gateway as stand-ins; their own reads are proven in their modules.
 * @see modules/staff-access/specs/staff-access-functions-connections.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import {
  ACME,
  GLOBEX,
  INITECH,
  codeOf,
  redeemedSession,
  requestBody,
  staffAccessWorld,
} from "./support/staff-access-world.ts";

const NAME = "orgs.model_provider_connections";

/** A redeemed `ops:read` session naming the function, and a caller for it. */
async function opsReadSession() {
  const w = staffAccessWorld({ repositories: MemoryStaffAccessRepositories.create() });
  const session = await redeemedSession({ world: w, scopes: ["ops:read"], functions: [NAME] });
  return {
    w,
    providers: w.state.providers,
    call: (input: unknown = {}) => w.app.callFunction({ session, name: NAME, input }),
  };
}

const azureRow = {
  id: "mp_azure",
  provider: "azure",
  enabled: true,
  readable: true,
  directEndpointSet: true,
  ownGatewaySet: true,
  deploymentNameDiffers: false,
} as const;

function pageOf<Item>(items: Item[]) {
  return { items, total: items.length, truncated: false, nextCursor: null };
}

describe("given ACME has Azure and Vertex AI rows and Globex has neither", () => {
  describe("when the agent calls orgs.model_provider_connections", () => {
    /** @scenario "orgs.model_provider_connections answers how each organization's Azure and Vertex AI rows are connected" */
    it("answers ACME's plan and how each row is connected, and leaves Globex out", async () => {
      const { call, providers } = await opsReadSession();
      providers.connections.set(ACME.id, [
        azureRow,
        {
          ...azureRow,
          id: "mp_azure_empty",
          enabled: false,
          directEndpointSet: false,
          ownGatewaySet: false,
        },
        {
          id: "mp_vertex",
          provider: "vertex_ai",
          enabled: true,
          readable: true,
          region: "europe-west4",
        },
      ]);
      providers.liveKeyUse.set(ACME.id, {
        usedModelProviderIds: ["mp_azure"],
        everyKeyChecked: true,
      });

      const { output } = await call();

      expect(output).toEqual(
        pageOf([
          {
            organizationId: ACME.id,
            slug: ACME.slug,
            plan: "GROWTH_SEAT_EUR_MONTHLY",
            paid: true,
            modelDenyRuleSet: false,
            azure: pageOf([
              {
                modelProviderId: "mp_azure",
                enabled: true,
                readable: true,
                directEndpointSet: true,
                ownGatewaySet: true,
                deploymentNameDiffers: false,
                usedByActiveKey: true,
              },
              {
                modelProviderId: "mp_azure_empty",
                enabled: false,
                readable: true,
                directEndpointSet: false,
                ownGatewaySet: false,
                deploymentNameDiffers: false,
                usedByActiveKey: false,
              },
            ]),
            vertex: pageOf([
              {
                modelProviderId: "mp_vertex",
                enabled: true,
                readable: true,
                region: "europe-west4",
              },
            ]),
          },
        ]),
      );
      expect(providers.liveKeyUseAsks).toEqual([
        { organizationId: ACME.id, modelProviderIds: ["mp_azure", "mp_azure_empty"] },
      ]);
    });
  });
});

describe("given ACME has rows whose stored settings cannot be decrypted", () => {
  describe("when the agent calls orgs.model_provider_connections", () => {
    /** @scenario "orgs.model_provider_connections names a row whose settings cannot be read" */
    it("answers both rows as not readable, with nothing said about what they save", async () => {
      const { call, providers } = await opsReadSession();
      providers.connections.set(ACME.id, [
        { ...azureRow, readable: false, directEndpointSet: null, ownGatewaySet: null },
        { id: "mp_vertex", provider: "vertex_ai", enabled: true, readable: false, region: null },
      ]);

      const { output } = await call();

      expect(output).toMatchObject({
        items: [
          {
            azure: {
              items: [
                {
                  modelProviderId: "mp_azure",
                  readable: false,
                  directEndpointSet: null,
                  ownGatewaySet: null,
                },
              ],
            },
            vertex: { items: [{ modelProviderId: "mp_vertex", readable: false, region: null }] },
          },
        ],
        total: 1,
      });
    });
  });
});

describe("given ACME has more active keys than one read checks", () => {
  describe("when the agent calls orgs.model_provider_connections", () => {
    /** @scenario "orgs.model_provider_connections does not say a row is unused when it did not check every key" */
    it("answers null for the row no checked key uses, and true for the one a key does", async () => {
      const { call, providers } = await opsReadSession();
      providers.connections.set(ACME.id, [azureRow, { ...azureRow, id: "mp_azure_used" }]);
      providers.liveKeyUse.set(ACME.id, {
        usedModelProviderIds: ["mp_azure_used"],
        everyKeyChecked: false,
      });

      const { output } = await call();

      expect(output).toMatchObject({
        items: [
          {
            azure: {
              items: [
                { modelProviderId: "mp_azure", usedByActiveKey: null },
                { modelProviderId: "mp_azure_used", usedByActiveKey: true },
              ],
            },
          },
        ],
      });
    });
  });
});

describe("given ACME and Globex both have an Azure row", () => {
  describe("when the agent asks for one organization a page", () => {
    /** @scenario "orgs.model_provider_connections reads on from its cursor" */
    it("reads on from the cursor it handed out and refuses any other", async () => {
      const { call, providers } = await opsReadSession();
      providers.connections.set(ACME.id, [azureRow]);
      providers.connections.set(GLOBEX.id, [{ ...azureRow, id: "mp_globex" }]);

      const first = await call({ limit: 1 });
      const { nextCursor } = first.output as { nextCursor: string | null };
      const second = await call({ limit: 1, cursor: nextCursor });

      expect(first.output).toMatchObject({ items: [{ organizationId: ACME.id }], truncated: true });
      expect(nextCursor).toEqual(expect.any(String));
      expect(second.output).toMatchObject({
        items: [{ organizationId: GLOBEX.id, paid: false }],
      });
      // Initech is still unread, and has no such row.
      const last = await call({
        limit: 1,
        cursor: (second.output as { nextCursor: string | null }).nextCursor,
      });
      expect(last.output).toMatchObject({ items: [], truncated: false, nextCursor: null });
      await expect(codeOf(call({ cursor: "another" }))).resolves.toBe("staff_function_bad_cursor");
    });
  });
});

describe("given ACME answers yes to both fields, Globex to one and Initech to the other", () => {
  async function threeOrganizations() {
    const { call, providers } = await opsReadSession();
    const mapped = { ...azureRow, deploymentNameDiffers: true };
    providers.connections.set(ACME.id, [azureRow, { ...mapped, id: "mp_azure_mapped" }]);
    providers.connections.set(GLOBEX.id, [mapped]);
    providers.connections.set(INITECH.id, [azureRow]);
    const denying = { models: { deny: ["acme-model-*"] } };
    providers.policyRules.set(ACME.id, denying);
    providers.policyRules.set(GLOBEX.id, { tools: { deny: ["acme-tool"] } });
    providers.policyRules.set(INITECH.id, denying);
    return { call, providers };
  }

  describe("when the agent calls orgs.model_provider_connections", () => {
    /** @scenario "orgs.model_provider_connections answers whether models are denied and whether a deployment has another name" */
    it("answers yes or no for each organization and row, and no rule or name", async () => {
      const { call } = await threeOrganizations();

      const { output } = await call();

      expect(output).toMatchObject({
        items: [
          {
            organizationId: ACME.id,
            paid: true,
            modelDenyRuleSet: true,
            azure: {
              items: [
                { modelProviderId: "mp_azure", deploymentNameDiffers: false },
                { modelProviderId: "mp_azure_mapped", deploymentNameDiffers: true },
              ],
            },
          },
          { organizationId: GLOBEX.id, modelDenyRuleSet: false },
          { organizationId: INITECH.id, modelDenyRuleSet: true },
        ],
      });
      expect(JSON.stringify(output)).not.toMatch(/acme-(model|tool)/);
    });
  });

  describe("when the agent filters on the two fields", () => {
    /** @scenario "orgs.model_provider_connections lists only the organizations that answer a filter" */
    it("answers only the organizations each filter asks for", async () => {
      const { call, providers } = await threeOrganizations();
      const idsOf = async (input: Record<string, unknown>) =>
        ((await call(input)).output as { items: { organizationId: string }[] }).items.map(
          ({ organizationId }) => organizationId,
        );

      await expect(idsOf({ modelDenyRuleSet: true, deploymentNameDiffers: true })).resolves.toEqual(
        [ACME.id],
      );
      expect(providers.policyAsks).toEqual([ACME.id, GLOBEX.id]);
      expect(providers.liveKeyUseAsks.map(({ organizationId }) => organizationId)).toEqual([
        ACME.id,
      ]);
      await expect(idsOf({ modelDenyRuleSet: true })).resolves.toEqual([ACME.id, INITECH.id]);
      await expect(idsOf({ deploymentNameDiffers: false })).resolves.toEqual([INITECH.id]);
    });
  });
});

describe("given an agent asks for an organization session", () => {
  describe("when it names orgs.model_provider_connections", () => {
    /** @scenario "orgs.model_provider_connections is not reachable from an organization session" */
    it("refuses it as a scope mismatch", async () => {
      const { w } = await opsReadSession();
      const agent = await w.enrol();

      const refused = await w.app
        .createRequest({
          session: agent.session,
          body: requestBody({ scopes: ["org:metadata"], functions: [NAME] }),
        })
        .catch((error: unknown) => error);

      expect(refused).toMatchObject({ code: "staff_function_scope_mismatch", httpStatus: 422 });
    });
  });
});
