/**
 * @vitest-environment jsdom
 * Spec: modules/gateway/specs/langwatch-models-playground.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { resolveErrorCopy } from "@langwatch/error-views";
import { LangwatchModelsRunRefusedError } from "@langwatch/gateway-contract";
import { cleanup, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";

import { playgroundRefusalOf } from "../model/playground-run.ts";
import { ModelsPlaygroundAnswer } from "../ui/blocks/models-playground-answer.tsx";

afterEach(cleanup);

const LINKS = { addCreditsHref: "/settings/subscription?credits=add", dataPrivacyHref: "/dp" };

describe("given a run the model could not finish", () => {
  /** @scenario "An unfinished run that was charged shows what it cost" */
  it("shows the cost it was charged beside the refusal", () => {
    renderWithDesignSystem(
      <ModelsPlaygroundAnswer
        {...LINKS}
        outcome={{
          state: "refused",
          refusal: { kind: "other" },
          copy: { title: "The model could not finish this call", description: "Check it." },
          costUsd: 0.000001037,
        }}
      />,
    );

    expect(screen.getByText("The model could not finish this call")).toBeVisible();
    expect(screen.getByTestId("playground-Cost")).toHaveTextContent("Cost 0.000001037 USD");
  });

  it("shows no cost for a refusal that charged nothing", () => {
    renderWithDesignSystem(
      <ModelsPlaygroundAnswer
        {...LINKS}
        outcome={{
          state: "refused",
          refusal: { kind: "add_credits", message: "Add credits to run a model." },
          copy: { title: "", description: "" },
        }}
      />,
    );

    expect(screen.getByText("Nothing was charged")).toBeVisible();
    expect(screen.queryByTestId("playground-Cost")).toBeNull();
  });
});

describe("given a Judge answer with a long score", () => {
  it("shows the score to two decimals", () => {
    renderWithDesignSystem(
      <ModelsPlaygroundAnswer
        {...LINKS}
        outcome={{
          state: "answered",
          result: {
            mode: "judge",
            model: "langwatch/evals-preview",
            latencyMs: 300,
            costUsd: 0.0000221,
            passed: true,
            score: 0.8333333,
            reasoning: "It holds.",
          },
        }}
      />,
    );

    expect(screen.getByText("Score 0.83 of 1")).toBeVisible();
  });
});

describe("given an answer that cost a long-tail amount", () => {
  it("shows the cost to the nano-dollar, not rounded", () => {
    renderWithDesignSystem(
      <ModelsPlaygroundAnswer
        {...LINKS}
        outcome={{
          state: "answered",
          result: {
            mode: "decision",
            model: "langwatch/instant-preview",
            latencyMs: 90,
            costUsd: 0.001234567,
            question: "Is it?",
            answer: true,
          },
        }}
      />,
    );

    expect(screen.getByTestId("playground-Cost")).toHaveTextContent("Cost 0.001234567 USD");
  });
});

describe("given an answer that cost under a millionth of a dollar", () => {
  it("writes the cost out in full, never in exponent form", () => {
    renderWithDesignSystem(
      <ModelsPlaygroundAnswer
        {...LINKS}
        outcome={{
          state: "answered",
          result: {
            mode: "decision",
            model: "langwatch/instant-preview",
            latencyMs: 90,
            costUsd: 0.0000005,
            question: "Is it?",
            answer: true,
          },
        }}
      />,
    );

    expect(screen.getByTestId("playground-Cost")).toHaveTextContent("Cost 0.0000005 USD");
  });
});

describe("given a refusal the page has no own words for", () => {
  /** @scenario "Any other refusal shows its own words" */
  it("keeps the registry's tips, docs link and error id", () => {
    renderWithDesignSystem(
      <ModelsPlaygroundAnswer
        {...LINKS}
        outcome={{
          state: "refused",
          refusal: { kind: "other" },
          copy: {
            title: "The model could not finish this call",
            description: "Try again in a moment.",
            tips: ["Shorter text finishes sooner."],
            docsUrl: "https://langwatch.ai/docs/models/errors",
            traceId: "trace-abc123",
          },
          costUsd: 0.000001037,
        }}
      />,
    );

    expect(screen.getByText("Shorter text finishes sooner.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Docs" })).toHaveAttribute(
      "href",
      "https://langwatch.ai/docs/models/errors",
    );
    expect(screen.getByText("Error ID: trace-abc123")).toBeVisible();
    expect(screen.getByTestId("playground-Cost")).toHaveTextContent("Cost 0.000001037 USD");
  });
});

