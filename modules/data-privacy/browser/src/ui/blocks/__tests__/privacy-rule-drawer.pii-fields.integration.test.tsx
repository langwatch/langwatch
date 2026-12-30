/**
 * @vitest-environment jsdom
 * The drawer's deep detection fields and skipped categories at the Strict level.
 * Spec: modules/data-privacy/specs/pii-model-field-scope.feature
 */
import {
  type DataPrivacyRule,
  type DataPrivacyScopeAvailable,
  PLATFORM_DEFAULT_DATA_PRIVACY,
} from "@langwatch/data-privacy-contract";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RULE_BASED_LIMIT } from "../../../model/pii-redaction-level-offer.ts";
import { PII_FIELDS_CUSTOM_FLOOR_NOTE, PII_FIELDS_FLOOR_NOTE } from "../pii-model-field-list.tsx";
import { PrivacyRuleDrawer } from "../privacy-rule-drawer.tsx";

const available: DataPrivacyScopeAvailable = {
  organization: { id: "org-1", name: "Acme" },
  departments: [],
  teams: [{ id: "team-1", name: "Platform" }],
  projects: [{ id: "proj-1", name: "Web App", teamId: "team-1" }],
};

function renderDrawer(onSave = vi.fn(), editingRule: DataPrivacyRule | null = null) {
  renderWithDesignSystem(
    <PrivacyRuleDrawer
      open={true}
      editingRule={editingRule}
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

const names = (count: number) => Array.from({ length: count }, (_, index) => `field_${index + 1}`);

function strictRuleWith(fields: string[]): DataPrivacyRule {
  return {
    scopeType: "PROJECT",
    scopeId: "proj-1",
    personalOnly: false,
    name: "Web App",
    config: { pii: { level: "strict", fields } },
  };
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

  // The rule arrives with its fields stored, so only the rows at the limit are typed.
  describe("when the rule already holds the most fields allowed", () => {
    /** @scenario "The drawer stops adding fields at the limit" */
    it("disables adding another field once 50 distinct names are entered", async () => {
      renderDrawer(vi.fn(), strictRuleWith(names(49)));
      const add = screen.getByRole("button", { name: /Add field/ });
      fireEvent.click(add);
      fireEvent.change(screen.getByLabelText("Deep detection field 50"), {
        target: { value: "field_50" },
      });

      expect((add as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByTestId("pii-fields-limit").textContent).toBe(
        "A rule holds at most 50 fields.",
      );
    });

    /** @scenario "The drawer stops adding fields at the limit" */
    it("counts a repeated name once", async () => {
      renderDrawer(vi.fn(), strictRuleWith(names(49)));
      const add = screen.getByRole("button", { name: /Add field/ });
      fireEvent.click(add);
      fireEvent.change(screen.getByLabelText("Deep detection field 50"), {
        target: { value: "field_49" },
      });

      expect((add as HTMLButtonElement).disabled).toBe(false);
      expect(screen.queryByTestId("pii-fields-limit")).toBeNull();
    });

    /** @scenario "The drawer stops adding fields at the limit" */
    it("refuses to save more than 50 distinct names", async () => {
      // 49 distinct names and a repeat leave room for a row; it and the repeat become new names.
      const onSave = renderDrawer(vi.fn(), strictRuleWith([...names(49), "field_49"]));
      const user = userEvent.setup();
      fireEvent.click(screen.getByRole("button", { name: /Add field/ }));
      fireEvent.change(screen.getByLabelText("Deep detection field 50"), {
        target: { value: "field_50" },
      });
      fireEvent.change(screen.getByLabelText("Deep detection field 51"), {
        target: { value: "field_51" },
      });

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

  describe("when the rule holds patterns staff set", () => {
    const readAround = {
      mode: "redact" as const,
      patterns: [
        { named: "sign_off" as const },
        {
          label: "File header",
          pattern: "File:",
          unit: "characters" as const,
          before: 0,
          after: 60,
        },
        { pattern: "Desk:", unit: "characters" as const, before: 0, after: 60 },
      ],
    };
    const rule: DataPrivacyRule = {
      ...strictRuleWith(["user_name"]),
      config: { pii: { level: "strict", fields: ["user_name"], readAround } },
    };

    /** @scenario "Saving another setting in the drawer keeps the patterns" */
    it("shows them read-only and saves them with the edited fields", async () => {
      const onSave = renderDrawer(vi.fn(), rule);
      const user = userEvent.setup();
      const shown = screen.getByTestId("pii-read-around");

      expect(shown.textContent).toMatch(/Sign-offs.*File header.*Desk:/);
      expect(shown.querySelector("input, button, textarea")).toBeNull();
      await user.click(screen.getByRole("checkbox", { name: "System instructions" }));
      await user.click(screen.getByRole("button", { name: "Save" }));

      expect(onSave).toHaveBeenCalledWith([{ scopeType: "PROJECT", scopeId: "proj-1" }], {
        pii: { level: "strict", fields: ["user_name"], skipCategories: ["system"], readAround },
      });
    });

    it("says the patterns are looked for in all text when no field is listed", () => {
      renderDrawer(vi.fn(), { ...rule, config: { pii: { level: "strict", readAround } } });

      expect(screen.getByTestId("pii-fields-note").textContent).toBe(
        "With no fields, deep detection looks for the patterns below in all text.",
      );
    });

    it("says counting leaves what deep detection reads as it is", () => {
      const counting = { ...readAround, mode: "count" as const };
      const pii = { level: "strict" as const, fields: ["user_name"], readAround: counting };
      renderDrawer(vi.fn(), { ...rule, config: { pii } });

      expect(screen.getByTestId("pii-read-around").textContent).toContain(
        "What deep detection reads stays the same.",
      );
    });

    /** @scenario "A rule without patterns shows none in the drawer" */
    it("shows nothing for a rule without patterns", () => {
      renderDrawer(vi.fn(), strictRuleWith([]));

      expect(screen.queryByTestId("pii-read-around")).toBeNull();
    });
  });

  describe("when the level is Custom", () => {
    /** @scenario "Custom with names ticked says which names the rule-based detector leaves" */
    it("says which scripts are not covered once names are ticked", async () => {
      renderDrawer();
      await choosePiiLevel("Custom");
      expect(screen.queryByText(RULE_BASED_LIMIT)).toBeNull();

      await userEvent.setup().click(screen.getByRole("checkbox", { name: "Person names" }));

      expect(screen.getByText(RULE_BASED_LIMIT)).toBeDefined();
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
