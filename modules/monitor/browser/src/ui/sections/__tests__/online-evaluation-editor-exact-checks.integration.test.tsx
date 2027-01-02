/**
 * @vitest-environment jsdom
 *
 * Exact checks in the editor: Exact match and Text rules as plain choices, their code, and the
 * member's own code once it is changed.
 * @see modules/monitor/specs/online-evaluation-editor-exact-checks.feature
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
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

const page = vi.hoisted(() => ({ hasUnsavedChanges: (): boolean => false }));
vi.mock("@langwatch/browser-host/unsaved-changes-guard", () => ({
  UnsavedChangesGuard: ({ hasUnsavedChanges }: { hasUnsavedChanges: () => boolean }) => {
    page.hasUnsavedChanges = hasUnsavedChanges;
    return null;
  },
}));

const GRANTS = new Set(["evaluations:view", "evaluations:manage", "analytics:view", "cost:view"]);
const BOTH_OUTPUTS =
  "SELECT TraceId, CapturedOutput AS output, CapturedInput AS expected_output FROM traces";

const user = () => userEvent.setup({ pointerEventsCheck: 0 });

async function pause() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 600));
  });
}

async function openNew({ statement }: { statement?: string } = {}) {
  renderWithMonitorHost(
    <NewOnlineEvaluationScreen />,
    new FakeMonitorHost({ grants: GRANTS, editorEnabled: true }),
  );
  fireEvent.change(screen.getByTestId("evaluation-name"), { target: { value: "Exact answers" } });
  if (statement) {
    await user().click(screen.getByText("Query", { selector: "span" }));
    fireEvent.change(screen.getByTestId("query-statement"), { target: { value: statement } });
    await pause();
  }
  await user().click(screen.getByTestId("engine-exact_checks"));
  await pause();
}

function openSavedMatch() {
  return openSaved({
    checkType: "langevals/exact_match",
    evaluator: judgeOf("langevals/exact_match", { case_sensitive: true }),
  });
}

async function openSaved(
  { checkType, evaluator }: { checkType: string; evaluator: ReturnType<typeof judgeOf> },
  overrides: Record<string, unknown> = {},
  grants = GRANTS,
) {
  store.saved = saved(
    { checkType, level: "trace", evaluator: evaluator as never, mappings: null },
    { query: BOTH_OUTPUTS, ...overrides },
  );
  renderWithMonitorHost(
    <EditOnlineEvaluationScreen />,
    new FakeMonitorHost({
      params: { monitorId: "monitor_1" },
      grants,
      editorEnabled: true,
    }),
  );
  await pause();
}

const picker = () => within(screen.getByTestId("exact-check-picker"));
const pickCheck = (name: string) => user().click(picker().getByText(name));
const choice = (name: string) => screen.getByRole("checkbox", { name });
const codeBox = () => screen.findByTestId<HTMLTextAreaElement>("judge-code");

async function save() {
  await user().click(screen.getByTestId("save-evaluation"));
  await pause();
}

async function changeCode() {
  await user().click(screen.getByTestId("show-code"));
  const { value } = await codeBox();
  fireEvent.change(await codeBox(), { target: { value: `${value}# mine\n` } });
}

beforeEach(resetStore);

describe("given Exact checks on a new evaluation", () => {
  /** @scenario "Exact checks opens on the check the query can run" */
  it("opens on Text rules, missing nothing, over a query with no expected output", async () => {
    await openNew();
    expect(picker().getByRole("radio", { name: "Text rules" })).toBeChecked();
    expect(picker().getByRole("radio", { name: "Exact match" })).toBeEnabled();
    expect(picker().getByRole("radio", { name: "Query result" })).toBeEnabled();
    expect(screen.queryByTestId("exact-check-missing")).toBeNull();
  });

  /** @scenario "Exact checks opens on the check picked last" */
  it("opens on Exact match again after another engine was picked", async () => {
    await openNew();
    await pickCheck("Exact match");
    await user().click(screen.getByTestId("engine-llm_judge"));
    await user().click(screen.getByTestId("engine-exact_checks"));
    expect(picker().getByRole("radio", { name: "Exact match" })).toBeChecked();
  });

  /** @scenario "Exact checks opens on Exact match where the query selects what it compares" */
  it("opens on Exact match over one, overlooking case, spaces and punctuation", async () => {
    await openNew({ statement: BOTH_OUTPUTS });
    expect(picker().getByRole("radio", { name: "Exact match" })).toBeChecked();
    expect(choice("Ignore upper and lower case")).toBeChecked();
    expect(choice("Ignore spaces at the start and end")).toBeChecked();
    expect(choice("Ignore punctuation")).toBeChecked();
  });

  /** @scenario "Switching the check keeps what each one holds" */
  it("keeps the switches and the rules while the check changes", async () => {
    await openNew();
    await pickCheck("Exact match");
    await user().click(choice("Ignore punctuation"));
    await pickCheck("Text rules");
    fireEvent.change(screen.getByLabelText("Rule 1 text"), { target: { value: "refund" } });
    await pickCheck("Query result");
    expect(screen.getByTestId("query-judge-body")).toBeInTheDocument();
    await pickCheck("Text rules");
    expect(screen.getByLabelText("Rule 1 text")).toHaveValue("refund");
    await pickCheck("Exact match");
    expect(choice("Ignore punctuation")).not.toBeChecked();
  });

  /** @scenario "Exact match saves its switches" */
  it("writes langevals/exact_match with its switches and no daily cap", async () => {
    await openNew({ statement: BOTH_OUTPUTS });
    expect(screen.queryByTestId("exact-check-missing")).toBeNull();
    await user().click(choice("Ignore upper and lower case"));
    expect(screen.queryByTestId("daily-cap")).toBeNull();
    await save();
    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    expect(wrote("evaluators.create")[0]).toMatchObject({
      type: "evaluator",
      config: {
        evaluatorType: "langevals/exact_match",
        settings: { case_sensitive: true, trim_whitespace: true, remove_punctuation: true },
      },
    });
    expect(wrote("monitors.create")[0]).toMatchObject({
      checkType: "langevals/exact_match",
      dailyCapUsd: null,
    });
  });

  /** @scenario "Exact match asks for the expected output" */
  it("asks for the expected output and writes nothing without it", async () => {
    await openNew();
    await pickCheck("Exact match");
    await save();
    expect(screen.getByTestId("exact-checks-body")).toHaveTextContent(
      "Pick the two fields to compare.",
    );
    expect(wrote("evaluators.create")).toEqual([]);
  });

  /** @scenario "Exact match shows the two fields it compares and takes another" */
  it("shows the output beside an empty field, which one pick fills", async () => {
    await openNew();
    await pickCheck("Exact match");
    expect(screen.getByTestId("compared-output")).toHaveTextContent("output");
    expect(screen.getByTestId("exact-check-missing")).toHaveTextContent("Pick the two fields");

    await user().click(screen.getByTestId("compared-expected_output-input"));
    await user().click(await screen.findByText("Tools called"));
    await pause();
    expect(screen.queryByTestId("exact-check-missing")).toBeNull();
    expect(screen.getByTestId("compared-expected_output")).toHaveTextContent("tools");

    const cleared = within(screen.getByTestId("compared-expected_output"));
    await user().click(cleared.getByTestId("clear-mapping-button"));
    await pause();
    expect(screen.getByTestId("exact-check-missing")).toBeInTheDocument();
  });

  /** @scenario "Exact match says why its two fields are off" */
  it.each([
    {
      name: "says more than the fields can show",
      statement: `${BOTH_OUTPUTS} ORDER BY OccurredAt DESC LIMIT 5`,
      why: "The query says more than these fields can show",
    },
    { name: "is empty", statement: " ", why: "The query is empty." },
  ])("gives the reason and opens the query when it $name", async ({ statement, why }) => {
    await openNew({ statement });
    await pickCheck("Exact match");
    expect(screen.getByTestId("compared-closed")).toHaveTextContent(why);

    await user().click(screen.getByText("Variables", { selector: "span" }));
    expect(screen.queryByTestId("query-statement")).toBeNull();
    const closed = within(screen.getByTestId("compared-closed"));
    await user().click(closed.getByRole("button", { name: "Open Query" }));
    expect(screen.getByTestId("query-statement")).toBeInTheDocument();
  });

  /** @scenario "A field Text rules reads is added with one press" */
  it("adds the input a rule reads to the query", async () => {
    await openNew({ statement: "SELECT TraceId, CapturedOutput AS output FROM traces" });
    fireEvent.change(screen.getByLabelText("Rule 1 reads"), { target: { value: "input" } });
    expect(screen.getByTestId("exact-check-missing")).toHaveTextContent("Text rules read input");
    await user().click(screen.getByRole("button", { name: "Add input" }));
    await pause();
    expect(screen.queryByTestId("exact-check-missing")).toBeNull();
    expect(screen.getByTestId<HTMLTextAreaElement>("query-statement").value).toContain(
      "CapturedInput AS input",
    );
  });

  /** @scenario "Text rules saves its rules" */
  it("writes langevals/basic with the rules in order", async () => {
    await openNew();
    await pickCheck("Text rules");
    fireEvent.change(screen.getByLabelText("Rule 1 check"), { target: { value: "not_contains" } });
    fireEvent.change(screen.getByLabelText("Rule 1 text"), { target: { value: "as an AI" } });
    await user().click(screen.getByTestId("add-text-rule"));
    fireEvent.change(screen.getByLabelText("Rule 2 reads"), { target: { value: "input" } });
    fireEvent.change(screen.getByLabelText("Rule 2 text"), { target: { value: "refund" } });
    await user().click(screen.getByTestId("add-text-rule"));
    await user().click(screen.getByRole("button", { name: "Remove rule 3" }));
    await save();
    await waitFor(() => expect(wrote("evaluators.create")).toHaveLength(1));
    expect(wrote("evaluators.create")[0]).toMatchObject({
      config: {
        evaluatorType: "langevals/basic",
        settings: {
          rules: [
            { field: "output", rule: "not_contains", value: "as an AI" },
            { field: "input", rule: "contains", value: "refund" },
          ],
        },
      },
    });
  });

  /** @scenario "An empty rule is refused" */
  it("asks for the text of an empty rule and writes nothing", async () => {
    await openNew();
    await pickCheck("Text rules");
    await save();
    expect(screen.getByTestId("exact-checks-body")).toHaveTextContent(
      "Write the text of each rule, or remove the empty one.",
    );
    expect(wrote("evaluators.create")).toEqual([]);
  });
});

