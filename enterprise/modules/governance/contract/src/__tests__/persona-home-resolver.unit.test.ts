/**
 * Unit tests for the pure persona resolver (input/output matrix without DB).
 * Integration tests (Prisma, tRPC, getUsageStats) are in personaResolver.tRPC.integration.test.ts.
 * Spec: specs/ai-gateway/governance/persona-home-resolver.feature
 */
import { describe, expect, it } from "vitest";

import {
  PersonaHomeResolverService,
  type PersonaResolverInput,
} from "../features/personal/persona-home.ts";

const personaHomes = PersonaHomeResolverService.create();
const resolvePersonaHome = personaHomes.resolve.bind(personaHomes);
const resolvePersonaHomeSafe = personaHomes.resolveSafe.bind(personaHomes);

const baseInput: PersonaResolverInput = {
  // ADR-038 I1: null = legacy org. Every pre-existing case below must pass
  // unchanged with this line as the ONLY fixture edit — that is the
  // bit-identity proof for intent-less orgs.
  organizationIntent: null,
  userLastHomePath: null,
  setupState: {
    hasPersonalVKs: false,
    hasIngestionSources: false,
    hasRecentActivity: false,
  },
  hasApplicationTraces: false,
  hasOrganizationManagePermission: false,
  isEnterprise: false,
  // The persona 1/2/4 destinations (/coding-agents, /governance) only exist for orgs
  // with the governance UI flag; default the fixture to enabled so those
  // matrices read cleanly. The gate is exercised explicitly below.
  hasGovernanceUi: true,
  firstProjectSlug: null,
  planHome: null,
  hasCodingAgentSeat: false,
  waitingRoom: null,
};

