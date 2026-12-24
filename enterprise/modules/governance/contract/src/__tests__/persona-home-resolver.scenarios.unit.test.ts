/**
 * The persona home resolver, one case per scenario of the spec's persona matrix.
 * Spec: specs/ai-gateway/governance/persona-home-resolver.feature
 */
import { describe, expect, it } from "vitest";

import {
  PersonaHomeResolverService,
  type PersonaResolverInput,
} from "../features/personal/persona-home.ts";

const personaHomes = PersonaHomeResolverService.create();

const baseInput: PersonaResolverInput = {
  organizationIntent: null,
  userLastHomePath: null,
  setupState: { hasPersonalVKs: false, hasIngestionSources: false, hasRecentActivity: false },
  hasApplicationTraces: false,
  hasOrganizationManagePermission: false,
  isEnterprise: false,
  hasGovernanceUi: true,
  firstProjectSlug: null,
  planHome: null,
  hasCodingAgentSeat: false,
  waitingRoom: null,
};

const withPersonalKey = { ...baseInput.setupState, hasPersonalVKs: true };
const withIngest = { ...baseInput.setupState, hasIngestionSources: true };
const developer = { ...baseInput, hasCodingAgentSeat: true };
const WAITING = "/waiting-for-access";

describe("given the persona matrix", () => {
  describe("when a Developer holds a personal key and belongs to no project", () => {
    /** @scenario "Personal-only user → /coding-agents" */
    it("lands on /coding-agents as persona 1", () => {
      const result = personaHomes.resolve({ ...developer, setupState: withPersonalKey });

      expect(result.destination).toBe("/coding-agents");
      expect(result.persona).toBe("personal_only");
    });
  });

  describe("when a Developer holds a personal key and belongs to a project", () => {
    /** @scenario "User has personal VK + project membership → /coding-agents with WorkspaceSwitcher flip available" */
    it("defaults to /coding-agents as persona 2", () => {
      const result = personaHomes.resolve({
        ...developer,
        setupState: withPersonalKey,
        firstProjectSlug: "alex-team-prod",
      });

      expect(result.destination).toBe("/coding-agents");
      expect(result.persona).toBe("mixed");
    });
  });

  describe("when a full member holds a personal key and belongs to a project", () => {
    /** @scenario "A member without the Developer seat lands on their project, not /coding-agents" */
    it("lands on the project", () => {
      const result = personaHomes.resolve({
        ...baseInput,
        setupState: withPersonalKey,
        firstProjectSlug: "alex-team-prod",
      });

      expect(result.destination).toBe("/alex-team-prod");
    });
  });

  describe("when a member reaches no team", () => {
    /** @scenario "A member with no project reach lands on the waiting page" */
    it("lands on the waiting page over the intent and a pin, as an override", () => {
      for (const organizationIntent of [null, "AGENT_GOVERNANCE", "LLM_OPS"] as const) {
        const result = personaHomes.resolve({
          ...baseInput,
          organizationIntent,
          setupState: withPersonalKey,
          userLastHomePath: "/coding-agents",
          waitingRoom: WAITING,
        });

        expect(result.destination).toBe(WAITING);
        expect(result.isOverride).toBe(true);
      }
    });

    it("leaves a Developer on /coding-agents", () => {
      const result = personaHomes.resolve({ ...developer, waitingRoom: WAITING });

      expect(result.destination).toBe("/coding-agents");
    });

    /** @scenario "An administrator with no project is never sent to the waiting page" */
    it("never sends an administrator there", () => {
      const result = personaHomes.resolve({
        ...baseInput,
        hasOrganizationManagePermission: true,
        waitingRoom: WAITING,
      });

      expect(result.destination).not.toBe(WAITING);
    });
  });

  describe("when a user has no personal key, no governance and a project", () => {
    /** @scenario "Existing LLMOps customer with no governance + no personal-VK → /[project]" */
    it("lands on their first project as persona 3", () => {
      const result = personaHomes.resolve({
        ...baseInput,
        hasApplicationTraces: true,
        firstProjectSlug: "ben-team-prod",
      });

      expect(result.destination).toBe("/ben-team-prod");
      expect(result.persona).toBe("project_only");
    });
  });

  describe("when an Enterprise org admin's org has no governance state", () => {
    /** @scenario "Org admin with no governance state stays on project (does not jump to /governance)" */
    it("stays on the project home", () => {
      const result = personaHomes.resolve({
        ...baseInput,
        hasOrganizationManagePermission: true,
        isEnterprise: true,
        firstProjectSlug: "carol-team-prod",
      });

      expect(result.destination).toBe("/carol-team-prod");
      expect(result.destination).not.toBe("/governance");
    });
  });

  describe("when an Enterprise org admin's org has governance ingest", () => {
    /** @scenario "Org admin on Enterprise plan with governance ingest active → /governance" */
    it("lands on /governance as persona 4", () => {
      const result = personaHomes.resolve({
        ...baseInput,
        hasOrganizationManagePermission: true,
        isEnterprise: true,
        setupState: withIngest,
      });

      expect(result.destination).toBe("/governance");
    });
  });

  describe("when the org does not have the governance UI", () => {
    /** @scenario "Personal-VK user in a non-governance org → project home, not /coding-agents" */
    it("sends a personal-key user to the project home", () => {
      const result = personaHomes.resolve({
        ...baseInput,
        hasGovernanceUi: false,
        setupState: withPersonalKey,
        firstProjectSlug: "jane-team-prod",
      });

      expect(result.destination).toBe("/jane-team-prod");
      expect(result.destination).not.toBe("/coding-agents");
    });

    /** @scenario "Would-be governance admin in a non-governance org → project home, not /governance" */
    it("sends a would-be governance admin to the project home", () => {
      const result = personaHomes.resolve({
        ...baseInput,
        hasGovernanceUi: false,
        hasOrganizationManagePermission: true,
        isEnterprise: true,
        setupState: withIngest,
        firstProjectSlug: "carol-team-prod",
      });

      expect(result.destination).toBe("/carol-team-prod");
      expect(result.destination).not.toBe("/governance");
    });

    /** @scenario "Non-governance org member with no projects → onboarding, not the gated /coding-agents" */
    it("sends an administrator with no projects to onboarding", () => {
      const result = personaHomes.resolve({
        ...baseInput,
        hasGovernanceUi: false,
        hasOrganizationManagePermission: true,
      });

      expect(result.destination).toBe("/onboarding/welcome");
      expect(result.destination).not.toBe("/coding-agents");
    });
  });

  describe("when the user pinned a home path", () => {
    /** @scenario "A user-pinned lastHomePath wins over persona detection" */
    /** @scenario "User pin overrides auto-detected persona destination" */
    it("returns the pin over the persona's default", () => {
      const result = personaHomes.resolve({
        ...baseInput,
        setupState: withPersonalKey,
        firstProjectSlug: "alex-team-prod",
        userLastHomePath: "/alex-team-prod",
      });

      expect(result.destination).toBe("/alex-team-prod");
      expect(result.isOverride).toBe(true);
    });
  });

  describe("when the setup state could not be read", () => {
    /** @scenario "setupState query failure → resolver falls back to default project home" */
    it("falls back to the first project without throwing", () => {
      const result = personaHomes.resolveSafe({ firstProjectSlug: "team-prod" });

      expect(result.destination).toBe("/team-prod");
    });

    /** @scenario "User has no project membership AND setupState fails → resolver falls back to /coding-agents" */
    it("falls back to /coding-agents for a Developer who belongs to no project either", () => {
      const unreadable = {
        firstProjectSlug: null,
        hasCodingAgentSeat: true,
        get setupState(): never {
          throw new Error("setupState could not be read");
        },
      };

      const result = personaHomes.resolveSafe(unreadable);

      expect(result.destination).toBe("/coding-agents");
    });
  });
});