describe("given a run whose model refused the text", () => {
  /** @scenario "A run the model refused asks for another model and says what it was charged" */
  it.each([
    ["charged", 0.0009, "This run was charged."],
    ["free", undefined, "Nothing was charged."],
  ])("asks for another model and says which a %s run was", (_name, costUsd, says) => {
    const error = new LangwatchModelsRunRefusedError({
      code: "model_call_incomplete",
      status: 422,
      message: "the model refused it",
      meta: { reason: "model_refused", ...(costUsd === undefined ? {} : { costUsd }) },
    });

    renderWithDesignSystem(
      <ModelsPlaygroundAnswer
        {...LINKS}
        outcome={{
          state: "refused",
          refusal: playgroundRefusalOf({ code: error.code }),
          copy: resolveErrorCopy({ error, fallbackTitle: "The run did not finish" }),
          ...(costUsd === undefined ? {} : { costUsd }),
        }}
      />,
    );

    expect(screen.getByText("The model refused this text")).toBeVisible();
    expect(screen.getByText(/Try another model/)).toHaveTextContent(says);
    expect(screen.queryAllByTestId("playground-Cost")).toHaveLength(costUsd === undefined ? 0 : 1);
    expect(screen.queryByText(/cut short|work already done/i)).toBeNull();
  });
});

describe("given a PII run nobody pays for", () => {
  it("never says used up when no credits were ever bought", () => {
    const refusal = playgroundRefusalOf({ code: "pii_credits_required", everBought: false });

    expect(refusal).toMatchObject({ kind: "add_credits" });
    expect(JSON.stringify(refusal)).not.toContain("used up");
    expect(JSON.stringify(refusal)).toContain("Add credits to run PII Redaction 1");
  });

  it("says used up when credits were bought and ran out", () => {
    expect(
      JSON.stringify(playgroundRefusalOf({ code: "pii_credits_required", everBought: true })),
    ).toContain("used up");
  });

  it("says what is true in both cases when the reader cannot see the purchases", () => {
    const refusal = JSON.stringify(
      playgroundRefusalOf({ code: "pii_credits_required", everBought: undefined }),
    );

    expect(refusal).not.toContain("used up");
    expect(refusal).toContain("none left to pay for this one");
  });
});

describe("given a PII run refused while the balance reads above zero", () => {
  /** @scenario "Credits used up offers Add credits" */
  it("never says used up or none left beside a positive balance", () => {
    const refusal = JSON.stringify(
      playgroundRefusalOf({ code: "pii_credits_required", everBought: true, balanceUsd: 25 }),
    );

    expect(refusal).not.toContain("used up");
    expect(refusal).not.toContain("none left");
    expect(refusal).toContain("Try again in a minute");
  });
});

describe("given the project's monthly blocking budget is spent", () => {
  /** @scenario "The page names the spent budget" */
  it("reads whose limit ran out and that an admin can raise it", () => {
    const error = new LangwatchModelsRunRefusedError({
      code: "budget_exceeded",
      status: 402,
      message: "The project spending limit (per month) for this request has been reached.",
      meta: { budget_id: "budget-1", budget_scope: "project", budget_window: "month" },
    });

    renderWithDesignSystem(
      <ModelsPlaygroundAnswer
        {...LINKS}
        outcome={{
          state: "refused",
          refusal: playgroundRefusalOf({ code: error.code }),
          copy: resolveErrorCopy({ error, fallbackTitle: "The run did not finish" }),
        }}
      />,
    );

    expect(screen.getByText("This project's monthly AI spending limit is reached")).toBeVisible();
    expect(screen.getByText(/An admin can raise it in AI Gateway budgets/)).toBeVisible();
  });
});
