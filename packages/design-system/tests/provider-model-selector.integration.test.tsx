/**
 * @vitest-environment jsdom
 * Queries scope to the listbox or trigger because `Select.HiddenSelect` mirrors every item as a
 * native `<option>` too. Binds specs/model-providers/custom-model-display-name.feature and
 * specs/model-providers/model-default-config-cascade.feature.
 */
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  INHERIT_SENTINEL,
  ProviderModelSelector,
  type ModelPickerOption,
} from "../src/components/scope/provider-model-selector.tsx";
import { renderWithDesignSystem } from "../src/testing/index.tsx";

// jsdom has no Element.scrollTo, which the select machine calls when an item is picked.
Element.prototype.scrollTo = () => undefined;

afterEach(() => cleanup());

const CUSTOM: ModelPickerOption = {
  label: "Ada Prod Model",
  value: "custom/gpt-5.1",
};
const MINI: ModelPickerOption = { label: "gpt-5-mini", value: "custom/gpt-5-mini" };
const LATEST: ModelPickerOption = {
  label: "Latest",
  value: "openai/latest",
  subtitle: "openai/gpt-5.2",
};

function renderSelector({
  options,
  ...props
}: { options: ModelPickerOption[] } & Partial<Parameters<typeof ProviderModelSelector>[0]>) {
  return renderWithDesignSystem(
    <ProviderModelSelector
      model=""
      query={{ data: options, isLoading: false }}
      onChange={vi.fn()}
      {...props}
    />,
  );
}

const listbox = () => screen.getByRole("listbox", { hidden: true });
const trigger = () => screen.getByRole("combobox");

