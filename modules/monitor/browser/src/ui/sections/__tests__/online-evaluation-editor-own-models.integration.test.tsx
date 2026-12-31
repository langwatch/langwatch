/**
 * @vitest-environment jsdom
 *
 * LangWatch's own models in the editor: LangWatch Evals under LLM judge, LangWatch Instant under
 * Decision model, and the id each one is saved with.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import EditOnlineEvaluationScreen from "../edit-online-evaluation.screen.tsx";
import NewOnlineEvaluationScreen from "../new-online-evaluation.screen.tsx";
import { resetStore, store, wrote } from "./online-evaluation-editor-api.fixture.ts";
import { judgeOf, PROMPT, saved } from "./online-evaluation-editor-moved.fixture.ts";

vi.mock("../../../behavior/monitor-api.ts", async () =>
  (await import("./online-evaluation-editor-api.fixture.ts")).monitorApiModule(),
);

const GRANTS = new Set(["evaluations:view", "evaluations:manage", "analytics:view", "cost:view"]);
const EVALS = "LangWatch Evals (preview)";

const user = () => userEvent.setup({ pointerEventsCheck: 0 });

async function pause() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 600));
  });
}

async function openNew({ judgeRouted }: { judgeRouted: boolean }) {
  renderWithMonitorHost(
    <NewOnlineEvaluationScreen />,
    new FakeMonitorHost({ grants: GRANTS, editorEnabled: true, judgeRouted }),
  );
  fireEvent.change(screen.getByTestId("evaluation-name"), { target: { value: "Polite" } });
  await pause();
}

async function openSaved({ model, judgeRouted }: { model: string; judgeRouted: boolean }) {
  store.saved = saved({
    checkType: "langevals/llm_boolean",
    level: "trace",
    evaluator: judgeOf("langevals/llm_boolean", { ...PROMPT, model }) as never,
    mappings: null,
  });
  renderWithMonitorHost(
    <EditOnlineEvaluationScreen />,
    new FakeMonitorHost({
      params: { monitorId: "monitor_1" },
      grants: GRANTS,
      editorEnabled: true,
      judgeRouted,
    }),
  );
  await pause();
}

async function save() {
  fireEvent.change(await screen.findByTestId("judge-prompt"), {
    target: { value: "Is {{output}} polite?" },
  });
  await user().click(screen.getByTestId("save-evaluation"));
  await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
}

const isPicked = (engine: string) =>
  expect(screen.getByTestId(`engine-${engine}`)).toHaveAttribute("aria-checked", "true");

beforeEach(resetStore);

describe("given LangWatch's models are released and the judge router answers", () => {
  /** @scenario "An LLM judge can run on LangWatch Evals" */
  it("offers LangWatch Evals in the LLM judge and saves its id", async () => {
    await openNew({ judgeRouted: true });
    await user().click(screen.getByTestId("engine-llm_judge"));
    await user().click(await screen.findByRole("button", { name: EVALS }));
    expect(screen.getByTestId("llm-model")).toHaveTextContent("langwatch/evals-preview");
    expect(screen.queryByTestId("editing-mode-switch")).toBeNull();
    isPicked("llm_judge");

    await save();
    expect(wrote("evaluators.create")[0]).toMatchObject({
      config: {
        evaluatorType: "langevals/llm_boolean",
        settings: { model: "langwatch/evals-preview" },
      },
    });
  });

  /** @scenario "An LLM judge can run on LangWatch Evals" */
  it("opens a judge saved on LangWatch Evals as an LLM judge", async () => {
    await openSaved({ model: "langwatch/evals-preview", judgeRouted: true });
    isPicked("llm_judge");
    expect(await screen.findByTestId("llm-model")).toHaveTextContent("langwatch/evals-preview");
  });

  /** @scenario "An LLM judge in a project with no provider starts on LangWatch Evals" */
  it("starts an LLM judge on LangWatch Evals without a provider", async () => {
    store.providers = [];
    await openNew({ judgeRouted: true });
    await user().click(screen.getByTestId("engine-llm_judge"));
    expect(await screen.findByTestId("llm-model")).toHaveTextContent("langwatch/evals-preview");
    await save();
  });

  /** @scenario "A new decision judge is saved on LangWatch Instant's own id" */
  it("saves a new Decision model judge as langwatch/instant-preview", async () => {
    await openNew({ judgeRouted: true });
    await user().click(screen.getByTestId("engine-decision"));
    await save();
    expect(wrote("evaluators.create")[0]).toMatchObject({
      config: { settings: { model: "langwatch/instant-preview" } },
    });
  });
});

describe("given LangWatch Evals cannot answer", () => {
  /** @scenario "LangWatch Evals is offered only where it can answer" */
  it.each([
    { reason: "the judge router is off", judgeRouted: false, hostedReleased: true },
    { reason: "LangWatch's models are not released", judgeRouted: true, hostedReleased: false },
  ])("does not list it while $reason", async ({ judgeRouted, hostedReleased }) => {
    store.hostedReleased = hostedReleased;
    await openNew({ judgeRouted });
    await user().click(screen.getByTestId("engine-llm_judge"));
    expect(await screen.findByTestId("llm-model")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: EVALS })).toBeNull();
  });

  /** @scenario "LangWatch Evals is offered only where it can answer" */
  it("still lists it for a judge saved on it", async () => {
    await openSaved({ model: "langwatch/evals-preview", judgeRouted: false });
    expect(await screen.findByRole("button", { name: EVALS })).toBeInTheDocument();
  });
});
