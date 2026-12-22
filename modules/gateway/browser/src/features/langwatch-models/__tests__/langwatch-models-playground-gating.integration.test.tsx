import "@testing-library/jest-dom/vitest";
/**
 * @vitest-environment jsdom
 * Spec: modules/gateway/specs/langwatch-models-playground.feature
 */
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { fakeGatewayHost } from "../../../testing.tsx";
import LangWatchModelsPlaygroundScreen from "../ui/sections/langwatch-models-playground.screen.tsx";
import { type ProcedureCall, renderModelsScreen } from "./support/models-test-providers.tsx";

afterEach(cleanup);

const CLOUD = { isSaas: true, appBaseUrl: "https://app.example" };
const RELEASED = { release_langwatch_models_api: true, release_model_credits: true };
const BALANCE = { available: true, balanceUsd: 4.82 };
const PII_ANSWER = {
  mode: "pii",
  model: "langwatch/pii-redaction-1",
  latencyMs: 120,
  costUsd: 0.000005,
  characters: 10,
  text: "Hi [PERSON]",
  entities: [],
};

function open({
  permissions,
  flags = RELEASED,
  deployment = CLOUD,
  runAnswer = async () => PII_ANSWER,
}: {
  permissions: string[];
  flags?: Record<string, boolean | undefined>;
  deployment?: { isSaas: boolean; appBaseUrl: string };
  runAnswer?: () => Promise<unknown>;
}) {
  return renderModelsScreen({
    screen: <LangWatchModelsPlaygroundScreen />,
    flags,
    answer: (call: ProcedureCall) => {
      if (call.path === "credits.summary") return BALANCE;
      if (call.path === "langwatchModelsPlayground.run") return runAnswer();
      if (call.path === "instantEval.modelsApiEnabled") return { enabled: true };
      throw new Error(`unexpected ${call.path}`);
    },
    host: fakeGatewayHost({ permissions, deployment }),
  });
}

function paths(calls: ProcedureCall[]): string[] {
  return calls.map((call) => call.path);
}

describe("given a member who may run models", () => {
  it("reads the balance and reads it again after a run", async () => {
    const rendered = open({ permissions: ["models:call", "organization:view"] });

    expect(await screen.findByText("Credits 4.82 USD")).toBeVisible();
    await userEvent.type(screen.getByLabelText("Text or a conversation"), "Hi Ada Love");
    await userEvent.click(screen.getByRole("button", { name: /Run/ }));

    expect(await screen.findByText("Hi [PERSON]")).toBeVisible();
    await waitFor(() =>
      expect(paths(rendered.calls).filter((path) => path === "credits.summary")).toHaveLength(2),
    );
  });

  it("never reads the balance after a run without organization:view", async () => {
    const rendered = open({ permissions: ["models:call"] });

    await userEvent.type(await screen.findByLabelText("Text or a conversation"), "Hi Ada Love");
    await userEvent.click(screen.getByRole("button", { name: /Run/ }));

    expect(await screen.findByText("Hi [PERSON]")).toBeVisible();
    expect(paths(rendered.calls)).not.toContain("credits.summary");
  });
});

describe("given prepaid credits switched off", () => {
  /** @scenario "With models or credits switched off the page says so" */
  it("says so and reads no balance", async () => {
    const rendered = open({
      permissions: ["models:call", "organization:view"],
      flags: { release_langwatch_models_api: true, release_model_credits: false },
    });

    expect(await screen.findByTestId("playground-not-enabled")).toBeVisible();
    expect(screen.queryByRole("button", { name: /Run/ })).toBeNull();
    expect(paths(rendered.calls)).not.toContain("credits.summary");
  });
});

describe("given a viewer", () => {
  it("offers no Run, from the real permission", async () => {
    open({ permissions: ["organization:view"] });

    await userEvent.type(await screen.findByLabelText("Text or a conversation"), "Hi Ada Love");
    expect(screen.getByRole("button", { name: /Run/ })).toBeDisabled();
    expect(screen.getByTestId("playground-view-only")).toBeVisible();
  });
});

describe("given text with spaces around it", () => {
  /** @scenario "Pasted text is priced before the run" */
  it("prices the characters the run sends, not the spaces it trims", async () => {
    open({ permissions: ["models:call", "organization:view"] });

    await userEvent.type(await screen.findByLabelText("Text or a conversation"), "   Ada   ");

    expect(screen.getByTestId("playground-price")).toHaveTextContent("for 3 characters");
  });
});

describe("given a paid run on its way", () => {
  /** @scenario "A run on its way keeps its model until it answers" */
  it("keeps the model fixed until the run answers, so its cost is never lost", async () => {
    let answerRun: (value: unknown) => void = () => void 0;
    const pending = new Promise((resolve) => {
      answerRun = resolve;
    });
    open({ permissions: ["models:call", "organization:view"], runAnswer: () => pending });

    await userEvent.type(await screen.findByLabelText("Text or a conversation"), "Hi Ada Love");
    await userEvent.click(screen.getByRole("button", { name: /Run/ }));
    await waitFor(() => expect(screen.getByLabelText("Model")).toBeDisabled());

    answerRun(PII_ANSWER);
    expect(await screen.findByText("Hi [PERSON]")).toBeVisible();
    expect(screen.getByTestId("playground-Cost")).toHaveTextContent("Cost 0.000005 USD");
    expect(screen.getByLabelText("Model")).toBeEnabled();
  });
});
