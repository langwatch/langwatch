/**
 * @vitest-environment jsdom
 *
 * Langy in the panel filling in the open editor, through the actions the page registers.
 * @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature
 */
import {
  type MonitorEditorState,
  monitorEditorStateSchema,
  type MonitorTestQuote,
  type MonitorUpdateResult,
} from "@langwatch/monitor-contract/draft";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import EditOnlineEvaluationScreen from "../edit-online-evaluation.screen.tsx";
import NewOnlineEvaluationScreen from "../new-online-evaluation.screen.tsx";
import { resetStore, store, wrote } from "./online-evaluation-editor-api.fixture.ts";
import { JUDGE, saved } from "./online-evaluation-editor-moved.fixture.ts";

type Handler = Readonly<{
  payloadSchema: Readonly<{ parse: (payload: unknown) => unknown }>;
  run: (payload: unknown, call?: Readonly<{ arrivedAt: number }>) => unknown;
}>;

const page = vi.hoisted(() => ({ handlers: {} as Record<string, unknown> }));

vi.mock("@langwatch/langy-client", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useRegisterLangyActions: (handlers: Record<string, unknown>) => {
    page.handlers = handlers;
  },
}));

vi.mock("@langwatch/gateway-client", () => ({
  gatewayClient: { gatewayGuardrails: { list: { useQuery: () => ({ data: [] }) } } },
}));
vi.mock("../../../behavior/monitor-api.ts", async () =>
  (await import("./online-evaluation-editor-api.fixture.ts")).monitorApiModule(),
);

const GRANTS = new Set(["evaluations:view", "evaluations:manage", "analytics:view", "cost:view"]);
const QUERY =
  "SELECT TraceId, CapturedInput AS input, CapturedOutput AS output FROM traces WHERE Name = 'chat'";
const OTHER_QUERY =
  "SELECT TraceId, CapturedInput AS input, CapturedOutput AS output FROM traces WHERE Name = 'bot'";
const judged = (prompt: string) => ({
  config: {
    evaluatorType: "langevals/llm_boolean",
    settings: { model: "openai/gpt-5", prompt },
  },
});
const PROMPT = "Did {{output}} apologise for {{input}}?";
const DAILY = { perDay: 40, isAtLeast: false };
const ESTIMATE = {
  valid: true,
  window: { days: 7, start: "2026-12-11T00:00:00Z", end: "2026-12-18T00:00:00Z" },
  traces: DAILY,
  matched: DAILY,
  matchedUnit: "trace",
  calls: DAILY,
  costPerCallUsd: 0.02,
  costPerDayUsd: 0.8,
  pricing: { basis: "typical", tokensPerCall: 900, sizedFrom: null },
  countedAt: "2026-12-18T00:00:00Z",
  isCached: false,
};

const user = () => userEvent.setup({ pointerEventsCheck: 0 });

async function pause(ms = 1000) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function open() {
  const view = renderWithMonitorHost(
    <NewOnlineEvaluationScreen />,
    new FakeMonitorHost({ grants: GRANTS, editorEnabled: true }),
  );
  await pause();
  return view;
}

/** A saved evaluation with an LLM judge, opened to edit. */
async function openSaved() {
  store.saved = saved({ ...JUDGE, mappings: null }, { query: QUERY });
  const params = { monitorId: "monitor_1" };
  renderWithMonitorHost(
    <EditOnlineEvaluationScreen />,
    new FakeMonitorHost({ params, grants: GRANTS, editorEnabled: true }),
  );
  await pause();
}

/** The answer of an action, which waits for renders: `waitFor` lets them happen meanwhile. */
async function answerOf(running: unknown): Promise<unknown> {
  const answers: unknown[] = [];
  void Promise.resolve(running).then((answer) => answers.push(answer));
  await waitFor(() => expect(answers).toHaveLength(1), { timeout: 12_000 });
  return answers[0];
}

