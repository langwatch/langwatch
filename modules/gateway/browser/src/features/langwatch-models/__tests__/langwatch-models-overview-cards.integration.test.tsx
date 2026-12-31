/**
 * @vitest-environment jsdom
 * Spec: modules/gateway/specs/langwatch-models-overview.feature
 */
import {
  LANGWATCH_HOSTED_MODELS,
  type LangWatchHostedModel,
} from "@langwatch/model-provider-contract";
import { cleanup, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";

import { hostedModelPriceOf } from "../model/hosted-model-price.ts";
import { HostedModelCard } from "../ui/elements/hosted-model-card.tsx";
import { renderModelsScreen } from "./support/models-test-providers.tsx";
import { answers, open } from "./support/overview-fixtures.tsx";

/** A made-up price whose second step is listed before the day it is charged from. */
const LISTED_AHEAD: LangWatchHostedModel = {
  ...LANGWATCH_HOSTED_MODELS[0]!,
  listedPrice: {
    unit: "tokens",
    inputUsdPer1M: 0.1,
    outputUsdPer1M: 0,
    isAverage: false,
    tiers: [
      { belowInputTokens: 2000, inputUsdPer1M: 0.1 },
      { inputUsdPer1M: 0.7, chargedFrom: "2028-03-09" },
    ],
  },
};

afterEach(() => {
  cleanup();
});

describe("given an administrator opens the Models overview", () => {
  /** @scenario "The cards equal the hosted model list" */
  it("shows one card for each hosted model, in catalogue order, with its name, id and description", () => {
    open();

    const cards = within(screen.getByTestId("hosted-models")).getAllByTestId(/^hosted-model-/);
    expect(cards).toHaveLength(LANGWATCH_HOSTED_MODELS.length);
    LANGWATCH_HOSTED_MODELS.forEach((model, place) => {
      const card = within(cards[place]!);
      expect(card.getByText(model.label)).toBeVisible();
      expect(cards[place]).toHaveTextContent(model.id);
      expect(card.getByText(model.description)).toBeVisible();
    });
  });

  /** @scenario "A price that is an average says it is an average" */
  it("shows each model's price as the list has it, and says which are averages", () => {
    open();

    for (const model of LANGWATCH_HOSTED_MODELS) {
      const card = within(screen.getByTestId(`hosted-model-${model.job}`));
      const { amounts, per } = hostedModelPriceOf({
        price: model.listedPrice,
        today: "2026-12-15",
      });
      for (const { amount } of amounts) expect(card.getByText(amount)).toBeVisible();
      expect(card.getByText(per)).toBeVisible();
    }
    for (const job of ["evals", "judge"]) {
      expect(
        within(screen.getByTestId(`hosted-model-${job}`)).getByText(
          "Average per 1M input tokens, output included",
        ),
      ).toBeVisible();
    }
  });

  /** @scenario "A price not charged yet says when it starts" */
  it("dates a price listed ahead while it is not charged, and drops the date from that day on", () => {
    const show = (today: string) =>
      renderModelsScreen({
        screen: <HostedModelCard model={LISTED_AHEAD} today={today} canCopyId />,
        answer: answers(),
      });
    const note = "Starts 9 March 2028. Costs less until then.";

    show("2028-03-08");
    expect(screen.getByText(note)).toBeVisible();

    cleanup();
    show("2028-03-09");
    expect(screen.queryByText(note)).toBeNull();
    expect(screen.getByText("from 2,000 input tokens")).toBeVisible();
  });

  /** @scenario "A model id wraps only after its slash" */
  it("keeps each part of a model id on one line", () => {
    open();

    for (const { id, job } of LANGWATCH_HOSTED_MODELS) {
      const code = screen.getByTestId(`hosted-model-${job}`).querySelector("code")!;
      const parts = [...code.querySelectorAll("span")];
      expect(code.textContent).toBe(id);
      expect(parts.map((part) => part.textContent).join("")).toBe(id);
      expect(parts.map((part) => part.textContent)).toEqual(id.split(/(?<=\/)/));
      for (const part of parts) expect(part).toHaveStyle({ whiteSpace: "nowrap" });
    }
  });

  /** @scenario "Judge can be copied like the other models" */
  it("gives the Judge card a Copy id button and no 'not available through the API' line", () => {
    open();

    const judge = within(screen.getByTestId("hosted-model-judge"));
    expect(judge.getByRole("button", { name: /Copy .* id/ })).toBeVisible();
    expect(judge.queryByText("Used inside LangWatch. Not available through the API.")).toBeNull();
  });

  /** @scenario "A model id can be copied only where the API can be called" */
  it("offers no Copy id button while the models API is not enabled", async () => {
    open({ flags: { release_langwatch_models_api: false } });

    await screen.findByText("The models API is not enabled for this organization yet.");
    expect(screen.queryByRole("button", { name: /Copy .* id/ })).toBeNull();
    expect(screen.getByTestId("hosted-model-instant")).toBeVisible();
  });
});
