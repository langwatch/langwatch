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

async function openNew() {
  const view = renderWithMonitorHost(
    <NewOnlineEvaluationScreen />,
    new FakeMonitorHost({ grants: GRANTS, editorEnabled: true }),
  );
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

function workflowEvaluation() {
  const evaluator = { ...WORKFLOW, fields: undefined };
  return saved(
    { ...JUDGE, checkType: "workflow", evaluator, mappings: null },
    { evaluatorId: WORKFLOW.id, evaluator, parameters: { strict: true } },
  );
}

beforeEach(() => {
  resetStore();
  store.evaluators = [SAFETY, WORKFLOW];
});

describe("given Specialised model on a new evaluation", () => {
  /** @scenario "A new evaluation runs an evaluator from the project" */
  it("creates the online evaluation on the evaluator picked and writes no evaluator", async () => {
    await openNew();
    await pick(SAFETY.id);
    expect(screen.getByTestId("saved-evaluator")).toHaveTextContent("Unsafe content");
    await save();

    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    expect(wrote("monitors.create")[0]).toMatchObject({
      evaluatorId: SAFETY.id,
      checkType: "azure/content_safety",
      settings: {},
      evaluatorLabel: null,
    });
    expect(wrote("evaluators.create")).toEqual([]);
    expect(wrote("evaluators.update")).toEqual([]);
  });

  /** @scenario "Picking an evaluator that detects personal data asks for the price too" */
  it("shows the price before it saves on a picked PII evaluator", async () => {
    store.evaluators = [PERSONAL_DATA];
    await openNew();
    await pick(PERSONAL_DATA.id);
    await save();

    await screen.findByTestId("pii-price-dialog");
    expect(wrote("monitors.create")).toEqual([]);
    await user().click(await screen.findByTestId("pii-switch-on"));
    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    expect(wrote("monitors.create")[0]).toMatchObject({
      evaluatorId: PERSONAL_DATA.id,
    });
    expect(wrote("evaluators.create")).toEqual([]);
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

  /** @scenario "An evaluator created from the editor comes back picked" */
  it("shows the evaluator just created picked, and says when it cannot be read", async () => {
    const { host } = await openNew();
    await user().click(screen.getByTestId("create-evaluator"));
    expect(host.evaluatorInputs).toEqual(["input", "output"]);
    act(() => host.finishCreatingEvaluator?.("evaluator_gone"));
    await waitFor(() => expect(host.failures).toHaveLength(1));
    expect(host.failures[0]?.fallbackTitle).toBe("Couldn't load the new evaluator");

    await user().click(screen.getByTestId("create-evaluator"));
    act(() => host.finishCreatingEvaluator?.(WORKFLOW.id));
    expect(await screen.findByTestId("saved-evaluator")).toHaveTextContent("Refund policy");
    expect(screen.getByTestId("evaluation-title")).toHaveTextContent("Safe answers");
  });

  /** @scenario "An evaluator created from the editor comes back picked" */
  it("says an evaluator whose read is refused failed to load", async () => {
    const { host } = await openNew();
    await user().click(screen.getByTestId("create-evaluator"));
    store.evaluators = undefined;
    act(() => host.finishCreatingEvaluator?.(WORKFLOW.id));
    await waitFor(() => expect(host.failures).toHaveLength(1));
    expect(host.failures[0]).toMatchObject({ error: expect.any(Error) });
  });

  /** @scenario "What the member changes while a new evaluator is read stays" */
  it.each([
    {
      change: () => user().click(screen.getByTestId("engine-code")),
      shown: () => expect(screen.queryByTestId("saved-evaluator-body")).toBeNull(),
    },
    {
      change: () => pick(SAFETY.id),
      shown: () =>
        expect(screen.getByTestId("saved-evaluator")).toHaveTextContent("Unsafe content"),
    },
  ])("keeps what was picked while the new evaluator was read", async ({ change, shown }) => {
    let finishRead = () => {};
    store.evaluatorRead = new Promise((resolve) => (finishRead = resolve));
    const { host } = await openNew();
    await user().click(screen.getByTestId("create-evaluator"));
    act(() => host.finishCreatingEvaluator?.(WORKFLOW.id));
    await change();
    shown();
    finishRead();
    await pause();
    shown();
    expect(host.failures).toEqual([]);
  });

  /** @scenario "The list says when it is empty or could not be read" */
  it("says there is no evaluator to pick, or that they could not be loaded", async () => {
    store.evaluators = [];
    const empty = await openNew();
    expect(screen.getByTestId("saved-evaluators-empty")).toHaveTextContent(
      "This project has no evaluator to pick yet.",
    );
    empty.unmount();

    store.evaluators = undefined;
    await openNew();
    expect(screen.getByTestId("saved-evaluators-failed")).toHaveTextContent(
      "Couldn't load this project's evaluators.",
    );
    await user().click(screen.getByRole("button", { name: "Retry" }));
    expect(wrote("evaluators.refetch")).toHaveLength(1);
  });

  /** @scenario "A picked evaluator with labels lets the member pick the version" */
  it("saves the label picked, and Test it waits for the save", async () => {
    store.versions[SAFETY.id] = {
      versions: [{ version: 3 }, { version: 2 }],
      labels: [{ label: "production", version: 2 }],
      availableLabels: ["production"],
    };
    await openNew();
    await pick(SAFETY.id);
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
    store.versions[SAFETY.id] = {
      versions: [
        { version: 3, type: "evaluator", config: SAFETY.config },
        { version: 2, type: "evaluator", config: PERSONAL_DATA.config },
      ],
      labels: [{ label: "production", version: 2 }],
      availableLabels: ["production"],
    };
    await openNew();
    await pick(SAFETY.id);
    await user().click(screen.getByRole("combobox", { name: "Uses version" }));
    await user().click(await screen.findByRole("option", { name: /production/ }));
    await save();

    await screen.findByTestId("pii-price-dialog");
    expect(wrote("monitors.create")).toEqual([]);
    await user().click(await screen.findByTestId("pii-switch-on"));
    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    expect(wrote("monitors.create")[0]).toMatchObject({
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
    await openNew();
    await pick(evaluator.id);
    await user().click(screen.getByTestId("run-test"));
    await waitFor(() => expect(wrote("test")).toHaveLength(1));
    expect(wrote("test")[0]).toMatchObject({ draft });
  });
});

describe("given PII detection from before its price, in an organization without the plan", () => {
  /** @scenario "PII detection older than its price is not moved to another evaluator without the plan" */
  it("is not saved on another PII evaluator, whose age is its own", async () => {
    store.evaluators = [PERSONAL_DATA, { ...PERSONAL_DATA, id: "evaluator_pii_new" }];
    store.piiUnavailable = {
      reason: "PII detection needs a paid plan.",
      howToEnable: "Upgrade your plan to use it.",
      upgrade: true,
    };
    const older = { ...JUDGE, checkType: "presidio/pii_detection", evaluator: PERSONAL_DATA };
    const row = { evaluatorId: PERSONAL_DATA.id, enabled: true, ranPiiBeforePrice: true };
    await openSaved(saved({ ...older, mappings: null }, row));
    await user().click(screen.getByTestId("engine-specialised"));
    await pick("evaluator_pii_new");
    await save();

    expect(wrote("monitors.update")).toEqual([]);
    expect(screen.getAllByText(/PII detection cannot run here/)).not.toHaveLength(0);

    await user().click(screen.getByTestId("change-saved-evaluator"));
    await pick(PERSONAL_DATA.id);
    await save();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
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
    await pick(SAFETY.id);
    await save();

    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]).toMatchObject({
      evaluatorId: SAFETY.id,
      checkType: "azure/content_safety",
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
    await pick(SAFETY.id);
    await save();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("monitors.update")[0]).toMatchObject({
      evaluatorId: SAFETY.id,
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