/** One action as the page runs it for Langy: the payload read by its schema, then the answer. */
async function call<Answer>(kind: string, payload: Record<string, unknown> = {}): Promise<Answer> {
  const { payloadSchema, run } = page.handlers[kind] as Handler;
  return (await answerOf(run(payloadSchema.parse(payload)))) as Answer;
}

const read = () => call<MonitorEditorState>("monitor.getState");

async function update(fields: Record<string, unknown>): Promise<MonitorUpdateResult> {
  const { revision } = await read();
  return call<MonitorUpdateResult>("monitor.update", { revision, ...fields });
}

/** The Query tab's text, opened if it is not. */
async function queryText(): Promise<HTMLElement> {
  await user().click(screen.getByText("Query", { selector: "span" }));
  return screen.getByTestId("query-statement");
}

beforeEach(() => {
  resetStore();
  store.estimate = ESTIMATE;
});

describe("given a new online evaluation is open", () => {
  /** @scenario "Langy reads the open draft under the API's field names" */
  it("answers the draft, its revision and what still stops a save", async () => {
    await open();
    fireEvent.change(screen.getByTestId("evaluation-name"), { target: { value: "Apologies" } });
    await pause();

    const state = await read();
    expect(monitorEditorStateSchema.parse(state)).toEqual(state);
    expect(state).toMatchObject({
      monitorId: null,
      draft: { name: "Apologies", level: "trace", judge: null },
      variables: ["input", "output"],
      query: "accepted",
      matchedPerDay: { count: 40, isAtLeast: false },
      langyWrote: [],
      test: { status: "not_run", rows: [] },
    });
    expect(state.draft.query).toContain("FROM traces");
    expect(state.issues.map(({ field }) => field)).toEqual(["judge"]);
    expect(state.revision).not.toBe("");
  });

  /** @scenario "Langy never saves" */
  it("fills in the whole form and saves nothing", async () => {
    await open();
    const answer = await update({
      name: "Apologies",
      query: QUERY,
      judge: judged(PROMPT),
      sample: 0.5,
      dailyCapUsd: 3,
    });

    expect(answer).toMatchObject({
      status: "written",
      state: {
        draft: { name: "Apologies", query: QUERY, sample: 0.5, dailyCapUsd: 3 },
        query: "accepted",
        issues: [],
      },
    });
    const written = ["name", "query", "judge", "sample", "dailyCapUsd"];
    expect(new Set(answer.state.langyWrote)).toEqual(new Set(written));
    expect(answer.state.draft.judge?.config).toMatchObject({ settings: { prompt: PROMPT } });
    expect(screen.getByTestId("sample-percent")).toHaveValue("50");
    expect(screen.getByTestId("daily-cap")).toHaveValue("3");
    expect(wrote("evaluators.create")).toEqual([]);
    expect(wrote("monitors.create")).toEqual([]);
  });

  /** @scenario "A query the server refuses is not written" */
  it("leaves the form as it is and says why", async () => {
    store.refusals = { Nope: "There is no column Nope." };
    await open();
    const answer = await update({
      name: "Apologies",
      query: "SELECT TraceId, Nope AS input FROM traces",
    });

    expect(answer).toMatchObject({
      status: "refused",
      issues: [{ field: "query", message: "There is no column Nope." }],
      state: { draft: { name: "" }, langyWrote: [] },
    });
    expect(await queryText()).not.toHaveValue(expect.stringContaining("Nope"));
  });

  /** @scenario "Typing while the server checks Langy's query is kept" */
  it("keeps the query the member typed while Langy's was being checked", async () => {
    await open();
    const box = await queryText();
    const { revision } = await read();
    let release = () => {};
    store.queryRead = new Promise((resolve) => {
      release = resolve;
    });
    const { payloadSchema, run } = page.handlers["monitor.update"] as Handler;
    const answer = run(payloadSchema.parse({ revision, name: "Apologies", query: QUERY }));
    fireEvent.change(box, { target: { value: OTHER_QUERY } });
    release();

    expect(await answerOf(answer)).toMatchObject({
      status: "draft_changed",
      changed: ["query"],
      state: { draft: { name: "", query: OTHER_QUERY } },
    });
    expect(box).toHaveValue(OTHER_QUERY);
  });

  it("writes no end rule read with a query the member replaced meanwhile", async () => {
    await open();
    const box = await queryText();
    await update({ level: "conversation" });
    const { revision } = await read();
    let release = () => {};
    store.queryRead = new Promise((resolve) => {
      release = resolve;
    });
    const { payloadSchema, run } = page.handlers["monitor.update"] as Handler;
    const endRule = { onEndedAttribute: true, alsoEndsWhen: null, quietMinutes: 10 };
    const answer = run(payloadSchema.parse({ revision, endRule }));
    fireEvent.change(box, { target: { value: OTHER_QUERY } });
    release();

    expect(await answerOf(answer)).toMatchObject({
      status: "draft_changed",
      changed: ["query"],
      state: { draft: { query: OTHER_QUERY } },
    });
  });

  it("writes nothing once the check took longer than Langy waits", async () => {
    await open();
    const { revision } = await read();
    let release = () => {};
    store.queryRead = new Promise((resolve) => {
      release = resolve;
    });
    const { payloadSchema, run } = page.handlers["monitor.update"] as Handler;
    const answer = run(payloadSchema.parse({ revision, name: "Apologies", query: QUERY }));
    const later = Date.now() + 12_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(later);
    release();
    await pause(100);
    clock.mockRestore();

    expect(await answerOf(answer)).toMatchObject({ status: "refused", state: { langyWrote: [] } });
  });
});

