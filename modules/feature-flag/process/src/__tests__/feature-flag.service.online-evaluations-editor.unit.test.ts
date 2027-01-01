/**
 * `release_online_evaluations_editor` is on by default and stays the way back: an environment
 * override or an operator rule turns it off, through the real service.
 * Spec: modules/feature-flag/specs/feature-flag.feature.
 */
import { describe, expect, it } from "vitest";

import {
  createFeatureFlagTestService,
  resolveTestFeatureFlagConfig,
} from "../app/__tests__/feature-flag.fixture.ts";

const FLAG = "release_online_evaluations_editor";
const PROJECT = { kind: "project", projectId: "project-1", organizationId: "org-1" } as const;
const OTHER_PROJECT = { kind: "project", projectId: "project-2", organizationId: "org-2" } as const;

function buildService(environment: Record<string, string>) {
  return createFeatureFlagTestService({ config: resolveTestFeatureFlagConfig(environment) })
    .service;
}

describe("the release_online_evaluations_editor default", () => {
  describe.each<{ deployment: string; environment: Record<string, string> }>([
    { deployment: "LangWatch Cloud", environment: { IS_SAAS: "true" } },
    { deployment: "a self-hosted install", environment: {} },
  ])("given $deployment", ({ environment }) => {
    describe("when nothing sets the flag", () => {
      /** @scenario "The online evaluations editor is on by default, on LangWatch Cloud and self-hosted" */
      it("is on for a project and for its browser", async () => {
        const service = buildService(environment);

        expect(await service.isEnabled(FLAG, PROJECT)).toBe(true);
        const flags = await service.resolveFrontendFlags({ ...PROJECT, userId: "user-1" });
        expect(flags[FLAG]).toBe(true);
      });
    });

    describe("when RELEASE_ONLINE_EVALUATIONS_EDITOR is 0", () => {
      /** @scenario "An operator turns the online evaluations editor off for the whole installation" */
      it("is off, even with a rule that turns it on", async () => {
        const service = buildService({ ...environment, RELEASE_ONLINE_EVALUATIONS_EDITOR: "0" });
        await service.setRules({
          key: FLAG,
          rules: [{ match: { organizationId: PROJECT.organizationId }, enabled: true }],
          lastEditedBy: "operator-1",
        });

        expect(await service.isEnabled(FLAG, PROJECT)).toBe(false);
        const flags = await service.resolveFrontendFlags({ ...PROJECT, userId: "user-1" });
        expect(flags[FLAG]).toBe(false);
      });
    });

    describe("when a rule turns it off for one organization", () => {
      /** @scenario "A targeting rule turns the online evaluations editor off for one organization" */
      it("is off for that organization and on for another", async () => {
        const service = buildService(environment);
        await service.setRules({
          key: FLAG,
          rules: [{ match: { organizationId: PROJECT.organizationId }, enabled: false }],
          lastEditedBy: "operator-1",
        });

        expect(await service.isEnabled(FLAG, PROJECT)).toBe(false);
        expect(await service.isEnabled(FLAG, OTHER_PROJECT)).toBe(true);
      });
    });
  });
});
