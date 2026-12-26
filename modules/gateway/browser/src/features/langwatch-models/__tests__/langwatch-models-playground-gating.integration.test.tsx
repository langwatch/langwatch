import "@testing-library/jest-dom/vitest";
/**
 * @vitest-environment jsdom
 * Spec: modules/gateway/specs/langwatch-models-playground.feature
 */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { fakeGatewayHost } from "../../../testing.tsx";
import LangWatchModelsPlaygroundScreen from "../ui/sections/langwatch-models-playground.screen.tsx";
import { creditsSummaryFixture } from "./support/credits-fixtures.ts";
import { type ProcedureCall, renderModelsScreen } from "./support/models-test-providers.tsx";

afterEach(cleanup);

const CLOUD = { isSaas: true, appBaseUrl: "https://app.example" };
const RELEASED = { release_langwatch_models_api: true, release_model_credits: true };
const BALANCE = creditsSummaryFixture({ balanceUsd: 4.82 });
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
  /** @scenario "A run on its way locks its inputs until it answers" */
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

const DECISION_ANSWER = {
  mode: "decision",
  model: "langwatch/instant-preview",
  latencyMs: 240,
  costUsd: 0.0000082,
  question: "Does the reply share a phone number?",
  answer: true,
};

describe("given a Decision run that has answered", () => {
  /** @scenario "Changing any input clears the answer" */
  it.each([
    ["the question", "Question", " Or an email?"],
    ["the text", "Text or a conversation", " More."],
  ])("clears the answer when %s changes", async (_what, label, extra) => {
    open({
      permissions: ["models:call", "organization:view"],
      runAnswer: async () => DECISION_ANSWER,
    });
    await userEvent.selectOptions(
      await screen.findByLabelText("Model"),
      "langwatch/instant-preview",
    );
    await userEvent.type(screen.getByLabelText("Text or a conversation"), "Call me on 555-0100.");
    await userEvent.type(screen.getByLabelText("Question"), "Does the reply share a phone number?");
    await userEvent.click(screen.getByRole("button", { name: /Run/ }));
    expect(await screen.findByTestId("playground-Cost")).toBeVisible();

    await userEvent.type(screen.getByLabelText(label), extra);

    expect(screen.queryByTestId("playground-Cost")).toBeNull();
  });
});

describe("given a prompt over its limit", () => {
  /** @scenario "A question over 1,000 characters is refused before the run" */
  it("keeps Run off with a plain message for a long question", async () => {
    open({ permissions: ["models:call", "organization:view"] });
    await userEvent.selectOptions(
      await screen.findByLabelText("Model"),
      "langwatch/instant-preview",
    );
    await userEvent.type(screen.getByLabelText("Text or a conversation"), "Hi");
    fireEvent.change(screen.getByLabelText("Question"), { target: { value: "q".repeat(1_001) } });

    expect(screen.getByText("Shorten the question to 1,000 characters to run it.")).toBeVisible();
    expect(screen.getByRole("button", { name: /Run/ })).toBeDisabled();
  });

  /** @scenario "What to check over 2,000 characters is refused before the run" */
  it("keeps Run off with a plain message for long criteria", async () => {
    open({ permissions: ["models:call", "organization:view"] });
    await userEvent.selectOptions(await screen.findByLabelText("Model"), "langwatch/evals-preview");
    await userEvent.type(screen.getByLabelText("Text or a conversation"), "Hi");
    fireEvent.change(screen.getByLabelText("What to check"), {
      target: { value: "c".repeat(2_001) },
    });

    expect(screen.getByText("Shorten what to check to 2,000 characters to run it.")).toBeVisible();
    expect(screen.getByRole("button", { name: /Run/ })).toBeDisabled();
  });
});

const JUDGE_ANSWER = {
  mode: "judge",
  model: "langwatch/evals-preview",
  latencyMs: 1830,
  costUsd: 0.0000615,
  passed: false,
  score: 0.2,
  reasoning: "The agent promises a refund the policy does not allow.",
};

async function answerAJudgeRun() {
  await userEvent.selectOptions(await screen.findByLabelText("Model"), "langwatch/evals-preview");
  await userEvent.type(screen.getByLabelText("Text or a conversation"), "Agent: refunds for all.");
  await userEvent.type(screen.getByLabelText("What to check"), "Only refunds the policy allows.");
  await userEvent.click(screen.getByRole("button", { name: /Run/ }));
}

describe("given a Judge run that has answered", () => {
  /** @scenario "Changing any input clears the answer" */
  it.each([
    ["what to check", () => userEvent.type(screen.getByLabelText("What to check"), " Politely.")],
    ["the mode", () => userEvent.click(screen.getByRole("radio", { name: "Decision" }))],
    [
      "the model",
      () => userEvent.selectOptions(screen.getByLabelText("Model"), "langwatch/judge-preview"),
    ],
  ])("clears the answer when %s changes", async (_what, change) => {
    open({
      permissions: ["models:call", "organization:view"],
      runAnswer: async () => JUDGE_ANSWER,
    });
    await answerAJudgeRun();
    expect(await screen.findByTestId("playground-Cost")).toBeVisible();

    await change();

    expect(screen.queryByTestId("playground-Cost")).toBeNull();
  });
});

describe("given a Judge run on its way", () => {
  /** @scenario "A run on its way locks its inputs until it answers" */
  it("locks the mode, the text and what to check until it answers", async () => {
    open({
      permissions: ["models:call", "organization:view"],
      runAnswer: () => new Promise(() => void 0),
    });
    await answerAJudgeRun();

    await waitFor(() => expect(screen.getByLabelText("What to check")).toBeDisabled());
    expect(screen.getByLabelText("Text or a conversation")).toBeDisabled();
    for (const mode of screen.getAllByRole("radio")) expect(mode).toBeDisabled();
  });
});

describe("given text at its limit with a trailing newline", () => {
  /** @scenario "Text over 8,000 characters is refused before the run" */
  it("counts what the run sends, so the page refuses only what the server refuses", async () => {
    open({ permissions: ["models:call", "organization:view"] });
    fireEvent.change(await screen.findByLabelText("Text or a conversation"), {
      target: { value: `${"a".repeat(8_000)}\n` },
    });

    expect(screen.getByTestId("playground-text-count")).toHaveTextContent(
      "8,000 / 8,000 characters",
    );
    expect(screen.queryByText("Shorten the text to 8,000 characters to run it.")).toBeNull();
    expect(screen.getByRole("button", { name: /Run/ })).toBeEnabled();
  });
});
