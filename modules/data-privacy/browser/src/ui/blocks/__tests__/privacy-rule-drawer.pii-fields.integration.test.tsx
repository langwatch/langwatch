/**
 * @vitest-environment jsdom
 * The drawer's deep detection fields and skipped categories at the Strict level.
 * Spec: modules/data-privacy/specs/pii-model-field-scope.feature
 */
import {
  type DataPrivacyScopeAvailable,
  PLATFORM_DEFAULT_DATA_PRIVACY,
} from "@langwatch/data-privacy-contract";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PII_FIELDS_CUSTOM_FLOOR_NOTE, PII_FIELDS_FLOOR_NOTE } from "../pii-model-field-list.tsx";
import { PrivacyRuleDrawer } from "../privacy-rule-drawer.tsx";

const available: DataPrivacyScopeAvailable = {
  organization: { id: "org-1", name: "Acme" },
  departments: [],
  teams: [{ id: "team-1", name: "Platform" }],
  projects: [{ id: "proj-1", name: "Web App", teamId: "team-1" }],
};

function renderDrawer(onSave = vi.fn()) {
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
      piiRedactionModelOffer={null}
      onSave={onSave}
      scopePicker={() => <div data-testid="scope-picker" />}
    />,
  );
  return onSave;
}

async function choosePiiLevel(name: "Essential" | "Strict" | "Custom") {
  const user = userEvent.setup();
  await user.click(screen.getByLabelText("PII redaction"));
  await user.click(await screen.findByRole("option", { name: new RegExp(`^${name}`) }));
}

describe("PrivacyRuleDrawer deep detection fields", () => {
  afterEach(cleanup);

  describe("when the admin sets Strict, adds two fields and skips system instructions", () => {
    /** @scenario "The rule drawer edits the fields and the skipped categories" */
    it("saves them on the rule and names the pattern-based floor", async () => {
      const onSave = renderDrawer();
      const user = userEvent.setup();

      await choosePiiLevel("Strict");
      expect(screen.getByTestId("pii-fields-note").textContent).toBe(
        "With no fields, deep detection reads all text.",
      );
      await user.click(screen.getByRole("button", { name: /Add field/ }));
      await user.type(screen.getByLabelText("Deep detection field 1"), "user_name");
      await user.click(screen.getByRole("button", { name: /Add field/ }));
      await user.type(screen.getByLabelText("Deep detection field 2"), " counterparty ");
      await user.click(screen.getByRole("checkbox", { name: "System instructions" }));

      expect(screen.getByTestId("pii-fields-note").textContent).toBe(PII_FIELDS_FLOOR_NOTE);
      await user.click(screen.getByRole("button", { name: "Save" }));

      expect(onSave).toHaveBeenCalledWith([{ scopeType: "PROJECT", scopeId: "proj-1" }], {
        pii: {
          level: "strict",
          fields: ["user_name", "counterparty"],
          skipCategories: ["system"],
        },
      });
    });
  });

  describe("when a field too long for Strict is left and the level becomes Essential", () => {
    /** @scenario "Fields left from Strict do not block saving another level" */
    it("saves the Essential rule without fields", async () => {
      const onSave = renderDrawer();
      const user = userEvent.setup();

      await choosePiiLevel("Strict");
      await user.click(screen.getByRole("button", { name: /Add field/ }));
      fireEvent.change(screen.getByLabelText("Deep detection field 1"), {
        target: { value: "x".repeat(129) },
      });
      await choosePiiLevel("Essential");
      await user.click(screen.getByRole("button", { name: "Save" }));

      expect(onSave).toHaveBeenCalledWith([{ scopeType: "PROJECT", scopeId: "proj-1" }], {
        pii: { level: "essential" },
      });
    });
  });

  // Fifty rows of typing per test outlast the default timeout on a busy runner.
  describe("when the rule already holds the most fields allowed", { timeout: 30_000 }, () => {
    /** @scenario "The drawer stops adding fields at the limit" */
    it("disables adding another field once 50 distinct names are entered", async () => {
      renderDrawer();
      await choosePiiLevel("Strict");
      const add = screen.getByRole("button", { name: /Add field/ });
      for (let count = 1; count <= 50; count++) {
        fireEvent.click(add);
        fireEvent.change(screen.getByLabelText(`Deep detection field ${count}`), {
          target: { value: `field_${count}` },
        });
      }

      expect((add as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByTestId("pii-fields-limit").textContent).toBe(
        "A rule holds at most 50 fields.",
      );
    });

    /** @scenario "The drawer stops adding fields at the limit" */
    it("counts a repeated name once", async () => {
      renderDrawer();
      await choosePiiLevel("Strict");
      const add = screen.getByRole("button", { name: /Add field/ });
      for (let count = 1; count <= 50; count++) {
        fireEvent.click(add);
        fireEvent.change(screen.getByLabelText(`Deep detection field ${count}`), {
          target: { value: `field_${Math.min(count, 49)}` },
        });
      }

      expect((add as HTMLButtonElement).disabled).toBe(false);
      expect(screen.queryByTestId("pii-fields-limit")).toBeNull();
    });

    /** @scenario "The drawer stops adding fields at the limit" */
    it("refuses to save more than 50 distinct names", async () => {
      const onSave = renderDrawer();
      const user = userEvent.setup();
      await choosePiiLevel("Strict");
      const add = screen.getByRole("button", { name: /Add field/ });
      for (let count = 1; count <= 51; count++) fireEvent.click(add);
      for (let count = 1; count <= 51; count++) {
        fireEvent.change(screen.getByLabelText(`Deep detection field ${count}`), {
          target: { value: `field_${count}` },
        });
      }

      await user.click(screen.getByRole("button", { name: "Save" }));
      expect(onSave).not.toHaveBeenCalled();
      expect(screen.getByTestId("pii-fields-limit").textContent).toBe(
        "A rule holds at most 50 fields.",
      );
    });
  });

  describe("when the level is Custom and a field is listed", () => {
    /** @scenario "The rule drawer edits the fields and the skipped categories" */
    it("names only the fast detection the rule selects as the floor", async () => {
      renderDrawer();
      const user = userEvent.setup();

      await choosePiiLevel("Custom");
      await user.click(screen.getByRole("button", { name: /Add field/ }));
      await user.type(screen.getByLabelText("Deep detection field 1"), "user_name");

      expect(screen.getByTestId("pii-fields-note").textContent).toBe(PII_FIELDS_CUSTOM_FLOOR_NOTE);
    });
  });

  describe("when the level is Essential", () => {
    it("offers no deep detection fields", async () => {
      renderDrawer();

      await choosePiiLevel("Essential");

      expect(screen.queryByTestId("pii-model-scope-fields")).toBeNull();
    });
  });
});