describe("given a saved LLM judge with a daily cap", () => {
  const openCapped = (overrides: Record<string, unknown> = {}, grants = GRANTS) =>
    openSaved(
      {
        checkType: "langevals/llm_boolean",
        evaluator: judgeOf("langevals/llm_boolean", PROMPT),
      },
      { dailyCapUsd: 5, ...overrides },
      grants,
    );
  const onProduction = () => {
    const labels = [{ label: "production", version: 1 }];
    store.versions = { evaluator_saved: { versions: [], labels, availableLabels: ["production"] } };
  };
  const written = () =>
    store.writes.map(({ procedure }) => procedure).filter((one) => /\.(update|assign)/.test(one));
  const saveAsMatch = async () => {
    await user().click(screen.getByTestId("engine-exact_checks"));
    await pause();
    await user().click(screen.getByTestId("save-evaluation"));
    await user().click(await screen.findByTestId("save-version"));
    await pause();
  };

  /** @scenario "A check that cannot be saved leaves the daily cap as it was" */
  it("keeps the cap when the check is refused, and lifts it once it is written", async () => {
    store.refuses = ["evaluators.update"];
    await openCapped();
    await saveAsMatch();
    expect(wrote("monitors.update")).toMatchObject([{ dailyCapUsd: 5 }]);

    store.refuses = [];
    store.writes = [];
    await user().click(screen.getByTestId("save-version"));
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(2));
    expect(written()).toEqual(["monitors.update", "evaluators.update", "monitors.update"]);
    expect(wrote("monitors.update")).toMatchObject([{ dailyCapUsd: 5 }, { dailyCapUsd: null }]);
  });

  const openOnOutput = async () => {
    await openCapped({ query: "SELECT TraceId, CapturedOutput AS output FROM traces" });
    await user().click(screen.getByText("Query", { selector: "span" }));
    fireEvent.change(screen.getByTestId("query-statement"), { target: { value: BOTH_OUTPUTS } });
    await pause();
  };

  /** @scenario "A check is never live over a query that lacks what it reads" */
  it("saves the new query before the check, and no check when that fails", async () => {
    store.refuses = ["monitors.update"];
    await openOnOutput();
    await saveAsMatch();
    expect(written()).toEqual([]);

    store.refuses = [];
    await user().click(screen.getByTestId("save-version"));
    await waitFor(() => expect(written()).toHaveLength(3));
    expect(written()).toEqual(["monitors.update", "evaluators.update", "monitors.update"]);
    expect(wrote("monitors.update")[0]).toMatchObject({ query: BOTH_OUTPUTS });
  });

  /** @scenario "A check the server would refuse leaves the query as it was" */
  it("asks about the check before the query is saved", async () => {
    store.refuses = ["evaluators.checkUpdate"];
    await openOnOutput();
    await saveAsMatch();
    expect(written()).toEqual([]);

    store.refuses = [];
    await user().click(screen.getByTestId("save-version"));
    await waitFor(() => expect(wrote("evaluators.update")).toHaveLength(1));
    const config = { evaluatorType: "langevals/exact_match" };
    expect(wrote("evaluators.checkUpdate")).toMatchObject([{ id: "evaluator_saved", config }]);
  });

  /** @scenario "The daily cap is lifted once the label moves to the check" */
  it("lifts the cap after the label moved", async () => {
    onProduction();
    await openCapped({ evaluatorLabel: "production" }, new Set([...GRANTS, "evaluators:deploy"]));
    await saveAsMatch();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(2));
    expect(written()).toEqual([
      "evaluators.update",
      "monitors.update",
      "evaluators.assignLabel",
      "monitors.update",
    ]);
    expect(wrote("monitors.update")).toMatchObject([{ dailyCapUsd: 5 }, { dailyCapUsd: null }]);
  });

  /** @scenario "The daily cap stays while a label still runs the judge" */
  it("keeps the cap while its label stays on the judge", async () => {
    onProduction();
    await openCapped({ evaluatorLabel: "production" });
    await saveAsMatch();
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(1));
    expect(wrote("evaluators.update")).toHaveLength(1);
    expect(wrote("evaluators.assignLabel")).toEqual([]);
    expect(wrote("monitors.update")[0]).toMatchObject({ dailyCapUsd: 5 });
  });

  /** @scenario "The daily cap stays when the labels could not be read" */
  it("keeps the cap when nothing says which version the label runs", async () => {
    store.isVersionsReadFailed = true;
    await openCapped({ evaluatorLabel: "production" });
    await saveAsMatch();
    await waitFor(() => expect(wrote("evaluators.update")).toHaveLength(1));
    expect(wrote("monitors.update")).toMatchObject([{ dailyCapUsd: 5 }]);
  });

  /** @scenario "A daily cap that could not be lifted counts as unsaved" */
  it("still asks before leaving when lifting the cap failed", async () => {
    const holdWrites = () => {
      const release = store.releaseWrites;
      store.written = new Promise((resolve) => (store.releaseWrites = resolve));
      release();
    };
    holdWrites();
    await openCapped();
    await saveAsMatch();
    expect(wrote("evaluators.checkUpdate")).toHaveLength(1);
    holdWrites();
    await waitFor(() => expect(written()).toHaveLength(1));
    expect(written()).toEqual(["monitors.update"]);

    store.refuses = ["monitors.update"];
    store.releaseWrites();
    await waitFor(() => expect(wrote("evaluators.update")).toHaveLength(1));
    await pause();
    expect(wrote("monitors.update")).toMatchObject([{ dailyCapUsd: 5 }]);
    expect(page.hasUnsavedChanges()).toBe(true);

    store.refuses = [];
    await user().click(screen.getByTestId("save-version"));
    await waitFor(() => expect(wrote("monitors.update")).toHaveLength(3));
    expect(wrote("monitors.update")[2]).toMatchObject({ dailyCapUsd: null });
  });
});

