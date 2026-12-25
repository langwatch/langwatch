// @vitest-environment jsdom
/**
 * The bridge's session with one frame: the init handshake, the messages it forwards,
 * the query lifecycle, disposal and the heartbeat watchdog.
 * @see modules/analytics/specs/dashboard-widget-frame-states.feature
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createWidgetQueryLane,
  type WidgetQueryLane,
} from "../../features/dashboard-widget/behavior/widget-query-lane.ts";
import {
  type ChartFrameAnswerEarly,
  type ChartFrameExecuteQuery,
  FrameBridgeSession,
} from "../frame-bridge.ts";

const CONTEXT = {
  timeWindow: { start: 0, end: 1 },
  granularitySeconds: 60,
  theme: "light" as const,
};
const DARK_CONTEXT = { ...CONTEXT, theme: "dark" as const, colors: { "bg.card": "#18181b" } };
const RESULT = {
  columns: [],
  rows: [],
  statistics: {},
  diagnostics: [],
  followsTimeWindow: true,
  followsGranularity: false,
};
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

function attach(
  executeQuery: ChartFrameExecuteQuery = () => new Promise(() => undefined),
  queryLane: WidgetQueryLane = createWidgetQueryLane({ limit: 8 }),
  readDashboardContext: () => typeof CONTEXT | typeof DARK_CONTEXT = () => CONTEXT,
  readStacked?: () => boolean,
  answerEarly?: ChartFrameAnswerEarly,
) {
  const iframe = document.createElement("iframe");
  document.body.appendChild(iframe);
  const inits: unknown[] = [];
  const events: unknown[] = [];
  let framePort: MessagePort | undefined;
  const fromParent: unknown[] = [];
  const bridge = FrameBridgeSession.create({
    iframe,
    source: "export default () => null;",
    executeQuery,
    queryLane,
    readDashboardContext,
    readStacked,
    answerEarly,
    onLog: (entry) => events.push({ log: entry }),
    onHeightChange: (px) => events.push({ height: px }),
    onNavigate: (args) => events.push({ navigate: args }),
    onAskLangy: (subject) => events.push({ askLangy: subject }),
    onSignal: (signal) => events.push({ signal }),
    onTeardown: () => events.push("teardown"),
    onIdleChange: (idle) => events.push({ idle }),
  });
  const frameWindow = iframe.contentWindow!;
  frameWindow.postMessage = (message: unknown, target: unknown, transfer?: Transferable[]) => {
    inits.push({ message, target });
    const port = transfer?.[0];
    if (port instanceof MessagePort) {
      framePort = port;
      framePort.onmessage = (event) => fromParent.push(event.data);
    }
  };
  const load = () => iframe.dispatchEvent(new Event("load"));
  const send = async (message: unknown) => {
    framePort!.postMessage(message);
    await flush();
    await flush();
  };
  return { iframe, bridge, inits, events, fromParent, load, send };
}

describe("the frame bridge session", () => {
  it("posts lw:init once, on the first load, with the port transferred", () => {
    const { inits, load } = attach();
    load();
    load();
    expect(inits).toEqual([
      {
        message: {
          type: "lw:init",
          dashboardContext: CONTEXT,
          params: {},
          source: "export default () => null;",
          stacked: false,
        },
        target: "*",
      },
    ]);
  });

  /** @scenario "AC260b Langy widgets: switching the theme repaints a widget in the new colours" */
  it("sends the context as it reads when the frame loads, not when the bridge began", () => {
    let context: typeof CONTEXT | typeof DARK_CONTEXT = CONTEXT;
    const { inits, load } = attach(undefined, undefined, () => context);
    context = DARK_CONTEXT;
    load();
    expect(inits).toMatchObject([{ message: { type: "lw:init", dashboardContext: DARK_CONTEXT } }]);
  });

  it("forwards height, navigation, logs and errors from the frame", async () => {
    const { events, load, send, bridge } = attach();
    load();
    await send({ type: "lw:set-height", px: 240 });
    await send({ type: "lw:navigate", target: "traces" });
    await send({ type: "lw:log", level: "warn", source: "console", parts: ["a", "b"] });
    await send({ type: "lw:error", source: "render", message: "boom" });
    await send({ type: "lw:unknown" });
    expect(events).toEqual([
      { height: 240 },
      { navigate: { target: "traces", params: {} } },
      { log: { level: "warn", source: "console", text: "a b" } },
      { log: { level: "error", source: "render", text: "boom" } },
    ]);
    bridge.dispose();
  });

  /**
   * @scenario "AC124 Chart asks: clicking a bar or a point drafts Langy about that category and the period"
   * @scenario "AC245 Chart asks: a click says what kind of value was clicked, its raw value and the bucket it starts"
   */
  it("forwards a clicked mark's kind, label, value, bucket and series, cut to length", async () => {
    const { events, load, send, bridge } = attach();
    load();
    const at = "2026-11-03T00:00:00.000Z";
    await send({
      type: "lw:ask-langy",
      subject: { kind: "day", label: " Nov 3 ", at, series: "Errors", extra: "dropped" },
    });
    await send({
      type: "lw:ask-langy",
      subject: { kind: "model", label: "gpt-5", value: "openai/gpt-5" },
    });
    await send({ type: "lw:ask-langy", subject: { label: "x".repeat(300), at: "Nov 3" } });
    expect(events).toEqual([
      { askLangy: { kind: "day", label: "Nov 3", at, series: "Errors" } },
      { askLangy: { kind: "model", label: "gpt-5", value: "openai/gpt-5" } },
      { askLangy: { label: "x".repeat(200) } },
    ]);
    bridge.dispose();
  });

  /** @scenario "AC244 Widget actions: Investigate and Propose a fix show only while the widget reports its problem" */
  it("forwards a widget's problem signal and drops one of any other shape", async () => {
    const { events, load, send, bridge } = attach();
    load();
    await send({ type: "lw:signal", signal: { problem: true } });
    await send({ type: "lw:signal", signal: { problem: "yes" } });
    await send({ type: "lw:signal" });
    await send({ type: "lw:signal", signal: { problem: false } });
    expect(events).toEqual([{ signal: { problem: true } }, { signal: { problem: false } }]);
    bridge.dispose();
  });

  /** @scenario "AC124c Chart asks: a chart with nothing to investigate offers no click" */
  it("drops an ask that names no label", async () => {
    const { events, load, send, bridge } = attach();
    load();
    await send({ type: "lw:ask-langy", subject: { label: "  " } });
    await send({ type: "lw:ask-langy", subject: "gpt-5" });
    await send({ type: "lw:ask-langy" });
    expect(events).toEqual([]);
    bridge.dispose();
  });

  it("answers queries with results, shaped errors and a generic error", async () => {
    const answers = [
      () => Promise.resolve(RESULT),
      () => Promise.reject({ code: "bad_param", title: "Bad", message: "No" }),
      () => Promise.reject(new Error("internal")),
    ];
    const asked: string[] = [];
    const { fromParent, load, send } = attach(({ queryName }) => {
      asked.push(queryName);
      return answers.shift()!();
    });
    load();
    await send({ type: "lw:query", requestId: 1, queryName: "q1", params: { a: 1 } });
    await send({ type: "lw:query", requestId: 2, queryName: "q2" });
    await send({ type: "lw:query", requestId: 3, queryName: "q3" });
    expect(asked).toEqual(["q1", "q2", "q3"]);
    expect(fromParent).toEqual([
      { type: "lw:query-result", requestId: 1, result: RESULT },
      {
        type: "lw:query-error",
        requestId: 2,
        error: { code: "bad_param", title: "Bad", message: "No" },
      },
      {
        type: "lw:query-error",
        requestId: 3,
        error: {
          code: "unknown",
          title: "Something went wrong",
          message: "The query could not be run. Check the page's log panel.",
        },
      },
    ]);
  });

  /** @scenario "The frame is told when a failed query is worth retrying" */
  it("marks a retryable error for the frame, and leaves any other unmarked", async () => {
    const answers = [
      () => Promise.reject({ code: "lwql_busy", title: "Busy", message: "Wait", retryable: true }),
      () => Promise.reject({ code: "bad_param", title: "Bad", message: "No", retryable: "yes" }),
    ];
    const { fromParent, load, send } = attach(() => answers.shift()!());
    load();
    await send({ type: "lw:query", requestId: 1, queryName: "q1" });
    await send({ type: "lw:query", requestId: 2, queryName: "q2" });
    expect(fromParent).toEqual([
      {
        type: "lw:query-error",
        requestId: 1,
        error: { code: "lwql_busy", title: "Busy", message: "Wait", retryable: true },
      },
      {
        type: "lw:query-error",
        requestId: 2,
        error: { code: "bad_param", title: "Bad", message: "No" },
      },
    ]);
  });

  /** @scenario "A dashboard does not send every widget query at once" */
  it("starts a query only when the page's lane gives it a slot", async () => {
    const lane = createWidgetQueryLane({ limit: 1 });
    const release: (() => void)[] = [];
    const asked: string[] = [];
    const executeQuery: ChartFrameExecuteQuery = ({ queryName }) =>
      new Promise((resolve) => {
        asked.push(queryName);
        release.push(() => resolve(RESULT));
      });
    const first = attach(executeQuery, lane);
    const second = attach(executeQuery, lane);
    first.load();
    second.load();

    await first.send({ type: "lw:query", requestId: 1, queryName: "from-first" });
    await second.send({ type: "lw:query", requestId: 1, queryName: "from-second" });
    expect(asked).toEqual(["from-first"]);

    release[0]!();
    await flush();
    await flush();
    expect(asked).toEqual(["from-first", "from-second"]);
  });

  /** @scenario "An earlier answer reaches the frame before the query waits its turn" */
  it("sends an earlier answer at once, and the new one when the lane gives the query a slot", async () => {
    const lane = createWidgetQueryLane({ limit: 1 });
    let freeTheSlot: () => void = () => undefined;
    void lane.run({
      task: () =>
        new Promise<void>((resolve) => {
          freeTheSlot = resolve;
        }),
      signal: new AbortController().signal,
    });
    const EARLIER = { ...RESULT, rows: [{ n: 1 }] };
    const sentEarly = { type: "lw:query-earlier-result", requestId: 1, result: EARLIER };
    const answerEarly = vi.fn<ChartFrameAnswerEarly>(({ acceptsEarlier }) =>
      acceptsEarlier ? EARLIER : undefined,
    );
    const { fromParent, load, send } = attach(
      () => Promise.resolve(RESULT),
      lane,
      undefined,
      undefined,
      answerEarly,
    );
    load();
    await flush();

    await send({ type: "lw:query", requestId: 1, queryName: "q1", acceptsEarlier: true });
    await send({ type: "lw:query", requestId: 2, queryName: "q2" });
    expect(fromParent).toEqual([sentEarly]);
    expect(answerEarly).toHaveBeenLastCalledWith({
      queryName: "q2",
      params: {},
      acceptsEarlier: false,
    });

    freeTheSlot();
    await vi.waitFor(() =>
      expect(fromParent.slice(1)).toEqual([
        { type: "lw:query-result", requestId: 1, result: RESULT },
        { type: "lw:query-result", requestId: 2, result: RESULT },
      ]),
    );
  });

  it("refuses a query past eight in flight, and aborts the in-flight ones on dispose", async () => {
    const signals: AbortSignal[] = [];
    const { fromParent, load, send, bridge } = attach(({ signal }) => {
      signals.push(signal);
      return new Promise(() => undefined);
    });
    load();
    for (let requestId = 1; requestId <= 9; requestId++) {
      await send({ type: "lw:query", requestId, queryName: "q" });
    }
    expect(signals).toHaveLength(8);
    expect(fromParent).toEqual([
      expect.objectContaining({
        type: "lw:query-error",
        requestId: 9,
        error: expect.objectContaining({ code: "dashboard_widget_query_overloaded" }),
      }),
    ]);
    bridge.dispose();
    bridge.dispose();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });

  it("pushes dashboard context changes until disposed", async () => {
    const { fromParent, load, bridge } = attach();
    bridge.postDashboardContextChange(CONTEXT);
    load();
    bridge.postDashboardContextChange({ ...CONTEXT, theme: "dark" });
    await flush();
    bridge.dispose();
    bridge.postDashboardContextChange(CONTEXT);
    await flush();
    expect(fromParent).toEqual([
      { type: "lw:dashboard-context-change", dashboardContext: { ...CONTEXT, theme: "dark" } },
    ]);
  });

  /** @scenario "Stacking a card re-runs none of its queries" */
  it("tells the frame its stacking on init, as read when it loads, then on its own message until disposed", async () => {
    let stacked = false;
    const { inits, fromParent, load, bridge } = attach(
      undefined,
      undefined,
      undefined,
      () => stacked,
    );
    stacked = true;
    bridge.postStackedChange(true);
    load();
    expect(inits).toMatchObject([{ message: { type: "lw:init", stacked: true } }]);

    bridge.postStackedChange(false);
    await flush();
    bridge.dispose();
    bridge.postStackedChange(true);
    await flush();

    expect(fromParent).toEqual([{ type: "lw:stacked-change", stacked: false }]);
  });

  /** @scenario "A widget whose code is still loading keeps its skeleton" */
  it("takes the frame's word on idle: no query open is not idle until the frame says so", async () => {
    const { events, load, send, bridge } = attach();
    load();
    await send({ type: "lw:heartbeat", idle: false });
    expect(events).toEqual([{ idle: false }]);

    await send({ type: "lw:heartbeat", idle: true });
    expect(events).toEqual([{ idle: false }, { idle: true }]);
    bridge.dispose();
  });

  /** @scenario "A query that starts after the frame was idle brings the skeleton back" */
  it("tells its caller the frame is busy again as soon as a query opens", async () => {
    const { events, load, send, bridge } = attach();
    load();
    await send({ type: "lw:heartbeat", idle: true });
    await send({ type: "lw:query", requestId: 1, queryName: "q" });

    expect(events).toEqual([{ idle: true }, { idle: false }]);
    bridge.dispose();
  });

  it("tears the frame down after ten seconds without a heartbeat", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const { iframe, events, load } = attach();
    load();
    vi.advanceTimersByTime(8_000);
    expect(events).toEqual([]);
    vi.advanceTimersByTime(4_000);
    expect(events).toEqual([
      {
        log: { level: "error", source: "bridge", text: "No heartbeat for 10s — frame torn down." },
      },
      "teardown",
    ]);
    expect(iframe.src).toBe("about:blank");
    vi.advanceTimersByTime(20_000);
    expect(events).toHaveLength(2);
  });
});
