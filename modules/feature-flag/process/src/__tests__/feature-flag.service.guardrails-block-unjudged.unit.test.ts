/**
 * `release_guardrails_block_unjudged` is off until an operator turns it on, whatever the online
 * evaluations editor's flag says, through the real service.
 * Spec: modules/feature-flag/specs/feature-flag.feature.
 */
import { describe, expect, it } from "vitest";

import {
  createFeatureFlagTestService,
  resolveTestFeatureFlagConfig,
} from "../app/__tests__/feature-flag.fixture.ts";

const FLAG = "release_guardrails_block_unjudged";
const PROJECT = { kind: "project", projectId: "project-1", organizationId: "org-1" } as const;
const OTHER_PROJECT = { kind: "project", projectId: "project-2", organizationId: "org-2" } as const;

function buildService(environment: Record<string, string>) {
  return createFeatureFlagTestService({ config: resolveTestFeatureFlagConfig(environment) })
    .service;
}

describe("the release_guardrails_block_unjudged default", () => {
  describe.each<{ deployment: string; environment: Record<string, string> }>([
    { deployment: "LangWatch Cloud", environment: { IS_SAAS: "true" } },
    { deployment: "a self-hosted install", environment: {} },
  ])("given $deployment", ({ environment }) => {
    describe("when nothing sets the flag", () => {
      /** @scenario "Guardrails that block what was not judged are off by default, on LangWatch Cloud and self-hosted" */
      it("is off for a project and for its browser, with the editor on", async () => {
        const service = buildService({ ...environment, RELEASE_ONLINE_EVALUATIONS_EDITOR: "1" });

        expect(await service.isEnabled("release_online_evaluations_editor", PROJECT)).toBe(true);
        expect(await service.isEnabled(FLAG, PROJECT)).toBe(false);
        const flags = await service.resolveFrontendFlags({ ...PROJECT, userId: "user-1" });
        expect(flags[FLAG]).toBe(false);
      });
    });

    describe("when a rule turns it on for one organization", () => {
      /** @scenario "A targeting rule makes the guardrails of one organization block what was not judged" */
      it("is on for that organization and off for another", async () => {
        const service = buildService(environment);
        await service.setRules({
          key: FLAG,
          rules: [{ match: { organizationId: PROJECT.organizationId }, enabled: true }],
          lastEditedBy: "operator-1",
        });

        expect(await service.isEnabled(FLAG, PROJECT)).toBe(true);
        expect(await service.isEnabled(FLAG, OTHER_PROJECT)).toBe(false);
      });
    });
  });
});
