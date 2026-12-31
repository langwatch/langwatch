/**
 * @vitest-environment jsdom
 *
 * An online evaluation on an evaluator the project already has, and the evaluations set up before
 * the editor: what the editor shows, tests and writes for each.
 * @see modules/monitor/specs/online-evaluation-editor-saved-evaluator.feature
 * @see modules/monitor/specs/online-evaluation-editor-older-evaluations.feature
 */
import { MONITOR_MOVED_QUERY } from "@langwatch/monitor-contract";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import EditOnlineEvaluationScreen from "../edit-online-evaluation.screen.tsx";
import NewOnlineEvaluationScreen from "../new-online-evaluation.screen.tsx";
import { resetStore, store, wrote } from "./online-evaluation-editor-api.fixture.ts";
import { CODE_CASE, JUDGE, KEPT, saved } from "./online-evaluation-editor-moved.fixture.ts";

vi.mock("@langwatch/gateway-client", () => ({
  gatewayClient: { gatewayGuardrails: { list: { useQuery: () => ({ data: [] }) } } },
}));
vi.mock("../../../behavior/monitor-api.ts", async () =>
  (await import("./online-evaluation-editor-api.fixture.ts")).monitorApiModule(),
);

const SAFETY = {
  id: "evaluator_safety",
  name: "Unsafe content",
  type: "evaluator",
  config: { evaluatorType: "azure/content_safety", settings: { severity_threshold: 2 } },
  engine: null,
  workflowId: null,
  version: 3,
  fields: [
    { identifier: "input", type: "str", optional: true },
    { identifier: "output", type: "str", optional: true },
  ],
};

const PERSONAL_DATA = {
  ...SAFETY,
  id: "evaluator_pii",
  name: "Personal data",
  config: { evaluatorType: "presidio/pii_detection", settings: {} },
};

const WORKFLOW = {
  id: "evaluator_workflow",
  name: "Refund policy",
  type: "workflow",
  config: {},
  engine: null,
  workflowId: "workflow_7",
  version: 1,
  fields: [{ identifier: "output", type: "str" }],
};

const GRANTS = new Set(["evaluations:view", "evaluations:manage", "analytics:view", "cost:view"]);

const user = () => userEvent.setup({ pointerEventsCheck: 0 });

async function pause() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 600));
  });
}

function renderNew() {
  return renderWithMonitorHost(
    <NewOnlineEvaluationScreen />,
    new FakeMonitorHost({ grants: GRANTS, editorEnabled: true }),
  );
}

async function openNew() {
  const view = renderNew();
  fireEvent.change(screen.getByTestId("evaluation-name"), { target: { value: "Safe answers" } });
  await user().click(screen.getByTestId("engine-specialised"));
  await pause();
  return view;
}

async function openSaved(monitor: unknown) {
  store.saved = monitor;
  const view = renderWithMonitorHost(
    <EditOnlineEvaluationScreen />,
    new FakeMonitorHost({
      params: { monitorId: "monitor_1" },
      grants: GRANTS,
      editorEnabled: true,
    }),
  );
  await pause();
  return view;
}

async function pick(id: string) {
  await user().click(screen.getByTestId(`saved-evaluator-choice-${id}`));
}

async function save() {
  await user().click(screen.getByTestId("save-evaluation"));
  await pause();
}

/** A saved evaluation that runs an evaluator of the project as it is. */
function runs(
  row: { id: string; name: string; type: string; config: Record<string, unknown> },
  overrides: Record<string, unknown> = {},
) {
  const { evaluatorType } = row.config;
  const checkType = typeof evaluatorType === "string" ? evaluatorType : "workflow";
  const evaluator = { ...row, fields: undefined };
  return saved(
    { ...JUDGE, checkType, evaluator, mappings: null },
    { evaluatorId: row.id, evaluator, ...overrides },
  );
}

const workflowEvaluation = () => runs(WORKFLOW, { parameters: { strict: true } });

