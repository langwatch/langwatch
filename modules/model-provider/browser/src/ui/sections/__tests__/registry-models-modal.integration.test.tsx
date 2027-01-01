/**
 * @vitest-environment jsdom
 * @see specs/model-providers/provider-catalogue-vendors.feature
 */
import { getPickableProviderModelOptions } from "@langwatch/model-provider-contract";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { renderWithModelProviderHost } from "../../../testing.tsx";
import { RegistryModelsModal } from "../registry-models-modal.tsx";

const noop = () => undefined;

describe("<RegistryModelsModal /> for Mistral", () => {
  afterEach(cleanup);

  /** @scenario A provider's model list says how many models it holds */
  it("says how many chat and embedding models the list holds", () => {
    renderWithModelProviderHost(<RegistryModelsModal open onClose={noop} provider="mistral" />);
    const chat = getPickableProviderModelOptions("mistral", "chat").length;
    const embeddings = getPickableProviderModelOptions("mistral", "embedding").length;

    expect(screen.getByText(`Chat models (${chat})`)).toBeTruthy();
    expect(screen.getByText(`Embedding models (${embeddings})`)).toBeTruthy();
  });

  /** @scenario A Mistral provider's model list finds Mistral 5 Nano and Flash by search */
  it("finds Mistral 5 Nano and Flash when searched", async () => {
    renderWithModelProviderHost(<RegistryModelsModal open onClose={noop} provider="mistral" />);

    await userEvent.type(screen.getByLabelText("Search models"), "mistral-5");

    expect(screen.getByText("mistral-5-nano")).toBeTruthy();
    expect(screen.getByText("mistral-5-flash")).toBeTruthy();
    expect(screen.getByText("Chat models (2)")).toBeTruthy();
  });
});
