/**
 * @vitest-environment jsdom
 *
 * The line under the tool calls row that says what dropping them covers.
 */
import {
  type DataPrivacyScopeAvailable,
  PLATFORM_DEFAULT_DATA_PRIVACY,
} from "@langwatch/data-privacy-contract";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DROPPED_TOOL_CALLS_NOTE } from "../../../model/data-privacy-labels.ts";
import { PrivacyRuleDrawer } from "../privacy-rule-drawer.tsx";

const available: DataPrivacyScopeAvailable = {
  organization: { id: "org-1", name: "Acme" },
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
    /** @scenario The privacy rule drawer says what dropping tool calls covers */
    it("shows what the drop covers", async () => {
      await choose({ category: "Tool calls", disposition: "Dropped" });

      expect(await screen.findByText(DROPPED_TOOL_CALLS_NOTE)).toBeInTheDocument();
    });
  });

  describe("when tool calls are Restricted", () => {
    it("does not show the note", async () => {
      await choose({ category: "Tool calls", disposition: "Restricted" });

      expect(screen.queryByText(DROPPED_TOOL_CALLS_NOTE)).not.toBeInTheDocument();
    });
  });

  describe("when input is Dropped", () => {
    it("does not show the note", async () => {
      await choose({ category: "Input", disposition: "Dropped" });

      expect(screen.queryByText(DROPPED_TOOL_CALLS_NOTE)).not.toBeInTheDocument();
    });
  });
});