beforeEach(() => {
  resetStore();
  store.evaluators = [SAFETY, WORKFLOW];
});

describe("given the tile for the project's workflow evaluators", () => {
  /** @scenario "Workflow is offered only where the project has a workflow evaluator" */
  it("offers no tile without a workflow evaluator, and lists only those with one", async () => {
    store.evaluators = [SAFETY, PERSONAL_DATA];
    const without = renderNew();
    await pause();
    expect(screen.queryByTestId("engine-specialised")).toBeNull();
    without.unmount();

    store.evaluators = [SAFETY, WORKFLOW];
    await openNew();
    expect(screen.getByTestId("engine-specialised")).toHaveTextContent("Workflow");
    expect(screen.getByTestId("saved-evaluators")).toHaveTextContent(/^Refund policy$/);
    expect(screen.queryByRole("textbox", { name: "Search evaluators" })).toBeNull();
    expect(screen.queryByText("Create an evaluator")).toBeNull();
  });

  /** @scenario "Workflow is offered only where the project has a workflow evaluator" */
  it("says the evaluators could not be read and reads them again", async () => {
    store.evaluators = undefined;
    await openNew();
    expect(screen.getByTestId("saved-evaluators-failed")).toHaveTextContent(
      "Couldn't load this project's evaluators.",
    );
    await user().click(screen.getByRole("button", { name: "Retry" }));
    expect(wrote("evaluators.refetch")).toHaveLength(1);
  });
});

describe("given an evaluation on an evaluator the form cannot show", () => {
  const DESCRIBED = {
    ...SAFETY,
    id: "evaluator_described",
    name: "Embarrassing replies",
    config: {
      evaluatorType: "langevals/llm_boolean",
      settings: { model: "langwatch/instant-evals", prompt: "Is {{output}} embarrassing?" },
    },
    engine: {
      kind: "decision",
      resultType: "pass_fail",
      reasons: {
        options: [{ name: "rude", description: "It insults the customer" }],
        askWhen: "fail",
      },
    },
  };

  /** @scenario "A judge the form cannot show is kept, and can be written again" */
  it("shows it under its own engine, keeps it through another pick, and starts over on Change", async () => {
    await openSaved(runs(DESCRIBED));
    const decision = screen.getByTestId("engine-decision");
    expect(decision).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText("Ready-made check")).toBeNull();
    expect(screen.getByTestId("saved-evaluator")).toHaveTextContent("Embarrassing replies");

    await user().click(screen.getByTestId("engine-code"));
    expect(screen.queryByTestId("saved-evaluator")).toBeNull();
    await user().click(screen.getByTestId("engine-decision"));
    expect(screen.getByTestId("saved-evaluator")).toHaveTextContent("Embarrassing replies");

    await user().click(screen.getByTestId("change-saved-evaluator"));
    expect(screen.queryByTestId("saved-evaluator")).toBeNull();
    expect(await screen.findByTestId("judge-prompt")).toBeInTheDocument();
    expect(screen.getByTestId("engine-decision")).toHaveAttribute("aria-pressed", "true");
  });

  /** @scenario "An older evaluation keeps its ready-made check" */
  it("shows a ready-made check picked, with nothing else to pick", async () => {
    store.evaluators = [SAFETY];
    await openSaved(runs(SAFETY));
    const tile = screen.getByTestId("engine-specialised");
    expect(tile).toHaveAttribute("aria-pressed", "true");
    expect(tile).toHaveTextContent("Ready-made check");
    expect(screen.getByTestId("saved-evaluator")).toHaveTextContent("Unsafe content");
    expect(screen.queryByTestId("change-saved-evaluator")).toBeNull();
  });
});

