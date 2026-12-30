/**
 * Real-Chromium Models Playground: every state as a person sees it, laid out and painted, from
 * the real hooks over the test transport (the API edge answers or refuses).
 * Spec: modules/gateway/specs/langwatch-models-playground.feature
 */
import { UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import type { CreditPurchaseView } from "@langwatch/enterprise-billing-contract";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { fakeGatewayHost } from "../../../testing.tsx";
import LangWatchModelsPlaygroundScreen from "../ui/sections/langwatch-models-playground.screen.tsx";
import { A_PURCHASE, creditsSummaryFixture } from "./support/credits-fixtures.ts";
import { type ProcedureCall, renderModelsScreen } from "./support/models-test-providers.tsx";

const shots = "../../../../../../../.claude/tmp/models-playground-mocks";
const SENT = "Hi, I'm Ada Lovelace, reach me at ada@example.com or +44 20 7946 0958.";
const CLOUD = {
  isSaas: true,
  appBaseUrl: "https://app.langwatch.ai",
  gatewayBaseUrl: "https://gateway.langwatch.ai/v1",
};
const RELEASED = { release_langwatch_models_api: true, release_model_credits: true };

type Setup = {
  balanceUsd: number;
  purchases: CreditPurchaseView[];
  run: (call: ProcedureCall) => unknown;
  permissions: string[];
  flags: Record<string, boolean | undefined>;
  deployment: { isSaas: boolean; appBaseUrl: string; gatewayBaseUrl?: string };
};

let setup: Setup;

beforeEach(async () => {
  setup = {
    balanceUsd: 4.82,
    purchases: [A_PURCHASE],
    run: () => {
      throw new Error("no run answer set");
    },
    permissions: ["models:call", "organization:view"],
    flags: RELEASED,
    deployment: CLOUD,
  };
  await page.viewport(1280, 800);
});

afterEach(() => cleanup());

function open() {
  return renderModelsScreen({
    screen: <LangWatchModelsPlaygroundScreen />,
    flags: setup.flags,
    answer: (call) => {
      if (call.path === "credits.summary") {
        return creditsSummaryFixture({ balanceUsd: setup.balanceUsd, purchases: setup.purchases });
      }
      if (call.path === "langwatchModelsPlayground.run") return setup.run(call);
      throw new Error(`unexpected ${call.path}`);
    },
    host: fakeGatewayHost({ permissions: setup.permissions, deployment: setup.deployment }),
  });
}

function refuse(code: string, httpStatus: number) {
  return () => {
    throw new UiProcedureRefusal(code, httpStatus);
  };
}

async function typeText(text: string) {
  await userEvent.fill(page.getByLabelText("Text or a conversation"), text);
}

async function run() {
  await userEvent.click(page.getByRole("button", { name: /Run/ }));
}

function answerPanel() {
  return within(screen.getByTestId("playground-answer"));
}

async function shoot(name: string) {
  // A segmented control slides its highlight; a shot taken mid-slide shows the wrong mode.
  const sliding = document
    .getAnimations()
    .filter((animation) => animation.effect?.getTiming().iterations !== Infinity);
  await Promise.all(sliding.map((animation) => animation.finished));
  await new Promise((settled) => setTimeout(settled, 300));
  await page.screenshot({ path: `${shots}/${name}.png` });
}

describe("given the Models Playground in a real browser", () => {
  /** @scenario "The page opens on PII Redaction 1 with its price per character" */
  it("opens on PII Redaction 1 with its price per character", async () => {
    open();
    expect(await screen.findByText("Credits 4.82 USD")).toBeVisible();
    expect(screen.getByLabelText("Model")).toHaveValue("langwatch/pii-redaction-1");
    expect(screen.getByTestId("playground-price")).toHaveTextContent("0.50 USD per 1M characters");
    expect(screen.getByRole("button", { name: /Run/ })).toBeDisabled();
    await shoot("01-empty");
  });

  /** @scenario "Pasted text is priced before the run" */
  it("keeps the rate beside the price of the pasted text", async () => {
    open();
    await typeText(SENT);
    const price = screen.getByTestId("playground-price");
    expect(price).toHaveTextContent("0.50 USD per 1M characters");
    expect(price).toHaveTextContent("0.000035 USD for 70 characters");
    await shoot("02-pii-priced");
  });

  /** @scenario "A run on its way locks its inputs until it answers" */
  it("shows a run on its way with every input locked", async () => {
    setup.run = () => new Promise(() => void 0);
    open();
    await typeText(SENT);
    await run();
    await waitFor(() => expect(screen.getByLabelText("Text or a conversation")).toBeDisabled());
    expect(screen.getByLabelText("Model")).toBeDisabled();
    await shoot("03-running");
  });

  /** @scenario "A PII run answers with the masked text, the latency and the cost" */
  it("answers a PII run with the masked text, the latency and the cost", async () => {
    setup.run = () => ({
      mode: "pii",
      model: "langwatch/pii-redaction-1",
      latencyMs: 412,
      costUsd: 0.000035,
      characters: SENT.length,
      text: "Hi, I'm [PERSON], reach me at [EMAIL] or [PHONE].",
      entities: [
        { type: "PERSON", start: 8, end: 21 },
        { type: "EMAIL", start: 34, end: 49 },
        { type: "PHONE", start: 53, end: 69 },
      ],
    });
    open();
    await typeText(SENT);
    await run();
    expect(await screen.findByTestId("playground-masked")).toHaveTextContent("[EMAIL]");
    expect(screen.getByTestId("playground-Latency")).toHaveTextContent("412 ms");
    expect(screen.getByTestId("playground-Cost")).toHaveTextContent("0.000035 USD");
    await shoot("04-pii-answered");
  });

  it("answers a Judge run with a verdict, a score and the reasoning", async () => {
    setup.run = () => ({
      mode: "judge",
      model: "langwatch/evals-preview",
      latencyMs: 1830,
      costUsd: 0.0000615,
      passed: false,
      score: 0.2,
      reasoning:
        "The agent promises every order a refund, but the policy covers only unused orders within 30 days.",
    });
    open();
    await userEvent.selectOptions(page.getByLabelText("Model"), "langwatch/evals-preview");
    await typeText(
      "Customer: can I get my money back?\nAgent: Yes, we refund every order within 24 hours.",
    );
    await userEvent.fill(
      page.getByLabelText("What to check"),
      "The agent only promises a refund the policy allows: unused orders within 30 days.",
    );
    await run();
    expect(await screen.findByText("Failed")).toBeVisible();
    expect(screen.getByTestId("playground-Cost")).toHaveTextContent("0.0000615 USD");
    await shoot("05-judge-answered");
  });

  /** @scenario "A Decision run answers yes or no to the member's question" */
  it("answers a Decision run with yes or no, the latency and the cost", async () => {
    setup.run = () => ({
      mode: "decision",
      model: "langwatch/instant-preview",
      latencyMs: 240,
      costUsd: 0.0000082,
      question: "Does the reply share a phone number?",
      answer: true,
    });
    open();
    await userEvent.selectOptions(page.getByLabelText("Model"), "langwatch/instant-preview");
    await typeText(SENT);
    await userEvent.fill(page.getByLabelText("Question"), "Does the reply share a phone number?");
    await run();
    expect(await answerPanel().findByText("Yes")).toBeVisible();
    expect(screen.getByTestId("playground-Latency")).toHaveTextContent("240 ms");
    expect(screen.getByTestId("playground-Cost")).toHaveTextContent("0.0000082 USD");
    await shoot("06-decision-answered");
  });

  /** @scenario "No credits bought yet offers Add credits" */
  it("says credits are required, never used up, when none were ever bought", async () => {
    setup.purchases = [];
    setup.balanceUsd = 0;
    setup.run = refuse("pii_credits_required", 402);
    open();
    await typeText(SENT);
    await run();
    const panel = answerPanel();
    expect(await panel.findByText("Nothing was charged")).toBeVisible();
    expect(panel.getByText(/Add credits to run PII Redaction 1\./)).toBeVisible();
    expect(panel.queryByText(/used up/)).toBeNull();
    expect(panel.queryByText(/none left/)).toBeNull();
    expect(panel.getByRole("link", { name: "Add credits" })).toBeVisible();
    await shoot("07a-credits-required");
  });

  /** @scenario "Credits used up offers Add credits" */
  it("says the credits are used up when they were bought and ran out", async () => {
    setup.balanceUsd = 0;
    setup.run = refuse("pii_credits_required", 402);
    open();
    await typeText(SENT);
    await run();
    const panel = answerPanel();
    expect(await panel.findByText("Nothing was charged")).toBeVisible();
    expect(panel.getByText(/used up/)).toBeVisible();
    expect(panel.getByRole("link", { name: "Add credits" })).toBeVisible();
    await shoot("07b-credits-used-up");
  });

  /** @scenario "No credits bought yet offers Add credits" */
  it("refuses a Judge run with credits required and charges nothing", async () => {
    setup.run = refuse("credits_required", 402);
    open();
    await userEvent.selectOptions(page.getByLabelText("Model"), "langwatch/judge-preview");
    await typeText("Agent: we refund every order.");
    await userEvent.fill(page.getByLabelText("What to check"), "Only refunds the policy allows.");
    await run();
    const panel = answerPanel();
    expect(await panel.findByText("Nothing was charged")).toBeVisible();
    expect(
      panel.getByText("Runs are paid from prepaid credits. Add credits to run a model."),
    ).toBeVisible();
    expect(panel.getByRole("link", { name: "Add credits" })).toBeVisible();
    await shoot("07c-judge-credits-required");
  });

  /** @scenario "Credits used up offers Add credits" */
  it("refuses a Decision run with credits used up and charges nothing", async () => {
    setup.run = refuse("credits_exhausted", 402);
    open();
    await userEvent.selectOptions(page.getByLabelText("Model"), "langwatch/instant-preview");
    await typeText(SENT);
    await userEvent.fill(page.getByLabelText("Question"), "Does the reply share a phone number?");
    await run();
    const panel = answerPanel();
    expect(await panel.findByText("Nothing was charged")).toBeVisible();
    expect(
      panel.getByText("Your prepaid credits are used up. Add credits to keep running models."),
    ).toBeVisible();
    expect(panel.getByRole("link", { name: "Add credits" })).toBeVisible();
    await shoot("07d-decision-credits-used-up");
  });

  /** @scenario "PII price not accepted sends an admin to Data privacy" */
  it("sends an admin to Data privacy when the PII price is not accepted", async () => {
    setup.run = refuse("pii_price_not_accepted", 403);
    open();
    await typeText(SENT);
    await run();
    const panel = answerPanel();
    expect(await panel.findByText("Nothing was charged")).toBeVisible();
    expect(panel.getByRole("link", { name: "Open Data privacy" })).toBeVisible();
    await shoot("08-refused-pii-price");
  });

  /** @scenario "Any other refusal shows its own words" */
  it("shows any other refusal in the registry's words", async () => {
    setup.run = refuse("rate_limited", 429);
    open();
    await typeText(SENT);
    await run();
    expect(await answerPanel().findByText("Too many requests")).toBeVisible();
    await shoot("09-refused-other");
  });

  /** @scenario "A viewer sees the page but cannot run" */
  it("lets a viewer read but not run, from the real permission", async () => {
    setup.permissions = ["organization:view"];
    open();
    await typeText(SENT);
    expect(screen.getByTestId("playground-view-only")).toHaveTextContent("view-only access");
    expect(screen.getByRole("button", { name: /Run/ })).toBeDisabled();
    await shoot("10-viewer");
  });

  it("says the Playground is not on yet when a release flag is off", async () => {
    setup.flags = { release_langwatch_models_api: true, release_model_credits: false };
    open();
    expect(await screen.findByTestId("playground-not-enabled")).toBeVisible();
    expect(screen.queryByTestId("playground-balance")).toBeNull();
    await shoot("11-not-enabled");
  });

  /** @scenario "Self-hosted shows how to reach the models instead" */
  it("shows the cloud-only line and no Run off Cloud", async () => {
    setup.deployment = { isSaas: false, appBaseUrl: "https://langwatch.example.com" };
    open();
    expect(await screen.findByText(/The models API is available on LangWatch cloud/)).toBeVisible();
    expect(screen.queryByRole("button", { name: /Run/ })).toBeNull();
    await shoot("12-self-hosted");
  });

  /** @scenario "A zero balance offers Add credits before any run" */
  it("offers Add credits beside a zero balance and keeps Run on", async () => {
    setup.balanceUsd = 0;
    open();
    await typeText(SENT);
    expect(await screen.findByTestId("playground-balance")).toHaveTextContent("Credits 0.00 USD");
    expect(screen.getByRole("link", { name: "Add credits" })).toBeVisible();
    expect(screen.getByRole("button", { name: /Run/ })).toBeEnabled();
    await shoot("13-zero-balance");
  });

  /** @scenario "Text over 8,000 characters is refused before the run" */
  it("keeps an over-long paste whole, counts it and keeps Run off", async () => {
    open();
    await typeText("a".repeat(8_001));
    expect(screen.getByLabelText("Text or a conversation")).toHaveValue("a".repeat(8_001));
    expect(screen.getByTestId("playground-text-count")).toHaveTextContent(
      "8,001 / 8,000 characters",
    );
    expect(screen.getByText("Shorten the text to 8,000 characters to run it.")).toBeVisible();
    expect(screen.getByRole("button", { name: /Run/ })).toBeDisabled();
    await shoot("14-over-limit");
  });
});