describe("given the page was opened again after Langy read it", () => {
  /** @scenario "What Langy read before the page was opened again counts for nothing" */
  it("writes nothing from what it read before", async () => {
    const { unmount } = await open();
    fireEvent.change(screen.getByTestId("evaluation-name"), { target: { value: "Mine" } });
    const { revision } = await read();
    unmount();
    await open();
    const name = (await read()).draft.name;

    expect(await call("monitor.update", { revision, name: "Apologies" })).toMatchObject({
      status: "draft_changed",
      changed: ["name"],
      state: { draft: { name }, langyWrote: [] },
    });
  });
});

describe("given the member pressed Save", () => {
  /** @scenario "Langy writes nothing behind a save" */
  it("refuses an update until the price dialog is closed", async () => {
    await open();
    const pii = { config: { evaluatorType: "presidio/pii_detection", settings: {} } };
    await update({ name: "Personal data", query: QUERY, judge: pii });
    await pause();
    await user().click(screen.getByTestId("save-evaluation"));
    await screen.findByRole("dialog");

    expect(await update({ name: "Later" })).toMatchObject({
      status: "refused",
      issues: [{ field: "save" }],
      state: { draft: { name: "Personal data" } },
    });
    await user().keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await update({ name: "Later" })).toMatchObject({ status: "written" });
    expect(wrote("monitors.create")).toEqual([]);
  });

  /** @scenario "Langy writes nothing behind a save" */
  it("refuses an update until the dialog for the new version is closed", async () => {
    await openSaved();
    const { judge } = (await read()).draft;
    const settings = { ...(judge?.config.settings as object), prompt: PROMPT };
    const sent = { ...judge, config: { ...judge?.config, settings } };
    expect(await update({ judge: sent })).toMatchObject({ status: "written" });
    await pause();
    await user().click(screen.getByTestId("save-evaluation"));
    await screen.findByTestId("save-version-dialog");

    expect(await update({ name: "Later" })).toMatchObject({
      status: "refused",
      issues: [{ field: "save" }],
      state: { draft: { name: "Price told" } },
    });
    await user().keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("save-version-dialog")).toBeNull());
    expect(await update({ name: "Later" })).toMatchObject({ status: "written" });
    expect(wrote("monitors.update")).toEqual([]);
  });

  /** @scenario "Langy writes nothing behind a save" */
  it("refuses an update whose query was still being checked when Save was pressed", async () => {
    await open();
    await update({ name: "Apologies", query: QUERY, judge: judged(PROMPT) });
    await pause();
    const { revision } = await read();
    let release = () => {};
    store.queryRead = new Promise((resolve) => {
      release = resolve;
    });
    let saveEnds = () => {};
    store.written = new Promise((resolve) => {
      saveEnds = resolve;
    });
    const { payloadSchema, run } = page.handlers["monitor.update"] as Handler;
    const answer = run(payloadSchema.parse({ revision, name: "Later", query: OTHER_QUERY }));
    await user().click(screen.getByTestId("save-evaluation"));
    release();

    expect(await answerOf(answer)).toMatchObject({
      status: "refused",
      issues: [{ field: "save" }],
      state: { draft: { name: "Apologies", query: QUERY } },
    });
    await act(async () => saveEnds());
    await waitFor(() => expect(wrote("monitors.create")).toHaveLength(1));
    expect(wrote("monitors.create")[0]).toMatchObject({ name: "Apologies", query: QUERY });
  });
});