describe("resolvePersonaHome", () => {
  describe("given a personal-only user (persona 1)", () => {
    it("returns /coding-agents when user has personal VK and no project membership", () => {
      const result = resolvePersonaHome({
        ...baseInput,
        hasCodingAgentSeat: true,
        setupState: { ...baseInput.setupState, hasPersonalVKs: true },
        firstProjectSlug: null,
      });
      expect(result.persona).toBe("personal_only");
      expect(result.destination).toBe("/coding-agents");
      expect(result.isOverride).toBe(false);
    });
  });

  describe("given a mixed persona with both personal VK and project membership (persona 2)", () => {
    it("returns /coding-agents when user has both personal VK and project membership", () => {
      const result = resolvePersonaHome({
        ...baseInput,
        hasCodingAgentSeat: true,
        setupState: { ...baseInput.setupState, hasPersonalVKs: true },
        firstProjectSlug: "team-prod",
      });
      expect(result.persona).toBe("mixed");
      expect(result.destination).toBe("/coding-agents");
    });
  });

  describe("given a project-only LLMOps persona (persona 3, must not regress)", () => {
    /** @scenario "Governance owns its persona-home decision" */
    it("returns /<projectSlug> when user has project but no personal VK", () => {
      const result = resolvePersonaHome({
        ...baseInput,
        hasApplicationTraces: true,
        firstProjectSlug: "team-prod",
      });
      expect(result.persona).toBe("project_only");
      expect(result.destination).toBe("/team-prod");
    });

    it("regression invariant — org admin on Enterprise but no governance state stays project_only", () => {
      const result = resolvePersonaHome({
        ...baseInput,
        hasApplicationTraces: true,
        hasOrganizationManagePermission: true,
        isEnterprise: true,
        // Critical: hasIngestionSources=false → does NOT route to /governance
        setupState: {
          ...baseInput.setupState,
          hasIngestionSources: false,
        },
        firstProjectSlug: "team-prod",
      });
      expect(result.persona).toBe("project_only");
      expect(result.destination).toBe("/team-prod");
      expect(result.destination).not.toBe("/governance");
    });
  });

  describe("given a governance-admin persona (persona 4)", () => {
    /** @scenario "Governance owns its persona-home decision" */
    it("returns /governance when admin + Enterprise + hasIngestionSources all true", () => {
      const result = resolvePersonaHome({
        ...baseInput,
        hasOrganizationManagePermission: true,
        isEnterprise: true,
        setupState: {
          ...baseInput.setupState,
          hasIngestionSources: true,
        },
      });
      expect(result.persona).toBe("governance_admin");
      expect(result.destination).toBe("/governance");
    });

    it("does NOT route to /governance when not Enterprise", () => {
      const result = resolvePersonaHome({
        ...baseInput,
        hasOrganizationManagePermission: true,
        isEnterprise: false,
        setupState: {
          ...baseInput.setupState,
          hasIngestionSources: true,
        },
        firstProjectSlug: "team-prod",
      });
      expect(result.destination).not.toBe("/governance");
    });

    it("does NOT route to /governance when no manage permission", () => {
      const result = resolvePersonaHome({
        ...baseInput,
        hasOrganizationManagePermission: false,
        isEnterprise: true,
        setupState: {
          ...baseInput.setupState,
          hasIngestionSources: true,
        },
        firstProjectSlug: "team-prod",
      });
      expect(result.destination).not.toBe("/governance");
    });
  });

  describe("given the user pinned a home path", () => {
    it("returns userLastHomePath when set, regardless of persona", () => {
      const result = resolvePersonaHome({
        ...baseInput,
        userLastHomePath: "/team-prod",
        setupState: { ...baseInput.setupState, hasPersonalVKs: true },
        firstProjectSlug: "team-prod",
      });
      expect(result.destination).toBe("/team-prod");
      expect(result.isOverride).toBe(true);
      // Persona is still detected even when overridden
      expect(result.persona).toBe("mixed");
    });
  });

  describe("when the org does not have the governance UI flag", () => {
    it("routes a personal-VK customer to the project home instead of /coding-agents", () => {
      const result = resolvePersonaHome({
        ...baseInput,
        hasGovernanceUi: false,
        setupState: { ...baseInput.setupState, hasPersonalVKs: true },
        firstProjectSlug: "team-prod",
      });
      // Persona is still detected (mixed: personal VK + project), but /coding-agents is
      // flag-gated and 404s, so the destination falls back to the project
      // home — this is the impersonated-customer case.
      expect(result.persona).toBe("mixed");
      expect(result.destination).toBe("/team-prod");
      expect(result.governanceUiEnabled).toBe(false);
    });

    it("does NOT route a would-be governance admin to /governance", () => {
      const result = resolvePersonaHome({
        ...baseInput,
        hasGovernanceUi: false,
        hasOrganizationManagePermission: true,
        isEnterprise: true,
        setupState: { ...baseInput.setupState, hasIngestionSources: true },
        firstProjectSlug: "team-prod",
      });
      expect(result.destination).toBe("/team-prod");
      expect(result.destination).not.toBe("/governance");
    });

    it("routes a member with no projects to onboarding, not the gated /coding-agents", () => {
      const result = resolvePersonaHome({
        ...baseInput,
        hasGovernanceUi: false,
        firstProjectSlug: null,
      });
      // /coding-agents is flag-gated and 404s here, so there is no usable personal home;
      // send the user to the recoverable onboarding bootstrap instead.
      expect(result.destination).toBe("/onboarding/welcome");
      expect(result.destination).not.toBe("/coding-agents");
    });

    it("still honors an explicit user pin even when the flag is off", () => {
      const result = resolvePersonaHome({
        ...baseInput,
        hasGovernanceUi: false,
        userLastHomePath: "/coding-agents",
        setupState: { ...baseInput.setupState, hasPersonalVKs: true },
        firstProjectSlug: "team-prod",
      });
      // A pin can only have been set while the surface was reachable; keep it.
      expect(result.destination).toBe("/coding-agents");
      expect(result.isOverride).toBe(true);
    });
  });

  describe("when the organization has a primary intent (ADR-038)", () => {
    /** @scenario "Agent-governance organization lands a Developer seat on the personal usage page" */
    it("lands a Developer seat in an AGENT_GOVERNANCE org on /coding-agents", () => {
      const result = resolvePersonaHome({
        ...baseInput,
        hasCodingAgentSeat: true,
        organizationIntent: "AGENT_GOVERNANCE",
        firstProjectSlug: "team-prod",
      });
      expect(result.destination).toBe("/coding-agents");
      expect(result.intentPinned).toBe(true);
      expect(result.isOverride).toBe(false);
    });

    /** @scenario "Agent-governance organization lands its other members on governance or their project" */
    it("lands other AGENT_GOVERNANCE members on /governance or their project", () => {
      const admin = resolvePersonaHome({
        ...baseInput,
        organizationIntent: "AGENT_GOVERNANCE",
        hasOrganizationManagePermission: true,
        firstProjectSlug: "team-prod",
      });
      const member = resolvePersonaHome({
        ...baseInput,
        organizationIntent: "AGENT_GOVERNANCE",
        setupState: { ...baseInput.setupState, hasPersonalVKs: true },
        firstProjectSlug: "team-prod",
      });
      expect(admin.destination).toBe("/governance");
      expect(member.destination).toBe("/team-prod");
    });

    /** @scenario "LLMOps organization lands on the project home" */
    it("lands an LLM_OPS org on the project home", () => {
      const result = resolvePersonaHome({
        ...baseInput,
        organizationIntent: "LLM_OPS",
        setupState: { ...baseInput.setupState, hasPersonalVKs: true },
        firstProjectSlug: "team-prod",
      });
      // Personal VK would make this persona "mixed" (/coding-agents) — intent wins.
      expect(result.destination).toBe("/team-prod");
      expect(result.intentPinned).toBe(true);
    });

    /** @scenario "An explicit user pin does not override the organization intent" */
    it("beats an explicit user pin", () => {
      const result = resolvePersonaHome({
        ...baseInput,
        organizationIntent: "LLM_OPS",
        userLastHomePath: "/coding-agents",
        firstProjectSlug: "team-prod",
      });
      expect(result.destination).toBe("/team-prod");
      expect(result.isOverride).toBe(false);
      expect(result.intentPinned).toBe(true);
    });

    it("ignores governance-admin signals under an LLM_OPS intent", () => {
      const result = resolvePersonaHome({
        ...baseInput,
        organizationIntent: "LLM_OPS",
        hasOrganizationManagePermission: true,
        isEnterprise: true,
        setupState: { ...baseInput.setupState, hasIngestionSources: true },
        firstProjectSlug: "team-prod",
      });
      expect(result.destination).toBe("/team-prod");
      expect(result.destination).not.toBe("/governance");
    });

    /** @scenario "Agent-governance intent with governance disabled falls back to the project home" */
    it("falls back to the project home when AGENT_GOVERNANCE is kill-switched off (I8)", () => {
      const result = resolvePersonaHome({
        ...baseInput,
        organizationIntent: "AGENT_GOVERNANCE",
        hasGovernanceUi: false,
        firstProjectSlug: "team-prod",
      });
      expect(result.destination).toBe("/team-prod");
      expect(result.destination).not.toBe("/coding-agents");
      // Still intent-pinned: the client must not re-flip the kind either.
      expect(result.intentPinned).toBe(true);
    });

    it("sends an LLM_OPS org with no project to settings, never the governance /coding-agents", () => {
      const result = resolvePersonaHome({
        ...baseInput,
        organizationIntent: "LLM_OPS",
        firstProjectSlug: null,
      });
      expect(result.destination).toBe("/settings");
      expect(result.intentPinned).toBe(true);
    });

    it("sends a kill-switched governance org with no project to settings, never onboarding", () => {
      // Regression: /onboarding/welcome here loops — the welcome screen
      // treats an intent-set org as onboarded and pushes back to "/".
      const result = resolvePersonaHome({
        ...baseInput,
        organizationIntent: "AGENT_GOVERNANCE",
        hasGovernanceUi: false,
        firstProjectSlug: null,
      });
      expect(result.destination).toBe("/settings");
      expect(result.destination).not.toBe("/onboarding/welcome");
      expect(result.destination).not.toBe("/coding-agents");
    });

    it("keeps intentPinned false on every intent-less path", () => {
      const plain = resolvePersonaHome({ ...baseInput });
      const pinned = resolvePersonaHome({
        ...baseInput,
        userLastHomePath: "/coding-agents",
      });
      expect(plain.intentPinned).toBe(false);
      expect(pinned.intentPinned).toBe(false);
    });

    /** @scenario "Each organization routes by its own intent" */
    it("routes each organization by its own intent value", () => {
      const governanceOrg = resolvePersonaHome({
        ...baseInput,
        hasCodingAgentSeat: true,
        organizationIntent: "AGENT_GOVERNANCE",
        firstProjectSlug: "team-prod",
      });
      const llmOpsOrg = resolvePersonaHome({
        ...baseInput,
        organizationIntent: "LLM_OPS",
        firstProjectSlug: "team-prod",
      });
      expect(governanceOrg.destination).toBe("/coding-agents");
      expect(llmOpsOrg.destination).toBe("/team-prod");
    });
  });

  describe("when the organization has no intent (legacy orgs, ADR-038 I1)", () => {
    /** @scenario "Every legacy persona resolves as it does today" */
    it("resolves every legacy persona exactly as before the intent column existed", () => {
      const personalOnly = resolvePersonaHome({
        ...baseInput,
        hasCodingAgentSeat: true,
        setupState: { ...baseInput.setupState, hasPersonalVKs: true },
      });
      const mixed = resolvePersonaHome({
        ...baseInput,
        hasCodingAgentSeat: true,
        setupState: { ...baseInput.setupState, hasPersonalVKs: true },
        firstProjectSlug: "team-prod",
      });
      const projectOnly = resolvePersonaHome({
        ...baseInput,
        hasApplicationTraces: true,
        firstProjectSlug: "team-prod",
      });
      const governanceAdmin = resolvePersonaHome({
        ...baseInput,
        hasOrganizationManagePermission: true,
        isEnterprise: true,
        setupState: { ...baseInput.setupState, hasIngestionSources: true },
      });

      expect(personalOnly.destination).toBe("/coding-agents");
      expect(mixed.destination).toBe("/coding-agents");
      expect(projectOnly.destination).toBe("/team-prod");
      expect(governanceAdmin.destination).toBe("/governance");
      for (const result of [personalOnly, mixed, projectOnly, governanceAdmin]) {
        expect(result.intentPinned).toBe(false);
      }
    });

    /** @scenario "Legacy organizations keep pin and stickiness behavior" */
    it("keeps the explicit pin override exactly as today for intent-less orgs", () => {
      const result = resolvePersonaHome({
        ...baseInput,
        userLastHomePath: "/team-prod",
        setupState: { ...baseInput.setupState, hasPersonalVKs: true },
        firstProjectSlug: "team-prod",
      });
      expect(result.destination).toBe("/team-prod");
      expect(result.isOverride).toBe(true);
    });
  });

  describe("given persona is project_only with no project slug", () => {
    it("returns /coding-agents for a Developer seat with no project", () => {
      const result = resolvePersonaHome({
        ...baseInput,
        hasCodingAgentSeat: true,
        firstProjectSlug: null,
      });
      expect(result.persona).toBe("project_only");
      expect(result.destination).toBe("/coding-agents");
    });
  });
});