describe("given a new evaluation on a workflow evaluator", () => {
  /** @scenario "A new evaluation runs an evaluator from the project" */
  it("creates the online evaluation on the evaluator picked and writes no evaluator", async () => {
    await openNew();
    await pick(WORKFLOW.id);
    expect(screen.getByTestId("saved-evaluator")).toHaveTextContent("Refund policy");
    await save();

    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    expect(wrote("monitors.create")[0]).toMatchObject({
      evaluatorId: WORKFLOW.id,
      checkType: "workflow",
      settings: {},
      evaluatorLabel: null,
    });
    expect(wrote("evaluators.create")).toEqual([]);
    expect(wrote("evaluators.update")).toEqual([]);
  });

  /** @scenario "Save asks for an evaluator while none is picked" */
  it("asks to pick an evaluator and saves nothing", async () => {
    await openNew();
    await save();
    expect(screen.getByTestId("saved-evaluator-error")).toHaveTextContent("Pick an evaluator.");
    expect(wrote("monitors.create")).toEqual([]);
  });

  /** @scenario "A picked evaluator says at once what the query does not give it" */
  it("names the missing field as soon as the evaluator is picked", async () => {
    const fields = [{ identifier: "question", type: "str" }];
    store.evaluators = [SAFETY, { ...WORKFLOW, fields }];
    await openNew();
    await pick(WORKFLOW.id);
    expect(screen.getByTestId("saved-evaluator-error")).toHaveTextContent(
      "Refund policy reads question, which the query does not select.",
    );
    expect(screen.getByTestId("test-blocked")).toHaveTextContent("Finish How to judge to test it.");
    expect(screen.queryByText("Fix the marked fields to save.")).toBeNull();
  });

  /** @scenario "A picked evaluator with labels lets the member pick the version" */
  it("saves the label picked, and Test it waits for the save", async () => {
    store.evaluators = [{ ...WORKFLOW, version: 3 }];
    store.versions[WORKFLOW.id] = {
      versions: [{ version: 3 }, { version: 2 }],
      labels: [{ label: "production", version: 2 }],
      availableLabels: ["production"],
    };
    await openNew();
    await pick(WORKFLOW.id);
    await user().click(screen.getByRole("combobox", { name: "Uses version" }));
    await user().click(await screen.findByRole("option", { name: /production/ }));
    expect(screen.getByTestId("test-blocked")).toHaveTextContent(
      "Test it would run v3, and you picked v2. Save your changes to test v2.",
    );
    await save();
    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    expect(wrote("monitors.create")[0]).toMatchObject({ evaluatorLabel: "production" });
  });

  /** @scenario "The editor asks the price by the version the picked label points at" */
  it("shows the price for a label at a PII version of an evaluator that now checks safety", async () => {
    const createdAt = new Date("2026-12-12T10:00:00Z");
    store.versions[SAFETY.id] = {
      versions: [
        { id: "v3", version: 3, createdAt, type: "evaluator", config: SAFETY.config },
        { id: "v2", version: 2, createdAt, type: "evaluator", config: PERSONAL_DATA.config },
      ],
      labels: [{ label: "production", version: 2 }],
      availableLabels: ["production"],
    };
    await openSaved(runs(SAFETY, { enabled: true }));
    await user().click(screen.getByRole("combobox", { name: "Uses version" }));
    await user().click(await screen.findByRole("option", { name: /production/ }));
    await save();

    await screen.findByTestId("pii-price-dialog");
    expect(wrote("monitors.update")).toEqual([]);
    await user().click(await screen.findByTestId("pii-switch-on"));
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]).toMatchObject({
      evaluatorLabel: "production",
    });
  });

  /** @scenario "Test it runs the evaluator picked" */
  it.each([
    {
      evaluator: SAFETY,
      draft: {
        evaluatorType: "azure/content_safety",
        settings: { severity_threshold: 2 },
      },
    },
    {
      evaluator: WORKFLOW,
      draft: { evaluatorType: "custom/workflow_7", workflowId: "workflow_7" },
    },
  ])("tests with $evaluator.name", async ({ evaluator, draft }) => {
    await openSaved(runs(evaluator));
    await user().click(screen.getByTestId("run-test"));
    await waitFor(() => expect(wrote("test")).toHaveLength(1));
    expect(wrote("test")[0]).toMatchObject({ draft });
  });
});