describe("<ProviderModelSelector/>", () => {
  describe("given an option with a configured display name", () => {
    it("lists the item by its label, not the raw model id", () => {
      renderSelector({ options: [CUSTOM] });

      expect(within(listbox()).queryByText("Ada Prod Model")).not.toBeNull();
      expect(within(listbox()).queryByText("gpt-5.1")).toBeNull();
    });

    it("shows the label in the collapsed trigger when it is selected", () => {
      renderSelector({ options: [CUSTOM], model: CUSTOM.value });

      expect(within(trigger()).queryByText("Ada Prod Model")).not.toBeNull();
    });

    it("calls onChange with the model id, not the label", async () => {
      const onChange = vi.fn();
      renderSelector({ options: [CUSTOM], onChange });

      await userEvent.setup().click(trigger());
      await userEvent.setup().click(within(listbox()).getByText("Ada Prod Model"));

      expect(onChange).toHaveBeenCalledWith(CUSTOM.value);
    });

    it("keeps the item listed when the search matches the label", () => {
      renderSelector({ options: [CUSTOM] });

      fireEvent.change(screen.getByPlaceholderText("Search models"), { target: { value: "Ada" } });

      expect(within(listbox()).queryByText("Ada Prod Model")).not.toBeNull();
    });

    it("keeps the item listed when the search matches the raw model id", () => {
      renderSelector({ options: [CUSTOM] });

      fireEvent.change(screen.getByPlaceholderText("Search models"), {
        target: { value: "gpt-5.1" },
      });

      expect(within(listbox()).queryByText("Ada Prod Model")).not.toBeNull();
    });
  });

  describe("given registry options beside a renamed one", () => {
    it("lists every option by its own label", () => {
      renderSelector({ options: [CUSTOM, MINI] });

      expect(within(listbox()).queryByText("gpt-5-mini")).not.toBeNull();
      expect(within(listbox()).queryByText("Ada Prod Model")).not.toBeNull();
    });
  });

  describe("given an alias option with a resolved subtitle", () => {
    it("shows the alias label with the resolved model under it", () => {
      renderSelector({ options: [LATEST] });

      expect(within(listbox()).queryByText("Latest")).not.toBeNull();
      expect(within(listbox()).queryByText("openai/gpt-5.2")).not.toBeNull();
    });
  });

  describe("given options from several providers", () => {
    const OPENAI: ModelPickerOption = { label: "gpt-6-luna", value: "openai/gpt-6-luna" };
    const AZURE: ModelPickerOption = { label: "gpt-6-luna", value: "azure/gpt-6-luna" };

    it("lists them as one flat list in the order given, with no provider heading", () => {
      renderSelector({ options: [AZURE, CUSTOM, OPENAI] });

      expect(listbox().querySelector('[data-part="item-group-label"]')).toBeNull();
      const values = within(listbox())
        .getAllByRole("option", { hidden: true })
        .map((option) => option.getAttribute("data-value"));
      expect(values).toEqual([AZURE.value, CUSTOM.value, OPENAI.value]);
    });
  });

  describe("given a disabled option with a description", () => {
    const LOCKED: ModelPickerOption = {
      label: "Inception Mercury Decide",
      value: "inception/decisions:mercury-decide",
      subtitle: "Add an Inception key in Model Providers to use it.",
      disabled: true,
    };

    it("shows its description and cannot be picked", async () => {
      const onChange = vi.fn();
      renderSelector({ options: [MINI, LOCKED], onChange });

      const row = within(listbox()).getByText(LOCKED.label).closest('[role="option"]');
      expect(row?.getAttribute("aria-disabled")).toBe("true");
      expect(within(listbox()).queryByText(LOCKED.subtitle ?? "")).not.toBeNull();

      await userEvent.setup().click(trigger());
      await userEvent.setup().click(within(listbox()).getByText(LOCKED.label));
      expect(onChange).not.toHaveBeenCalled();
    });
  });

  describe("given a saved model that is not among the options", () => {
    it("labels it through labelFor", () => {
      renderSelector({ options: [MINI], model: "gone/old-model", labelFor: () => "Old model" });

      expect(within(trigger()).queryByText("Old model")).not.toBeNull();
    });
  });

  describe("given a placeholder and nothing picked", () => {
    it("shows the placeholder in the trigger", () => {
      renderSelector({ options: [MINI], placeholder: "Choose a model" });

      expect(within(trigger()).queryByText("Choose a model")).not.toBeNull();
    });
  });

  describe("given a footer", () => {
    it("pins it inside the dropdown, under the rows", async () => {
      renderSelector({ options: [MINI], footer: <a href="/settings">Configure</a> });

      await userEvent.setup().click(trigger());

      const footer = screen.getByTestId("provider-model-selector-footer");
      expect(within(footer).getByRole("link", { name: "Configure" })).toBeTruthy();
      expect(listbox().contains(footer)).toBe(true);
    });
  });

  describe("given an inherit entry", () => {
    const inheritOption = { model: CUSTOM.value, label: "Inherit (from organization)" };

    it("renders the inherit row without a Cascade group label", () => {
      renderSelector({ options: [CUSTOM], inheritOption });

      expect(screen.getAllByText("Inherit (from organization)").length).toBeGreaterThan(0);
      expect(screen.queryByText(/cascade/i)).toBeNull();
    });

    it("names the inherited model through labelFor in the row and the placeholder", () => {
      renderSelector({ options: [CUSTOM], inheritOption, labelFor: () => "Ada Prod Model" });

      const row = screen.getByTestId("provider-model-selector-inherit");
      expect(within(row).queryByText("Ada Prod Model")).not.toBeNull();
      expect(within(trigger()).queryByText("Ada Prod Model")).not.toBeNull();
    });

    it("exports a sentinel the parent can compare against", () => {
      expect(INHERIT_SENTINEL.length).toBeGreaterThan(0);
    });
  });

  describe("given a search typed above a Not configured entry", () => {
    const inheritOption = { label: "Not configured" };

    /** @scenario Enter after a search picks the first match, not the entry that clears the field */
    it("picks the first match on Enter, not the entry that clears the field", async () => {
      const onChange = vi.fn();
      renderSelector({ options: [CUSTOM, MINI], inheritOption, onChange });
      const user = userEvent.setup();

      await user.click(trigger());
      await user.type(screen.getByPlaceholderText("Search models"), "mini");
      await user.keyboard("{Enter}");

      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenCalledWith(MINI.value);
    });

    /** @scenario Enter after a search that only matches a "Coming soon" model picks nothing */
    it("picks nothing on Enter when the only match cannot be picked yet", async () => {
      const onChange = vi.fn();
      const SOON: ModelPickerOption = {
        label: "LangWatch Judge",
        value: "langwatch/judge",
        subtitle: "Coming soon",
        disabled: true,
      };
      renderSelector({ options: [MINI, SOON], inheritOption, onChange });
      const user = userEvent.setup();

      await user.click(trigger());
      await user.type(screen.getByPlaceholderText("Search models"), "judge");
      await user.keyboard("{Enter}");

      expect(onChange).not.toHaveBeenCalled();
    });

    /** @scenario Enter after a search picks the first match, not the entry that clears the field */
    it("leaves the Not configured entry highlighted while nothing has been typed", async () => {
      renderSelector({ options: [CUSTOM, MINI], inheritOption });

      await userEvent.setup().click(trigger());

      expect(
        screen.getByTestId("provider-model-selector-inherit").hasAttribute("data-highlighted"),
      ).toBe(true);
    });
  });
});