describe("resolvePersonaHomeSafe", () => {
  it("falls back to project_only home when given partial input", () => {
    const result = resolvePersonaHomeSafe({
      firstProjectSlug: "team-prod",
    });
    expect(result.persona).toBe("project_only");
    expect(result.destination).toBe("/team-prod");
  });

  it("falls back to onboarding when partial input has no project slug and no governance UI", () => {
    const result = resolvePersonaHomeSafe({
      firstProjectSlug: null,
    });
    // hasGovernanceUi defaults to false, so /coding-agents would 404 — route to the
    // recoverable onboarding bootstrap instead.
    expect(result.persona).toBe("project_only");
    expect(result.destination).toBe("/onboarding/welcome");
  });

  it("falls back to /coding-agents when no project slug but the governance UI is enabled", () => {
    const result = resolvePersonaHomeSafe({
      firstProjectSlug: null,
      hasGovernanceUi: true,
      hasCodingAgentSeat: true,
    });
    expect(result.destination).toBe("/coding-agents");
  });

  it("preserves the LLMOps majority experience on missing signals", () => {
    const result = resolvePersonaHomeSafe({
      firstProjectSlug: "team-prod",
      // Everything else defaulted to false / null — simulates a stale
      // setupState response
    });
    expect(result.destination).toBe("/team-prod");
    expect(result.destination).not.toBe("/governance");
    expect(result.destination).not.toBe("/coding-agents");
  });

  /** @scenario "The resolution carries the same project slug it routed with" */
  it("echoes the caller's (already-filtered) firstProjectSlug on every path", () => {
    // A picker offering a "project home" option must read this rather than
    // a second, unfiltered query — see home-page-picker.tsx.
    expect(resolvePersonaHomeSafe({ firstProjectSlug: "team-prod" }).firstProjectSlug).toBe(
      "team-prod",
    );
    expect(resolvePersonaHomeSafe({ firstProjectSlug: null }).firstProjectSlug).toBeNull();
    expect(
      resolvePersonaHome({ ...baseInput, firstProjectSlug: "team-prod" }).firstProjectSlug,
    ).toBe("team-prod");
  });
});