describe("given an estimate of 100 calls a day", () => {
  /** @scenario "The cost strip shows no model calls for a check that calls no model" */
  it("shows the model calls of an LLM judge and none for a check or own code", async () => {
    store.estimate = {
      valid: true,
      window: { days: 7, start: "2026-12-01T00:00:00Z", end: "2026-12-08T00:00:00Z" },
      traces: { perDay: 100, isAtLeast: false },
      matched: { perDay: 100, isAtLeast: false },
      calls: { perDay: 100, isAtLeast: false },
      costPerCallUsd: 0,
      costPerDayUsd: 0,
      pricing: { basis: "model_rate", tokensPerCall: 0, sizedFrom: "sample" },
      countedAt: "2026-12-08T00:00:00Z",
      isCached: false,
    };
    const strip = () => screen.getByTestId("cost-strip");
    // The estimate is asked once the edits have paused.
    const shows = (text: string) =>
      waitFor(() => expect(strip()).toHaveTextContent(text), { timeout: 3000 });
    const showsNoCalls = async () => {
      await shows("Estimated cost$0.00 a day");
      expect(strip()).toHaveTextContent("Matched100 a day");
      expect(strip()).not.toHaveTextContent(/model/i);
    };
    await openNew({ statement: BOTH_OUTPUTS });
    await user().click(screen.getByTestId("engine-llm_judge"));
    await shows("Model calls100 a day");

    await user().click(screen.getByTestId("engine-exact_checks"));
    await showsNoCalls();
    await pickCheck("Text rules");
    await showsNoCalls();
    await pickCheck("Query result");
    await showsNoCalls();
    await pickCheck("Exact match");
    await changeCode();
    expect(screen.getByTestId("own-code")).toBeInTheDocument();
    await showsNoCalls();
  });
});

