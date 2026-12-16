import {
  type DataPrivacyRule,
  type DataPrivacyScopeAvailable,
  type Disposition,
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
/**
 * @vitest-environment jsdom
 *
 * Tests that the privacy rule drawer handles "Inherit" correctly: new rules
 * start with all fields inherited and show resolved values for inherited fields.
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PrivacyRuleDrawer } from "../privacy-rule-drawer.tsx";

const PROJECT_ID = "proj-1";

const available: DataPrivacyScopeAvailable = {
  organization: { id: "org-1", name: "Acme" },
  departments: [],
  teams: [{ id: "team-1", name: "Platform" }],
  projects: [{ id: PROJECT_ID, name: "Web App", teamId: "team-1" }],
};

function baseline(
  categoryDispositions: Partial<Record<keyof ResolvedDataPrivacy["categories"], Disposition>> = {},
): ResolvedDataPrivacy {
  const cat = (disposition: Disposition) => ({
    disposition,
    audience: { ...PLATFORM_DEFAULT_DATA_PRIVACY.categories.input.audience },
  });
  return {
    categories: {
      input: cat(categoryDispositions.input ?? "capture"),
      output: cat(categoryDispositions.output ?? "capture"),
      system: cat(categoryDispositions.system ?? "capture"),
      tools: cat(categoryDispositions.tools ?? "capture"),
    },
    pii: { level: "essential", entities: [], exceptPatterns: [] },
    secrets: { enabled: true, customPatterns: [] },
    customAttributes: [],
  };
}

function renderDrawer({
  editingRule = null,
  effectiveTeam = baseline(),
  effectiveTeams,
  effectiveProjects,
  effectiveOrganization = baseline(),
  projectId = PROJECT_ID,
  drawerAvailable = available,
}: {
  editingRule?: DataPrivacyRule | null;
  effectiveTeam?: ResolvedDataPrivacy;
  effectiveTeams?: Record<string, ResolvedDataPrivacy>;
  effectiveProjects?: Record<string, ResolvedDataPrivacy>;
  effectiveOrganization?: ResolvedDataPrivacy;
  projectId?: string | null;
  drawerAvailable?: DataPrivacyScopeAvailable;
} = {}) {
  return renderWithDesignSystem(
    <PrivacyRuleDrawer
      open={true}
      editingRule={editingRule}
      onClose={vi.fn()}
      available={drawerAvailable}
      audienceOptions={{ groups: [], apiKeys: [], canAddApiKeys: false }}
      effectiveTeam={effectiveTeam}
      effectiveTeams={effectiveTeams}
      effectiveProjects={effectiveProjects}
      effectiveOrganization={effectiveOrganization}
      projectId={projectId}
      isSaving={false}
      onSave={vi.fn()}
      scopePicker={() => <div data-testid="scope-picker" />}
    />,
  );
}

/** The visible value of a content-category select, read from its trigger. */
function categoryValue(label: string): string {
  return screen.getByLabelText(label).textContent ?? "";
}

describe("PrivacyRuleDrawer inherit controls", () => {
  afterEach(cleanup);

  describe("when adding a brand-new rule", () => {
    /** @scenario A new rule starts with every setting inheriting */
    it("starts every content category, PII, and secrets on Inherit", () => {
      renderDrawer();

      expect(categoryValue("Input")).toContain("Inherit");
      expect(categoryValue("Output")).toContain("Inherit");
      expect(categoryValue("System instructions")).toContain("Inherit");
      expect(categoryValue("Tool calls")).toContain("Inherit");
      expect(categoryValue("Secrets redaction")).toContain("Inherit");
      expect(categoryValue("PII redaction")).toContain("Inherit");
    });

    /** @scenario Every control offers Inherit as a choice */
    it("offers Inherit on every category, PII, and secrets control", async () => {
      renderDrawer();

      for (const label of [
        "Input",
        "Output",
        "System instructions",
        "Tool calls",
        "Secrets redaction",
        "PII redaction",
      ]) {
        expect(categoryValue(label)).toContain("Inherit");
      }

      await userEvent.setup().click(screen.getByLabelText("PII redaction"));
      for (const name of ["Inherit", "Off", "Essential", "Strict", "Custom"]) {
        expect(
          await screen.findByRole("option", { name: new RegExp(`^${name}`) }),
        ).toBeInTheDocument();
      }
    });
  });

  describe("when adding a rule at the organization scope", () => {
    /** @scenario At the organization scope, Inherit resolves to the platform default */
    it("shows every inheriting control resolving to the platform default", () => {
      renderDrawer({
        editingRule: {
          scopeType: "ORGANIZATION",
          scopeId: "org-1",
          personalOnly: false,
          name: "Acme",
          config: {},
        },
      });

      expect(screen.getAllByText("Inherits Captured")).toHaveLength(4);
      expect(screen.getByText("Inherits Essential")).toBeInTheDocument();
      expect(screen.getByText("Inherits On")).toBeInTheDocument();
    });
  });

  describe("when a project rule is opened from the organization page", () => {
    /** @scenario "A project rule picked on the organization page shows what that project inherits" */
    it("shows the value the project inherits from its own team", () => {
      renderDrawer({
        projectId: null,
        // The organization read's single team baseline is the organization's own.
        effectiveTeam: baseline({ input: "restrict" }),
        effectiveOrganization: baseline({ input: "restrict" }),
        effectiveTeams: { support: baseline({ input: "capture" }) },
        drawerAvailable: {
          ...available,
          teams: [{ id: "support", name: "Support" }],
          projects: [{ id: "helpdesk", name: "Helpdesk", teamId: "support" }],
        },
        editingRule: {
          scopeType: "PROJECT",
          scopeId: "helpdesk",
          personalOnly: false,
          name: "Helpdesk",
          config: {},
        },
      });

      expect(screen.getAllByText("Inherits Captured")).toHaveLength(4);
      expect(screen.queryByText("Inherits Restricted")).not.toBeInTheDocument();
    });
  });

  describe("when a project rule is opened for a project whose department captures input", () => {
    /** @scenario "A project rule picked on the organization page inherits through the project's department" */
    it("shows what the project inherits through its department, not its team", () => {
      renderDrawer({
        projectId: null,
        effectiveTeam: baseline({ input: "restrict" }),
        effectiveOrganization: baseline({ input: "restrict" }),
        effectiveTeams: { platform: baseline({ input: "restrict" }) },
        effectiveProjects: { "web-app": baseline({ input: "capture" }) },
        drawerAvailable: {
          ...available,
          teams: [{ id: "platform", name: "Platform" }],
          projects: [{ id: "web-app", name: "Web app", teamId: "platform" }],
        },
        editingRule: {
          scopeType: "PROJECT",
          scopeId: "web-app",
          personalOnly: false,
          name: "Web app",
          config: {},
        },
      });

      expect(screen.getAllByText("Inherits Captured")).toHaveLength(4);
      expect(screen.queryByText("Inherits Restricted")).not.toBeInTheDocument();
    });
  });

  describe("when adding a rule under a parent that drops input", () => {
    /** @scenario An inherited setting shows the value it resolves to */
    it("shows the dropped value next to the inheriting input control", () => {
      renderDrawer({ effectiveTeam: baseline({ input: "drop" }) });

      expect(screen.getByText("Inherits Dropped")).toBeInTheDocument();
    });
  });

  describe("when editing a rule that only drops input", () => {
    /** @scenario Editing a rule shows unset fields as Inherit, not as a concrete default */
    it("shows input as Dropped and the rest as Inherit", () => {
      renderDrawer({
        editingRule: {
          scopeType: "PROJECT",
          scopeId: PROJECT_ID,
          personalOnly: false,
          name: "Web App",
          config: { categories: { input: { disposition: "drop" } } },
        },
      });

      expect(categoryValue("Input")).toContain("Dropped");
      expect(categoryValue("Output")).toContain("Inherit");
      expect(categoryValue("System instructions")).toContain("Inherit");
      expect(categoryValue("Tool calls")).toContain("Inherit");
      expect(categoryValue("Output")).not.toContain("Captured");
    });
  });

  describe("when editing a rule that sets strict PII", () => {
    /** @scenario Editing a rule that only sets PII leaves secrets inheriting */
    it("shows the PII level as the explicit choice, secrets still inheriting", () => {
      renderDrawer({
        editingRule: {
          scopeType: "PROJECT",
          scopeId: PROJECT_ID,
          personalOnly: false,
          name: "Web App",
          config: { pii: { level: "strict" } },
        },
      });

      expect(categoryValue("PII redaction")).toContain("Strict");
      expect(categoryValue("Secrets redaction")).toContain("Inherit");
      const secretsSection = screen.getByLabelText("Secrets redaction");
      expect(within(secretsSection).queryByText("Captured")).toBeNull();
    });
  });
});
