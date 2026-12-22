/**
 * Real-Chromium Models Playground: every state as a person sees it, laid out and painted.
 * Spec: modules/gateway/specs/langwatch-models-playground.feature
 */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { fakeGatewayHost, renderWithGatewayHost } from "../../../testing.tsx";

type RunState = {
  result?: unknown;
  error?: unknown;
  isRunning: boolean;
};

const { state } = vi.hoisted(() => ({
  state: {
    availability: { state: "available", projectId: "proj-1", mayRun: true } as Record<
      string,
      unknown
    >,
    run: { isRunning: false } as RunState,
    isSaas: true,
    balanceUsd: 4.82,
  },
}));

vi.mock("../behavior/use-models-playground.ts", () => ({
  usePlaygroundAvailability: () => state.availability,
  usePlaygroundBalance: () => {
    const enabled = state.isSaas && state.availability.state !== "not-enabled";
    return {
      enabled,
      query: { data: enabled ? { available: true, balanceUsd: state.balanceUsd } : undefined },
    };
  },
  usePlaygroundRun: () => ({
    run: vi.fn(),
    reset: vi.fn(),
    result: state.run.result,
    error: state.run.error,
    isRunning: state.run.isRunning,
  }),
}));

vi.mock("../behavior/use-models-api-enabled.ts", () => ({
  useModelsApiAvailability: () =>
    state.isSaas
      ? { state: "available", gatewayBaseUrl: "https://gateway.langwatch.ai" }
      : { state: "not-on-cloud" },
}));

const { default: LangWatchModelsPlaygroundScreen } =
  await import("../ui/sections/langwatch-models-playground.screen.tsx");

const shots = "../../../../../../../.claude/tmp/models-playground-mocks";
const SENT = "Hi, I'm Ada Lovelace, reach me at ada@example.com or +44 20 7946 0958.";

function open() {
  renderWithGatewayHost(<LangWatchModelsPlaygroundScreen />, {
    host: fakeGatewayHost({
      permissions: ["models:call", "organization:view"],
      ...(state.isSaas
        ? {}
        : { deployment: { isSaas: false, appBaseUrl: "https://langwatch.example.com" } }),
    }),
  });
}

