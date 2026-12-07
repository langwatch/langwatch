// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type { CustomModelEntry } from "@langwatch/model-provider-contract";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderWithModelProviderHost } from "../../../testing.tsx";
import { AddCustomModelDialog } from "../add-custom-model-dialog.tsx";

const model: CustomModelEntry = {
  modelId: "custom-chat",
  displayName: "Custom Chat",
  mode: "chat",
  supportedParameters: ["temperature", "reasoning"],
};

function openEditor(initialValues: CustomModelEntry) {
  const onSubmit = vi.fn<(entry: CustomModelEntry) => void>();
  const view = renderWithModelProviderHost(
    <AddCustomModelDialog
      open
      initialValues={initialValues}
      onClose={vi.fn()}
      onSubmit={onSubmit}
    />,
  );
  return { onSubmit, unmount: view.unmount };
}

describe("custom model reasoning", () => {
  afterEach(cleanup);

  /** @scenario Configure reasoning levels and a default on a custom chat model */
  it("restores the saved levels and drops them when reasoning is disabled", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const editor = openEditor(model);
    await user.click(await screen.findByText("None"));
    await user.click(screen.getByRole("checkbox", { name: "Minimal" }));
    await user.click(screen.getByRole("checkbox", { name: "Medium" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Default reasoning" }), "none");
    await user.click(screen.getByRole("button", { name: "Save" }));
    const saved = editor.onSubmit.mock.calls[0]?.[0];
    expect(saved?.reasoningConfig).toEqual({
      allowedValues: ["none", "minimal", "low", "high"],
      defaultValue: "none",
    });
    if (!saved) throw new Error("The model was not saved");
    editor.unmount();
    const reopened = openEditor(saved);
    expect(await screen.findByRole("combobox", { name: "Default reasoning" })).toHaveValue("none");
    expect(screen.getByRole("checkbox", { name: "None" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Minimal" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Medium" })).not.toBeChecked();
    await user.click(screen.getByText("Reasoning"));
    expect(screen.queryByRole("combobox", { name: "Default reasoning" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(reopened.onSubmit.mock.calls[0]?.[0]?.supportedParameters).toEqual(["temperature"]);
    expect(reopened.onSubmit.mock.calls[0]?.[0]).not.toHaveProperty("reasoningConfig");
  });

  /** @scenario A custom model must keep a usable reasoning default */
  it("moves the default to a remaining level and protects the last one", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    openEditor({
      ...model,
      reasoningConfig: { allowedValues: ["minimal", "high"], defaultValue: "high" },
    });
    await user.click(await screen.findByRole("checkbox", { name: "High" }));
    expect(screen.getByRole("combobox", { name: "Default reasoning" })).toHaveValue("minimal");
    expect(screen.getByRole("checkbox", { name: "Minimal" })).toBeDisabled();
  });
});