describe("given the code of an exact match", () => {
  /** @scenario "Show code opens the whole program" */
  it("shows the whole program, follows the switches and closes again", async () => {
    await openNew({ statement: BOTH_OUTPUTS });
    expect(screen.queryByTestId("judge-code")).toBeNull();
    await user().click(screen.getByTestId("show-code"));
    const { value } = await codeBox();
    for (const part of ["CASE_SENSITIVE = False", "def json_equal(", "class Code:"]) {
      expect(value).toContain(part);
    }
    await user().click(choice("Ignore upper and lower case"));
    expect((await codeBox()).value).toContain("CASE_SENSITIVE = True");
    await user().click(screen.getByRole("button", { name: "Hide code" }));
    expect(screen.queryByTestId("judge-code")).toBeNull();
    expect(screen.getByTestId("show-code")).toBeInTheDocument();
  });

  /** @scenario "Changing the code makes it the member's own" */
  it("turns the same evaluator into code once it is changed", async () => {
    await openSavedMatch();
    expect(choice("Ignore upper and lower case")).not.toBeChecked();
    await changeCode();
    expect(screen.getByTestId("engine-code")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("own-code")).toHaveTextContent("This is now your own code.");
    await user().click(screen.getByTestId("save-evaluation"));
    await user().click(await screen.findByTestId("save-version"));
    await waitFor(() => expect(wrote("evaluators.update")).toHaveLength(1));
    expect(wrote("evaluators.update")[0]).toMatchObject({
      id: "evaluator_saved",
      type: "code",
      config: { code: expect.stringContaining("CASE_SENSITIVE = True") },
    });
    expect(wrote("evaluators.create")).toEqual([]);
  });

  /** @scenario "Going back to the check drops the changes" */
  it("asks before it drops the changes, then shows the check as it was", async () => {
    await openSavedMatch();
    await changeCode();
    await user().click(screen.getByRole("button", { name: "Back to Exact match" }));
    expect(await screen.findByText("Your changes to the code are dropped.")).toBeInTheDocument();
    expect(screen.getByTestId("own-code")).toBeInTheDocument();
    await user().click(screen.getByRole("button", { name: "Drop my changes" }));
    expect(screen.queryByTestId("own-code")).toBeNull();
    expect(picker().getByRole("radio", { name: "Exact match" })).toBeChecked();
    expect(choice("Ignore upper and lower case")).not.toBeChecked();
    expect(screen.queryByTestId("judge-code")).toBeNull();
  });
});