async function typeText(text: string) {
  await userEvent.fill(page.getByLabelText("Text or a conversation"), text);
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

beforeEach(async () => {
  state.availability = { state: "available", projectId: "proj-1", mayRun: true };
  state.run = { isRunning: false };
  state.isSaas = true;
  state.balanceUsd = 4.82;
  await page.viewport(1280, 800);
});

afterEach(() => cleanup());

describe("given the Models Playground in a real browser", () => {
  /** @scenario "The page opens on PII Redaction 1 with its price per character" */
  it("opens on PII Redaction 1 with its price per character", async () => {
    open();
    expect(await screen.findByText("Playground")).toBeVisible();
    expect(screen.getByLabelText("Model")).toHaveValue("langwatch/pii-redaction-1");
    expect(screen.getByTestId("playground-price")).toHaveTextContent("0.50 USD per 1M characters");
    expect(screen.getByRole("button", { name: /Run/ })).toBeDisabled();
    await shoot("01-empty");
  });

  /** @scenario "Pasted text is priced before the run" */
  it("prices the pasted text before the run", async () => {
    open();
    await typeText(SENT);
    expect(screen.getByTestId("playground-price")).toHaveTextContent("for 70 characters");
    await shoot("02-pii-priced");
  });

  it("shows a run on its way", async () => {
    state.run = { isRunning: true };
    open();
    await typeText(SENT);
    expect(screen.getByRole("button", { name: /Run/ })).toBeDisabled();
    await shoot("03-running");
  });

  /** @scenario "A PII run answers with the masked text, the latency and the cost" */
  it("answers a PII run with the masked text and what it found", async () => {
    state.run = {
      isRunning: false,
      result: {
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
      },
    };
    open();
    await typeText(SENT);
    expect(screen.getByTestId("playground-masked")).toHaveTextContent("[EMAIL]");
    await shoot("04-pii-answered");
  });

  it("answers a Judge run with a verdict, a score and the reasoning", async () => {
    state.run = {
      isRunning: false,
      result: {
        mode: "judge",
        model: "langwatch/evals-preview",
        latencyMs: 1830,
        costUsd: 0.0000615,
        passed: false,
        score: 0.2,
        reasoning:
          "The agent promises every order a refund, but the policy covers only unused orders within 30 days.",
      },
    };
    open();
    await userEvent.selectOptions(page.getByLabelText("Model"), "langwatch/evals-preview");
    await typeText(
      "Customer: can I get my money back?\nAgent: Yes, we refund every order within 24 hours.",
    );
    await userEvent.fill(
      page.getByLabelText("What to check"),
      "The agent only promises a refund the policy allows: unused orders within 30 days.",
    );
    expect(screen.getByTestId("playground-Cost")).toHaveTextContent("0.0000615 USD");
    await shoot("05-judge-answered");
  });

  /** @scenario "A Decision run answers yes or no to the member's question" */
  it("answers a Decision run with yes or no to the question", async () => {
    state.run = {
      isRunning: false,
      result: {
        mode: "decision",
        model: "langwatch/instant-preview",
        latencyMs: 240,
        costUsd: 0.0000082,
        question: "Does the reply share a phone number?",
        answer: true,
      },
    };
    open();
    await userEvent.selectOptions(page.getByLabelText("Model"), "langwatch/instant-preview");
    await typeText(SENT);
    await userEvent.fill(page.getByLabelText("Question"), "Does the reply share a phone number?");
    expect(screen.getByTestId("playground-Cost")).toHaveTextContent("0.0000082 USD");
    await shoot("06-decision-answered");
  });

  /** @scenario "No credits bought yet offers Add credits" */
  it("offers Add credits before any credits were bought", async () => {
    state.balanceUsd = 0;
    state.run = { isRunning: false, error: { code: "credits_required", httpStatus: 402 } };
    open();
    await typeText(SENT);
    expect(screen.getAllByRole("link", { name: "Add credits" }).length).toBeGreaterThan(0);
    await shoot("07a-credits-required");
  });

  /** @scenario "Credits used up offers Add credits" */
  it("offers Add credits when the credits are used up", async () => {
    state.balanceUsd = 0;
    state.run = { isRunning: false, error: { code: "credits_exhausted", httpStatus: 402 } };
    open();
    await typeText(SENT);
    expect(screen.getAllByRole("link", { name: "Add credits" }).length).toBeGreaterThan(0);
    await shoot("07b-credits-used-up");
  });

  /** @scenario "PII price not accepted sends an admin to Data privacy" */
  it("sends an admin to Data privacy when the PII price is not accepted", async () => {
    state.run = { isRunning: false, error: { code: "pii_price_not_accepted", httpStatus: 403 } };
    open();
    await typeText(SENT);
    expect(screen.getByRole("link", { name: "Open Data privacy" })).toBeVisible();
    await shoot("08-refused-pii-price");
  });

  /** @scenario "Any other refusal shows its own words" */
  it("shows any other refusal in the registry's words", async () => {
    state.run = { isRunning: false, error: { code: "rate_limited", httpStatus: 429 } };
    open();
    await typeText(SENT);
    expect(screen.getByText("Too many requests")).toBeVisible();
    await shoot("09-refused-other");
  });

  /** @scenario "A viewer sees the page but cannot run" */
  it("lets a viewer read but not run", async () => {
    state.availability = { state: "available", projectId: "proj-1", mayRun: false };
    open();
    await typeText(SENT);
    expect(screen.getByTestId("playground-view-only")).toHaveTextContent("view-only access");
    await shoot("10-viewer");
  });

  it("says the Playground is not on yet when a release flag is off", async () => {
    state.availability = { state: "not-enabled" };
    open();
    expect(screen.getByTestId("playground-not-enabled")).toBeVisible();
    expect(screen.queryByTestId("playground-balance")).toBeNull();
    await shoot("11-not-enabled");
  });

  /** @scenario "Self-hosted shows how to reach the models instead" */
  it("shows the quickstart line off Cloud", async () => {
    state.availability = { state: "not-on-cloud" };
    state.isSaas = false;
    open();
    expect(screen.queryByRole("button", { name: /Run/ })).toBeNull();
    await shoot("12-self-hosted");
  });

  /** @scenario "A zero balance offers Add credits before any run" */
  it("offers Add credits beside a zero balance and keeps Run on", async () => {
    state.balanceUsd = 0;
    open();
    await typeText(SENT);
    expect(screen.getByTestId("playground-balance")).toHaveTextContent("Credits 0.00 USD");
    expect(screen.getByRole("link", { name: "Add credits" })).toBeVisible();
    expect(screen.getByRole("button", { name: /Run/ })).toBeEnabled();
    await shoot("13-zero-balance");
  });
});
