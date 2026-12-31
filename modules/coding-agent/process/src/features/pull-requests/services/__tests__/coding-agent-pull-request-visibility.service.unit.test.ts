/**
 * @vitest-environment node
 * Pull-request usage read through the attribute rules of the projects behind it.
 * @see modules/coding-agent/specs/coding-agent-restricted-attributes.feature
 */
import type { Protections } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { withoutRestrictedModels } from "../../../../rules/coding-agent-restricted-fields.rules.ts";
import { visibilityOf } from "../../../../rules/coding-agent-viewer-visibility.rules.ts";
import type { CodingAgentViewerVisibilityReader } from "../../../../services/coding-agent-viewer-visibility.service.ts";
import { CodingAgentPullRequestVisibilityService } from "../coding-agent-pull-request-visibility.service.ts";

const scope = {
  permittedProjectIds: ["open", "ruled"],
  costProjectIds: ["open", "ruled"],
  projects: {},
};
const CALLERS = [
  { kind: "user", userId: "user-1" },
  { kind: "apiKey", apiKeyId: "key-1", userId: null },
] as const;

/** Projects are open unless named here with the attribute a rule hides, or null for a failure. */
function reading({
  rules,
  caller = CALLERS[0],
}: {
  rules: Record<string, string | null>;
  caller?: (typeof CALLERS)[number];
}) {
  const answer = async ({ projectId }: { projectId: string }) => {
    const pattern = rules[projectId];
    if (pattern === null) throw new Error("the rules cannot be read");
    const protections: Protections = {
      canSeeCapturedInput: true,
      canSeeCapturedOutput: true,
      hiddenAttributes: pattern ? [{ pattern, visibleTo: "Admins" }] : [],
    };
    return visibilityOf(protections);
  };
  const visibility: CodingAgentViewerVisibilityReader = {
    readVisibility: answer,
    readCredentialVisibility: answer,
  };
  return CodingAgentPullRequestVisibilityService.create({ visibility }).read({
    caller,
    scope,
    readUsage: async ({ permittedProjectIds }) => permittedProjectIds,
    projectIdsOf: (projectIds) => projectIds,
  });
}

describe("CodingAgentPullRequestVisibilityService", () => {
  describe("given a project's own key, read as the project's owner", () => {
    /** @scenario "A project's own key reads pull request usage as an unknown reader" */
    it("asks the rules about no one, and about the owner when the owner reads", async () => {
      const asked: unknown[] = [];
      const answer = async (input: unknown) => {
        asked.push(input);
        return visibilityOf({ canSeeCapturedInput: true, canSeeCapturedOutput: true });
      };
      const service = CodingAgentPullRequestVisibilityService.create({
        visibility: { readVisibility: answer, readCredentialVisibility: answer },
      });
      const owner = { kind: "user", userId: "user-1" } as const;

      await service.canReadProject({ caller: { ...owner, viaProjectKey: true }, projectId: "p" });
      await service.canReadProject({ caller: owner, projectId: "p" });

      expect(asked).toEqual([
        { principal: null, projectId: "p" },
        { userId: "user-1", projectId: "p" },
      ]);
    });
  });

  describe("given a project whose branch or repository is restricted", () => {
    /** @scenario "A project whose branch is restricted contributes nothing to a pull request" */
    it.each(CALLERS)("reads the usage without it for a $kind", async (caller) => {
      for (const attribute of ["vcs.ref.head.name", "project.repo"]) {
        expect((await reading({ rules: { ruled: attribute }, caller })).answer).toEqual(["open"]);
      }
    });
  });

  describe("given a project whose rules cannot be read", () => {
    /** @scenario "A project whose rules cannot be read contributes nothing" */
    it("reads the usage without it", async () => {
      expect((await reading({ rules: { ruled: null } })).answer).toEqual(["open"]);
    });
  });

  describe("given a project whose model is restricted", () => {
    /** @scenario "Pull request usage leaves out restricted models, titles and session ids" */
    it("keeps the project and leaves its models out", async () => {
      const read = await reading({ rules: { ruled: "metadata.model" } });
      const rows = read.answer.map((projectId) => ({ projectId, models: ["model-1"] }));
      const hidesModels = (projectId: string) =>
        read.visibilityOf(projectId).isRestricted("metadata.model");

      expect(withoutRestrictedModels({ rows, modelBreakdown: ["split"], hidesModels })).toEqual({
        rows: [
          { projectId: "open", models: ["model-1"] },
          { projectId: "ruled", models: [] },
        ],
        modelBreakdown: [],
      });
      expect(
        withoutRestrictedModels({ rows, modelBreakdown: ["split"], hidesModels: () => false }),
      ).toEqual({ rows, modelBreakdown: ["split"] });
    });
  });

  describe("given projects with no rule on what a pull request shows", () => {
    /** @scenario "A project whose branch is restricted contributes nothing to a pull request" */
    it("answers over all of them", async () => {
      const { answer } = await reading({ rules: { ruled: "acme.plan" } });

      expect(answer).toEqual(["open", "ruled"]);
    });
  });
});