describe("given a Billing-only member (planHome set, ADR-205)", () => {
  const payer: PersonaResolverInput = { ...baseInput, planHome: "/settings/subscription" };

  /** @scenario "The home page sends someone who only pays to the plan page" */
  it("goes to the plan page whatever the coding-agents flag, intent or org-wide keys say", () => {
    const cases: PersonaResolverInput[] = [
      payer,
      { ...payer, hasGovernanceUi: false },
      { ...payer, organizationIntent: "LLM_OPS" },
      { ...payer, organizationIntent: "AGENT_GOVERNANCE" },
      { ...payer, setupState: { ...payer.setupState, hasPersonalVKs: true } },
      { ...payer, planHome: "/settings/license" },
    ];
    expect(cases.map((input) => resolvePersonaHome(input).destination)).toEqual([
      "/settings/subscription",
      "/settings/subscription",
      "/settings/subscription",
      "/settings/subscription",
      "/settings/subscription",
      "/settings/license",
    ]);
  });

  it("answers as an override, so a pin or a remembered product cannot beat it", () => {
    const pinned = resolvePersonaHome({ ...payer, userLastHomePath: "/coding-agents" });
    expect(pinned.destination).toBe("/settings/subscription");
    expect(pinned.isOverride).toBe(true);
  });

  it("changes nothing for a reader with no planHome", () => {
    expect(resolvePersonaHome({ ...baseInput, hasCodingAgentSeat: true }).destination).toBe(
      "/coding-agents",
    );
    expect(resolvePersonaHome({ ...baseInput, hasGovernanceUi: false }).destination).toBe(
      "/onboarding/welcome",
    );
  });
});
