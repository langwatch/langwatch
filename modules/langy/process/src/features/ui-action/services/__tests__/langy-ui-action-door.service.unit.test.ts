import type { RestResolvedProjectCredential } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { LangyRestCaller } from "@langwatch/langy-contract";
/** @see specs/langy/langy-ui-actions.feature */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { LangyUiActionCatalogService } from "../langy-ui-action-catalog.service.ts";
import { LangyUiActionDoorService } from "../langy-ui-action-door.service.ts";
import type { LangyUiActionService } from "../langy-ui-action.service.ts";

const PROJECT = {
  id: "project-1",
  name: "Demo",
  slug: "demo",
  teamId: "team-1",
  organizationId: "org-1",
  isPersonal: false,
  ownerUserId: null,
  kind: "application",
};
const SCOPED_KEY: RestResolvedProjectCredential = {
  type: "apiKey",
  apiKeyId: "key-1",
  userId: "user-1",
  organizationId: "org-1",
  ingestSourceType: null,
  ingestionTemplateId: null,
  project: PROJECT,
};
const LEGACY_KEY: RestResolvedProjectCredential = { type: "legacyProjectKey", project: PROJECT };

function door(options: { caller?: LangyRestCaller; allowed?: boolean }) {
  return LangyUiActionDoorService.create({
    callers: {
      getCaller: async () =>
        options.caller ?? { dark: false, projectId: PROJECT.id, userId: "user-1" },
    },
    catalog: LangyUiActionCatalogService.create(),
    authz: createApiFixture<AuthzApi>({ hasApiKeyPermission: async () => options.allowed ?? true }),
    actions: createApiFixture<LangyUiActionService>(),
  });
}

const dispatch = (raw: object) => ({
  actor: { type: "user" as const, id: "user-1" },
  projectId: PROJECT.id,
  credential: SCOPED_KEY,
  raw: JSON.stringify(raw),
});

describe("given the CLI's UI-action door", () => {
  describe("when the rollout is dark for the project", () => {
    /** @scenario "A project the UI-action rollout has not reached answers a bare 404" */
    it("answers dark to both the listing and the dispatch", async () => {
      const dark = door({ caller: { dark: true } });
      await expect(dark.list({ actor: null, projectId: PROJECT.id })).resolves.toEqual({
        dark: true,
      });
      await expect(dark.dispatch(dispatch({ conversationId: "c", kind: "x.y" }))).resolves.toEqual({
        dark: true,
      });
    });
  });

  describe("when the kind names no page action", () => {
    it("refuses the kind before asking about the key's ceiling", async () => {
      await expect(
        door({ allowed: false }).dispatch(
          dispatch({ conversationId: "c", kind: "nowhere.at.all" }),
        ),
      ).rejects.toMatchObject({ code: "langy_ui_action_unknown" });
    });
  });

  describe("when the key does not hold the action's permission", () => {
    it("refuses with the key's ceiling", async () => {
      await expect(
        door({ allowed: false }).dispatch(
          dispatch({ conversationId: "c", kind: "workbench.duplicateTarget", payload: {} }),
        ),
      ).rejects.toMatchObject({ code: "api_key_permission_denied" });
    });
  });

  describe("when it dispatches a read of the workbench", () => {
    /** @scenario "get-state leaves dataset rows out for a key that may not read datasets" */
    it.each([
      {
        key: "a key for both",
        credential: SCOPED_KEY,
        granted: ["experiments:view", "datasets:view"],
        canReadDatasets: true,
      },
      {
        key: "a key for experiments alone",
        credential: SCOPED_KEY,
        granted: ["experiments:view"],
        canReadDatasets: false,
      },
      {
        key: "a legacy project key",
        credential: LEGACY_KEY,
        granted: [],
        canReadDatasets: false,
      },
    ])("tells the fallback whether $key covers dataset rows", async (expected) => {
      const granted: readonly string[] = expected.granted;
      const dispatched: unknown[] = [];
      const service = LangyUiActionDoorService.create({
        callers: {
          getCaller: async () => ({ dark: false, projectId: PROJECT.id, userId: "user-1" }),
        },
        catalog: LangyUiActionCatalogService.create(),
        authz: createApiFixture<AuthzApi>({
          hasApiKeyPermission: async ({ permission }) => granted.includes(permission),
        }),
        actions: createApiFixture<LangyUiActionService>({
          dispatch: async (input) => {
            dispatched.push(input);
            return {
              status: "done",
              executedVia: "backend",
              actionId: "action-1",
              kind: input.kind,
              result: null,
            };
          },
        }),
      });

      await service.dispatch({
        ...dispatch({ conversationId: "c", kind: "workbench.getState", payload: {} }),
        credential: expected.credential,
      });

      expect(dispatched).toMatchObject([{ canReadDatasets: expected.canReadDatasets }]);
    });
  });

  describe("when it lists the catalogue", () => {
    it("lists every page family's kinds with their permission", async () => {
      const listed = await door({}).list({ actor: null, projectId: PROJECT.id });
      if (listed.dark) throw new Error("the rollout is open in this test");
      expect(listed.actions.map((action) => action.kind)).toContain("workbench.duplicateTarget");
      expect(listed.actions.some((action) => action.kind.startsWith("explorer."))).toBe(true);
    });
  });
});