describe("given a saved evaluation with a judge of its own", () => {
  /** @scenario "Dropping a label asks the price when the latest version is PII detection" */
  it("shows the price when it goes from a label at an LLM judge to a latest version at PII", async () => {
    const versionOf = (version: number, config: unknown) => ({
      id: `version_${version}`,
      version,
      type: "evaluator",
      config,
      engine: null,
      workflowId: null,
      commitMessage: null,
      author: null,
      authorKind: "user",
      createdAt: new Date("2026-12-12T10:00:00Z"),
      labels: [],
    });
    store.versions["evaluator_saved"] = {
      versions: [versionOf(2, PERSONAL_DATA.config), versionOf(1, JUDGE.evaluator.config)],
      labels: [{ label: "production", version: 1 }],
      availableLabels: ["production"],
    };
    await openSaved(saved(JUDGE, { enabled: true, evaluatorLabel: "production" }));
    await user().click(screen.getByTestId("open-history"));
    await user().click(within(await screen.findByTestId("pin-version")).getByRole("combobox"));
    await user().click(await screen.findByRole("option", { name: /latest/ }));
    const history = screen.getByTestId("version-history");
    await user().click(within(history).getAllByRole("button", { name: "Close" })[0]!);
    await waitFor(() => expect(screen.queryByTestId("version-history")).toBeNull());
    await save();

    await screen.findByTestId("pii-price-dialog");
    expect(wrote("monitors.update")).toEqual([]);
    await user().click(await screen.findByTestId("pii-switch-on"));
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]).toMatchObject({
      evaluatorLabel: null,
    });
    expect(wrote("evaluators.update")).toEqual([]);
  });

  /** @scenario "An existing evaluation is moved to another evaluator" */
  it("points at the evaluator picked, on its latest version, and leaves its own alone", async () => {
    await openSaved(saved(JUDGE, { evaluatorLabel: "production", parameters: { model: "x" } }));
    await user().click(screen.getByTestId("engine-specialised"));
    await pick(WORKFLOW.id);
    await save();

    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]).toMatchObject({
      evaluatorId: WORKFLOW.id,
      checkType: "workflow",
      settings: {},
      evaluatorLabel: null,
    });
    expect(wrote("evaluators.update")).toEqual([]);
    expect(screen.queryByTestId("save-version-dialog")).toBeNull();
  });
});

describe("given an evaluator other online evaluations run too", () => {
  const code = "class Code:\n    def __call__(self, output: str = None):\n        return {}";
  const onSharedCode = () =>
    saved(
      {
        ...CODE_CASE,
        mappings: null,
        evaluator: {
          type: "code",
          config: { code, inputs: [{ identifier: "output", type: "str" }] },
        } as never,
      },
      { query: "SELECT Input AS input, Output AS output FROM traces" },
    );

  /** @scenario "Saving with the code unchanged leaves a shared code evaluator alone" */
  it("saves a new name and writes no version of the code evaluator", async () => {
    await openSaved(onSharedCode());
    fireEvent.click(screen.getByTestId("edit-evaluation-name"));
    fireEvent.change(screen.getByTestId("evaluation-name"), { target: { value: "Renamed" } });
    await save();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]).toMatchObject({ name: "Renamed" });
    expect(wrote("evaluators.update")).toEqual([]);
  });

  /** @scenario "Changing a shared evaluator names the evaluations that run it" */
  it("names the other evaluations once How to judge changes", async () => {
    store.monitors = [
      { id: "monitor_1", name: "Price told", evaluatorId: "evaluator_saved" },
      { id: "monitor_2", name: "Refund tone", evaluatorId: "evaluator_saved" },
      { id: "monitor_3", name: "Unrelated", evaluatorId: "evaluator_other" },
    ];
    await openSaved(saved(JUDGE));
    expect(screen.queryByTestId("save-notes")).toBeNull();
    fireEvent.change(await screen.findByTestId("judge-prompt"), {
      target: { value: "Was the guest told the full price?" },
    });
    expect(await screen.findByTestId("save-notes")).toHaveTextContent(
      "Its evaluator is also run by Refund tone. Your change to How to judge can change what they judge too.",
    );
  });
});