describe("given an update that waited for the panel", () => {
  it("writes nothing once Langy was told it failed", async () => {
    await open();
    const { revision } = await read();
    const { payloadSchema, run } = page.handlers["monitor.update"] as Handler;
    const answer = run(payloadSchema.parse({ revision, name: "Apologies" }), {
      arrivedAt: Date.now() - 12_000,
    });

    expect(await answerOf(answer)).toMatchObject({ status: "refused", state: { langyWrote: [] } });
    expect((await read()).draft.name).toBe("");
  });
});

describe("given Langy wrote into the form", () => {
  const scored = (min: number, max: number) => ({
    config: {
      evaluatorType: "langevals/llm_score",
      settings: { model: "openai/gpt-5", prompt: PROMPT, min, max },
    },
  });
  const confident = (min_threshold: number) => ({
    config: { evaluatorType: "presidio/pii_detection", settings: { min_threshold } },
  });

  /** @scenario "Every box shows what Langy wrote, and after Undo what was there before" */
  it.each([
    ["a score's range", scored(1, 5), scored(0, 10), { "Lowest score": 0, "Highest score": 10 }],
    ["a confidence", confident(0.5), confident(0.8), { "Minimum confidence": 0.8 }],
  ])("shows %s as Langy wrote it", async (_, before, after, shown) => {
    await open();
    await update({ query: QUERY, judge: before });
    const boxes = Object.entries(shown).map(([name, value]) => {
      const box = screen.getByRole<HTMLInputElement>("spinbutton", { name });
      return { box, value, was: box.valueAsNumber };
    });
    await user().click(screen.getByRole("button", { name: "Keep how to judge" }));

    await update({ judge: after });
    for (const { box, value } of boxes) expect(box).toHaveValue(value);

    await user().click(screen.getByRole("button", { name: "Undo how to judge" }));
    for (const { box, was } of boxes) expect(box).toHaveValue(was);
  });

  it("leaves the tab the member picked when it then writes only the timing", async () => {
    await open();
    await update({ level: "conversation" });
    const { draft } = await read();
    await update({ query: `${draft.query}\n  AND length(UserId) > 3` });
    await waitFor(() => expect(screen.getByTestId("query-statement")).toBeVisible());
    await user().click(screen.getByText("Simple", { selector: "span" }));

    const endRule = { onEndedAttribute: true, alsoEndsWhen: null, quietMinutes: 10 };
    expect(await update({ endRule })).toMatchObject({ status: "written" });
    await pause();
    expect(screen.queryByTestId("query-statement")).toBeNull();
  });

  /** @scenario "What Langy wrote is lit with Keep and Undo" */
  it("lights each part until the member keeps it, undoes it or types over it", async () => {
    await open();
    await update({ name: "Apologies", query: QUERY, judge: judged(PROMPT), sample: 0.5 });

    const name = screen.getByTestId("langy-name");
    const judge = screen.getByTestId("langy-judge");
    const sample = screen.getByTestId("langy-sample");
    for (const part of [name, judge, sample]) expect(part).toHaveAttribute("data-lit");
    expect(screen.getByTestId("langy-changed")).toBeInTheDocument();
    expect(screen.getByTestId("langy-daily-cap")).not.toHaveAttribute("data-lit");

    await user().click(within(name).getByRole("button", { name: "Edit name" }));
    fireEvent.change(screen.getByTestId("evaluation-name"), { target: { value: "Sorry" } });
    expect(name).not.toHaveAttribute("data-lit");
    expect(within(name).queryByRole("button", { name: "Undo name" })).toBeNull();
    expect(screen.getByTestId("evaluation-name")).toHaveFocus();

    await user().click(within(sample).getByRole("button", { name: "Undo sample" }));
    expect(sample).not.toHaveAttribute("data-lit");
    expect(screen.queryByTestId("sample-percent")).toBeNull();

    await user().click(within(judge).getByRole("button", { name: "Keep how to judge" }));
    expect(judge).not.toHaveAttribute("data-lit");
    expect(judge).toHaveFocus();
    const { draft, langyWrote } = await read();
    expect(draft).toMatchObject({ name: "Sorry", sample: 1 });
    expect(draft.judge?.config).toMatchObject({ settings: { prompt: PROMPT } });
    expect(langyWrote).toEqual(["query"]);
  });

  /** @scenario "The examples follow the version Langy picks" */
  it("lists the examples of the label it picks, and of the version before after Undo", async () => {
    const row = { config: JUDGE.evaluator.config, type: "evaluator", author: null, labels: [] };
    const bare = { kind: "llm_judge", resultType: "boolean" };
    const example = {
      annotationId: "annotation_1",
      variables: { output: "Sure, whatever." },
      expected: { passed: false },
      note: "",
    };
    const createdAt = new Date("2026-12-12T10:00:00Z");
    store.versions.evaluator_saved = {
      versions: [
        { ...row, createdAt, id: "v2", version: 2, engine: bare },
        { ...row, createdAt, id: "v1", version: 1, engine: { ...bare, examples: [example] } },
      ],
      labels: [{ label: "production", version: 1 }],
      availableLabels: ["production"],
    };
    await openSaved();
    expect(screen.queryByTestId("review-example")).toBeNull();

    expect(await update({ evaluatorLabel: "production" })).toMatchObject({
      status: "written",
      state: { draft: { evaluatorLabel: "production" } },
    });
    expect(await screen.findByTestId("review-example")).toHaveTextContent("Sure, whatever.");

    await user().click(screen.getByRole("button", { name: "Undo how to judge" }));
    await waitFor(() => expect(screen.queryByTestId("review-example")).toBeNull());
    expect((await read()).draft.evaluatorLabel).toBeNull();
  });

  /** @scenario "A query the words cannot say opens the Query tab, and Undo goes back to Simple" */
  it("opens Query for a condition without words, and Undo brings back Simple", async () => {
    await open();
    const before = (await read()).draft.query;
    await update({ query: `${before}\n  AND length(CapturedInput) > 100` });
    await waitFor(() => expect(screen.getByTestId("query-statement")).toBeVisible());
    const lit = document.querySelectorAll('[data-code-line][data-tone="purple"]');
    expect([...lit].map((line) => line.textContent)).toEqual(["  AND length(CapturedInput) > 100"]);

    await user().click(screen.getByText("Simple", { selector: "span" }));
    expect(await screen.findByTestId("plain-words-sentence")).toBeInTheDocument();
    await user().click(screen.getByTestId("langy-undo"));

    expect((await read()).draft.query).toBe(before);
    expect(screen.getByTestId("plain-words-sentence")).toBeInTheDocument();
  });

  /** @scenario "Edit with Langy and Langy in the panel share one Undo" */
  it("brings back the query from before both", async () => {
    store.answer = { outcome: "rewritten", query: OTHER_QUERY };
    await open();
    const before = (await read()).draft.query;
    await queryText();
    await user().click(screen.getByTestId("edit-with-langy"));
    await user().type(screen.getByTestId("langy-request"), "only the bot");
    await user().click(screen.getByTestId("langy-ask"));
    await pause();
    expect((await read()).draft.query).toBe(OTHER_QUERY);

    expect(await update({ query: QUERY })).toMatchObject({
      status: "written",
      state: { draft: { query: QUERY } },
    });
    await user().click(screen.getByTestId("langy-undo"));

    expect((await read()).draft.query).toBe(before);
    expect(screen.queryByTestId("langy-changed")).toBeNull();
  });
});

