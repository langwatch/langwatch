/**
 * @vitest-environment jsdom
 *
 * The line under the tool calls row that says which formats dropping them covers.
 * Spec: modules/data-privacy/specs/span-content-drop.feature
 */
import {
  type DataPrivacyScopeAvailable,
  PLATFORM_DEFAULT_DATA_PRIVACY,
} from "@langwatch/data-privacy-contract";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PrivacyRuleDrawer } from "../privacy-rule-drawer.tsx";

const NOTE =
  "Removes the input and output of tool steps and, from model messages, tool and function messages, tool_calls and function_call fields, and tool parts such as tool_use, tool_result, toolUse, functionCall and function_call items. Other shapes can still keep tool values.";

const available: DataPrivacyScopeAvailable = {
  organization: { id: "org-1", name: "ACME" },
  departments: [],
  teams: [{ id: "team-1", name: "Platform" }],
  projects: [{ id: "proj-1", name: "Web App", teamId: "team-1" }],
};

async function choose({ category, disposition }: { category: string; disposition: string }) {
  renderWithDesignSystem(
    <PrivacyRuleDrawer
      open={true}
      editingRule={null}
      onClose={vi.fn()}
      available={available}
      audienceOptions={{ groups: [], apiKeys: [], canAddApiKeys: false }}
      effectiveTeam={PLATFORM_DEFAULT_DATA_PRIVACY}
      effectiveOrganization={PLATFORM_DEFAULT_DATA_PRIVACY}
      projectId="proj-1"
      isSaving={false}
      onSave={vi.fn()}
      scopePicker={() => <div data-testid="scope-picker" />}
    />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByLabelText(category));
  await user.click(await screen.findByRole("option", { name: new RegExp(`^${disposition}`) }));
}

describe("PrivacyRuleDrawer dropped tool calls note", () => {
  afterEach(cleanup);

  describe("when tool calls are Dropped", () => {
    /** @scenario "The privacy rule drawer says which tool call formats Dropped covers" */
    it("shows what the drop covers and links to the docs", async () => {
      await choose({ category: "Tool calls", disposition: "Dropped" });

      const link = await screen.findByRole("link", { name: "See the docs" });
      expect(link.parentElement).toHaveTextContent(`${NOTE} See the docs`);
      expect(link).toHaveAttribute("href", "https://langwatch.ai/docs/platform/data-privacy");
      expect(link).toHaveAttribute("target", "_blank");
    });
  });

  describe("when tool calls are Restricted", () => {
    it("does not show the note", async () => {
      await choose({ category: "Tool calls", disposition: "Restricted" });

      expect(screen.queryByText(NOTE, { exact: false })).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "See the docs" })).not.toBeInTheDocument();
    });
  });

  describe("when input is Dropped", () => {
    it("does not show the note", async () => {
      await choose({ category: "Input", disposition: "Dropped" });

      expect(screen.queryByText(NOTE, { exact: false })).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "See the docs" })).not.toBeInTheDocument();
    });
  });
});