describe("given a saved evaluation on a workflow evaluator", () => {
  /** @scenario "A workflow evaluation shows its evaluator and leaves it alone" */
  it("shows the workflow picked and keeps it on save", async () => {
    await openSaved(workflowEvaluation());

    expect(screen.getByTestId("engine-specialised")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("saved-evaluator")).toHaveTextContent("Refund policy");
    expect(screen.getByTestId("saved-evaluator")).toHaveTextContent("Workflow");
    const link = screen.getByTestId("edit-saved-evaluator");
    expect(link).toHaveAttribute("href", "/web-app/studio/workflow_7");
    expect(link).toHaveAttribute("target", "_blank");

    await save();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]).toMatchObject({
      evaluatorId: WORKFLOW.id,
      checkType: "workflow",
      settings: { strict: true },
      query: MONITOR_MOVED_QUERY,
    });
    expect(wrote("evaluators.update")).toEqual([]);
  });

  /** @scenario "A workflow evaluation is given a judge written in the editor" */
  it("creates an evaluator for the judge written and points the evaluation at it", async () => {
    await openSaved(workflowEvaluation());
    await user().click(screen.getByTestId("engine-llm_judge"));
    fireEvent.change(await screen.findByTestId("judge-prompt"), {
      target: { value: "Does {{input}} name the price?" },
    });
    await save();

    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("evaluators.create")).toHaveLength(1);
    expect(wrote("monitors.update")[0]).toMatchObject({
      evaluatorId: "evaluator_1",
      checkType: "langevals/llm_boolean",
      settings: {},
    });
    expect(wrote("evaluators.update")).toEqual([]);
  });
});