describe("given a judge that can be tested", () => {
  const openJudged = async () => {
    await open();
    await update({ query: QUERY, judge: judged(PROMPT) });
    await pause();
  };

  /** @scenario "Langy reads the traces that match" */
  it("lists the traces under Test it with what the judge would read", async () => {
    await openJudged();
    expect(await call("monitor.preview")).toMatchObject({
      status: "listed",
      hasMore: false,
      traces: [{ variables: { input: "How much is the stay?" } }],
    });
    expect(wrote("test")).toEqual([]);
  });

  /** @scenario "A yes to an earlier draft does not run a later one" */
  it("starts nothing once the draft changed since the quote", async () => {
    await openJudged();
    const quote = await call<MonitorTestQuote>("monitor.quoteTest");
    expect(quote).toMatchObject({
      status: "ready",
      name: "New online evaluation",
      cost: "It runs on 1 trace and costs about $0.02.",
    });
    const quoteKey = quote.status === "ready" ? quote.key : "";
    await update({ judge: judged("Was {{output}} polite?") });

    expect(await call("monitor.startTest", { quoteKey })).toMatchObject({
      status: "draft_changed",
    });
    expect(wrote("test")).toEqual([]);
  });

  it("starts nothing once Langy was told it did not start", async () => {
    await openJudged();
    const quote = await call<MonitorTestQuote>("monitor.quoteTest");
    const { payloadSchema, run } = page.handlers["monitor.startTest"] as Handler;
    const payload = payloadSchema.parse({ quoteKey: quote.status === "ready" ? quote.key : "" });

    expect(await answerOf(run(payload, { arrivedAt: Date.now() - 7_000 }))).toMatchObject({
      status: "refused",
      issues: [{ field: "test" }],
    });
    expect(wrote("test")).toEqual([]);
  });

  /** @scenario "Langy reads the verdicts" */
  it("starts the test that was quoted and reads each verdict", async () => {
    await openJudged();
    const quote = await call<MonitorTestQuote>("monitor.quoteTest");
    const quoteKey = quote.status === "ready" ? quote.key : "";
    expect(await call("monitor.startTest", { quoteKey })).toEqual({ status: "started", traces: 1 });

    expect(await read()).toMatchObject({
      test: { status: "done", rows: [{ status: "processed", passed: true, score: null }] },
    });
    expect(wrote("test")).toHaveLength(1);
  });

  /** @scenario "Langy reads the test it just started" */
  it("reads the test in the same moment it is told it started", async () => {
    await openJudged();
    const quote = await call<MonitorTestQuote>("monitor.quoteTest");
    const quoteKey = quote.status === "ready" ? quote.key : "";
    const start = page.handlers["monitor.startTest"] as Handler;
    const getState = page.handlers["monitor.getState"] as Handler;

    const started = Promise.resolve(start.run(start.payloadSchema.parse({ quoteKey })));
    const state = started.then(() => getState.run(getState.payloadSchema.parse({})));

    expect(await answerOf(state)).toMatchObject({ test: { status: "done" } });
  });

  it("reads no verdict of a trace that is listed no more", async () => {
    await openJudged();
    const quote = await call<MonitorTestQuote>("monitor.quoteTest");
    await call("monitor.startTest", { quoteKey: quote.status === "ready" ? quote.key : "" });
    expect((await read()).test.rows).toHaveLength(1);

    store.listed = [{ traceId: "trace_later", variables: { input: "Is breakfast in?" } }];
    await update({ name: "Later" });
    expect((await read()).test.rows).toEqual([]);
  });
});