describe("given an evaluation set up before online evaluations had a query", () => {
  const older = (overrides: Record<string, unknown>) => ({
    ...saved(JUDGE, { preconditions: KEPT }),
    query: null,
    matchPlan: null,
    endRule: null,
    ...overrides,
  });

  /** @scenario "Saving an evaluation without a query keeps what it judges" */
  it("saves the query of its level and everything else as it was", async () => {
    await openSaved(older({}));
    expect(screen.queryByTestId("save-notes")).toBeNull();
    expect(screen.getByTestId("own-inputs")).toHaveTextContent(JUDGE.reads);
    await save();

    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]).toMatchObject({
      query: MONITOR_MOVED_QUERY,
      preconditions: KEPT,
      mappings: JUDGE.mappings,
      checkType: JUDGE.checkType,
      evaluatorId: "evaluator_saved",
    });
    expect(wrote("evaluators.update")).toEqual([]);
  });

  /** @scenario "The first evaluator of an older evaluation keeps its stored settings" */
  it.each([
    {
      checkType: "presidio/pii_detection",
      parameters: { entities: { email_address: true }, language: "nl" },
    },
    {
      checkType: "langevals/llm_boolean",
      parameters: { model: "openai/gpt-5", prompt: "Is it polite?", max_tokens: 4000 },
    },
  ])("creates the first $checkType evaluator as it was stored", async (stored) => {
    await openSaved(older({ ...stored, evaluatorId: null, evaluator: null }));
    await save();
    await waitFor(() => expect(wrote("evaluators.create")).toHaveLength(1));
    expect(wrote("evaluators.create")[0]).toMatchObject({
      config: { settings: stored.parameters },
    });
  });

  /** @scenario "A judge that becomes a new evaluator keeps its examples" */
  it("writes the example a deleted evaluator's judge held on the new evaluator", async () => {
    const example = {
      annotationId: "annotation_1",
      variables: { output: "Sure, whatever." },
      expected: { passed: false },
      note: "",
    };
    const running = older({});
    const evaluator = {
      ...running.evaluator,
      engine: { kind: "llm_judge", resultType: "pass_fail", examples: [example] },
      archivedAt: "2026-12-01T09:00:00.000Z",
    };
    await openSaved({ ...running, evaluator });
    await save();
    await waitFor(() => expect(wrote("evaluators.create")).toHaveLength(1));
    expect(wrote("evaluators.create")[0]).toMatchObject({
      examples: { add: [example], remove: [] },
    });
  });

  /** @scenario "An evaluation still running a deleted evaluator is saved on a new one" */
  it("saves the judge of a deleted evaluator as a new evaluator", async () => {
    const running = older({ evaluatorLabel: "production" });
    const evaluator = { ...running.evaluator, archivedAt: "2026-12-01T09:00:00.000Z" };
    await openSaved({ ...running, evaluator });
    expect(screen.getByTestId("engine-llm_judge")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("save-notes")).toHaveTextContent(
      "Its evaluator was deleted. Saving here creates one.",
    );
    await save();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("evaluators.create")).toHaveLength(1);
    expect(wrote("monitors.update")[0]).toMatchObject({
      evaluatorId: "evaluator_1",
      evaluatorLabel: null,
    });
    expect(wrote("evaluators.update")).toEqual([]);
  });

  /** @scenario "The label of a deleted evaluator is not kept" */
  it("saves the judge written on its latest version, not on the old label", async () => {
    await openSaved(older({ evaluator: null, evaluatorLabel: "production" }));
    await user().click(screen.getByTestId("engine-specialised"));
    await pick(WORKFLOW.id);
    await save();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]).toMatchObject({
      evaluatorId: WORKFLOW.id,
      evaluatorLabel: null,
    });
  });

  /** @scenario "An evaluation that runs only when code calls it opens in the form" */
  it("opens one code runs in the form, and says a save judges new traces", async () => {
    await openSaved(older({ executionMode: "MANUALLY" }));
    expect(screen.queryByTestId("edit-not-here")).toBeNull();
    expect(screen.getByTestId("save-notes")).toHaveTextContent(
      "Today it runs only when your code calls it.",
    );
    await save();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]).toMatchObject({ query: MONITOR_MOVED_QUERY });
  });

  /** @scenario "The editor says before a save when it changes when conversations are judged" */
  it("says at the top that a save changes when conversations are judged", async () => {
    await openSaved(older({ level: "thread", threadIdleTimeout: null, preconditions: [] }));
    expect(screen.getByTestId("save-notes")).toHaveTextContent(
      "Today it judges a conversation again on every new trace. Once you save here, it judges each conversation once, when the conversation ends.",
    );
    expect(wrote("monitors.update")).toEqual([]);
  });

  /** @scenario "A guardrail is said to be edited on its evaluator" */
  it("explains a guardrail and links to its evaluator", async () => {
    const { host } = await openSaved(older({ executionMode: "AS_GUARDRAIL" }));
    expect(screen.getByTestId("edit-not-here")).toHaveTextContent("runs where your code calls it");
    expect(screen.getByRole("link", { name: "Edit evaluator" })).toHaveAttribute(
      "href",
      "/web-app/evaluators/evaluator_saved",
    );
    expect(screen.queryByTestId("how-to-judge")).toBeNull();
    expect(host.overlays).toEqual([]);
  });

  /** @scenario "An evaluation at a level the editor does not know is not edited here" */
  it("says why an unknown level is not edited here", async () => {
    await openSaved(older({ level: "span" }));
    expect(screen.getByTestId("edit-not-here")).toHaveTextContent(
      "The level it judges at could not be read.",
    );
    expect(screen.queryByTestId("how-to-judge")).toBeNull();
  });
});
