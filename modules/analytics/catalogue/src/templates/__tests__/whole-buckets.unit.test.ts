/**
 * The window cuts today short, and often the first day, on the reader's clock. A change in a
 * total compares whole days only; a rate reads its latest day, over or not. Which days are whole
 * is read off the period and the time the rows were read with, not the clock at drawing.
 * @see modules/dashboard/specs/dashboards-widget-quality.feature
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ACCEPTANCE_CODE, RESOLVED_TREND_CODE } from "../../catalogue/widgets/flight-deck-code.ts";
import { PIVOT } from "../../catalogue/widgets/flight-deck-costs-parts.ts";
import {
  CHANGE_OVER,
  CONVERSATION_LENGTH_CODE,
  ERROR_RATE_CODE,
  MIDDLE,
  SPEND_CODE,
  TOKEN_DRIFT_CODE,
  TRAFFIC_CODE,
} from "../model/question-chart-widgets.ts";
import {
  BUCKETS,
  DATES,
  HEADLINE,
  NUMBERS,
  PALETTE,
  type WidgetCode,
} from "../model/widget-code-parts.ts";

type Row = Record<string, unknown>;
interface Drawn {
  headline: { value: string; label: string } | null;
  problem: boolean;
}
interface Period {
  start: number;
  end: number;
}

/** Seven minutes past midnight in Sao Paulo, where a day starts at 03:00 UTC. */
const JUST_AFTER_MIDNIGHT = Date.parse("2026-12-24T03:07:00Z");
const MINUTE = 60;
const HOUR = 3600;
const DAY = 86_400;
const WEEK = 604_800;
/** The bucket of a December day there, as ClickHouse sends it. */
const day = (date: number) => `2026-12-${date} 03:00:00`;
/** The last `days` days, ending now. */
const lastDays = (days: number): Period => ({
  start: Date.now() - days * DAY * 1000,
  end: Date.now(),
});

/** The helpers a card's figures read, without the JSX, which cannot run here. */
const HELPERS = [
  PALETTE,
  NUMBERS,
  DATES,
  BUCKETS,
  HEADLINE.slice(0, HEADLINE.indexOf("function Headline")),
  CHANGE_OVER,
  MIDDLE,
  PIVOT,
].join("\n");

interface Card {
  card: WidgetCode;
  query?: string;
  grain?: number;
}
interface Reading {
  rows: Row[];
  period: Period;
  isFetching?: boolean;
  isRefetchError?: boolean;
}

/** A card kept on screen: each call draws it again, over what its one query holds by then. */
function mount({ card, query = "main", grain = DAY }: Card): (reading: Reading) => Drawn {
  let result: { data: Row[]; isFetching?: boolean; isRefetchError?: boolean } = { data: [] };
  const LW = {
    dashboardContext: { timeWindow: { start: 0, end: 0 }, granularitySeconds: grain },
    formatTime: String,
    useChartQuery: (name: string) => (name === query ? result : { data: [] }),
  };
  // Its queries, then the body up to its problem signal, less the faces it returns early.
  const between = (from: string, to: number) => card.tsx.slice(card.tsx.indexOf(from), to);
  const opening = "const drawn = (() => {\n";
  const component = "export default function Widget() {\n";
  const signal = card.tsx.indexOf("  signalProblem(", card.tsx.indexOf(opening));
  const queries = between(component, card.tsx.indexOf("  problemSignalled = false;\n"));
  const figures = between(opening, card.tsx.indexOf(");\n", signal) + 2);
  const body = (queries.slice(component.length) + figures.slice(opening.length))
    .replace(/^ {2}if \(.*\) \{\n {4}return[\s\S]*?^ {2}\}\n/gm, "")
    .replace(/^ {2}if \(.*\) return <Panel>.*\n/gm, "");
  let problem = false;
  const signalProblem = (value: unknown) => {
    problem = value === true;
  };
  // The stored code is what the frame runs; evaluating it is the test.
  // oxlint-disable-next-line no-implied-eval
  const widget = new Function(
    "LW",
    "signalProblem",
    `${HELPERS}\nreturn () => {\n${body}\n` +
      `return typeof headline === "undefined" ? null : headline;\n};`,
  )(LW, signalProblem) as () => Drawn["headline"];
  return ({ rows, period, ...state }) => {
    LW.dashboardContext = { timeWindow: period, granularitySeconds: grain };
    result = { data: rows, ...state };
    problem = false;
    const headline = widget();
    return { headline, problem };
  };
}

/** What a card puts in its headline and whether it flags a problem, over one query's rows. */
const draw = ({ rows, period, ...card }: Card & Reading): Drawn => mount(card)({ rows, period });

const tokens = (bucket: string, total: number) => ({
  bucket,
  prompt_tokens: total * 0.75,
  completion_tokens: total * 0.25,
});
const requests = (bucket: string, traces: number) => ({ bucket, traces });
const spend = (bucket: string, cost: number) => ({ bucket, cost });
const errors = (bucket: string, rate: number) => ({ bucket, error_rate: rate });
const resolved = (bucket: string, share: number) => ({ bucket, resolved: share * 10, closed: 10 });
const outputs = (bucket: string, kept: number) => [
  { bucket, action: "accepted", outputs: kept },
  { bucket, action: "dropped", outputs: 10 - kept },
];

beforeEach(() => {
  vi.useFakeTimers({ now: JUST_AFTER_MIDNIGHT, toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("given a day that has only just begun", () => {
  /** @scenario "Widget quality: a change over the period compares whole days only" */
  it("leaves it out of the token change, and the cut-short first day too", () => {
    const rows = [
      tokens(day(20), 5),
      tokens(day(21), 1000),
      tokens(day(23), 1200),
      tokens(day(24), 8),
    ];

    // The window starts on the 20th at 03:07 UTC, seven minutes into that day.
    expect(draw({ card: TOKEN_DRIFT_CODE, rows, period: lastDays(4) })).toEqual({
      headline: { value: "+20%", label: "tokens, last full day against the first" },
      problem: true,
    });
  });

  /** @scenario "Widget quality: a change over the period compares whole days only" */
  it("compares today once it is over", () => {
    vi.setSystemTime(Date.parse("2026-12-25T03:00:00Z"));
    const rows = [tokens(day(22), 1000), tokens(day(23), 1200), tokens(day(24), 1500)];

    const { headline } = draw({ card: TOKEN_DRIFT_CODE, rows, period: lastDays(3) });
    expect(headline?.value).toBe("+50%");
  });

  /** @scenario "Widget quality: a change over the period compares whole days only" */
  it("leaves today out at 23:30, however little of it is left", () => {
    vi.setSystemTime(Date.parse("2026-12-25T02:30:00Z"));
    const rows = [tokens(day(22), 1000), tokens(day(23), 1200), tokens(day(24), 1500)];

    const { headline } = draw({ card: TOKEN_DRIFT_CODE, rows, period: lastDays(3) });
    expect(headline?.value).toBe("+20%");
  });

  /** @scenario "Widget quality: a change over the period compares whole days only" */
  it("shows the last full day's conversation length beside its change", () => {
    const rows = [
      { bucket: day(22), turns: 4 },
      { bucket: day(23), turns: 5 },
      { bucket: day(24), turns: 1 },
    ];

    const { headline } = draw({ card: CONVERSATION_LENGTH_CODE, rows, period: lastDays(3) });
    expect(headline).toEqual({
      value: "5.0",
      label: "messages per conversation, +25% last full day against the first",
    });
  });

  /** @scenario "Widget quality: a rate reads its latest day without waiting for it to end" */
  it("shows and flags today's error rate", () => {
    const rows = [errors(day(22), 0.02), errors(day(23), 0.02), errors(day(24), 0.5)];

    expect(draw({ card: ERROR_RATE_CODE, rows, period: lastDays(3) })).toEqual({
      headline: {
        value: "50.0%",
        label: "of requests ended in an error lately, from 2.0% at the start of this period",
      },
      problem: true,
    });
  });

  /** @scenario "Widget quality: a rate reads its latest day without waiting for it to end" */
  it("flags a fall today in the share resolved and in the share accepted", () => {
    const shares = [resolved(day(22), 0.8), resolved(day(23), 0.8), resolved(day(24), 0.1)];
    const kept = [...outputs(day(22), 8), ...outputs(day(23), 8), ...outputs(day(24), 1)];
    const period = lastDays(3);

    const trend = draw({ card: RESOLVED_TREND_CODE, query: "trend", rows: shares, period });
    const actions = draw({ card: ACCEPTANCE_CODE, query: "actions", rows: kept, period });
    expect(trend.problem).toBe(true);
    expect(actions.problem).toBe(true);
  });
});

describe("given a card that flags a day far from the usual one, at 00:05", () => {
  beforeEach(() => {
    vi.setSystemTime(Date.parse("2026-12-24T03:05:00Z"));
  });

  /** @scenario "Widget quality: a day that is not over is never a quiet one" */
  it("raises no flag over the 8 requests today has so far, against a usual 1,000", () => {
    const rows = [
      requests(day(21), 1000),
      requests(day(22), 1000),
      requests(day(23), 1000),
      requests(day(24), 8),
    ];

    expect(draw({ card: TRAFFIC_CODE, rows, period: lastDays(4) }).problem).toBe(false);
  });

  /** @scenario "Widget quality: a day that is not over is never a quiet one" */
  it("flags a finished day under a third of the usual", () => {
    const rows = [
      requests(day(21), 1000),
      requests(day(22), 200),
      requests(day(23), 1000),
      requests(day(24), 8),
    ];

    expect(draw({ card: TRAFFIC_CODE, rows, period: lastDays(4) }).problem).toBe(true);
  });

  /** @scenario "Widget quality: a day that is not over is never a quiet one" */
  it("raises no flag when no day is over", () => {
    const rows = [requests(day(24), 8)];

    expect(draw({ card: TRAFFIC_CODE, rows, period: lastDays(1) }).problem).toBe(false);
  });

  /** @scenario "Widget quality: a day that is not over is never a quiet one" */
  it("leaves today out of the usual spend", () => {
    // With today in it the usual is 6, and the 14 of the 23rd would read as over twice that.
    const rows = [spend(day(22), 6), spend(day(23), 14), spend(day(24), 0.1)];

    expect(draw({ card: SPEND_CODE, rows, period: lastDays(3) }).problem).toBe(false);
  });
});

describe("given a chart on another grain", () => {
  /** @scenario "Widget quality: a change over the period compares whole days only" */
  it.each([
    {
      unit: "minute",
      grain: MINUTE,
      start: "2026-12-24T02:59:30Z",
      buckets: ["12-24 02:59:00", "12-24 03:00:00", "12-24 03:06:00", "12-24 03:07:00"],
    },
    {
      unit: "hour",
      grain: HOUR,
      start: "2026-12-23T23:07:00Z",
      buckets: ["12-23 23:00:00", "12-24 00:00:00", "12-24 02:00:00", "12-24 03:00:00"],
    },
    {
      unit: "week",
      grain: WEEK,
      start: "2026-11-30T03:07:00Z",
      buckets: ["11-30 03:00:00", "12-07 03:00:00", "12-14 03:00:00", "12-21 03:00:00"],
    },
  ])("compares the first whole $unit with the last", ({ unit, grain, start, buckets }) => {
    const totals = [5, 1000, 1200, 8];
    const rows = buckets.map((bucket, index) => tokens(`2026-${bucket}`, totals[index] ?? 0));
    const period = { start: Date.parse(start), end: Date.now() };

    expect(draw({ card: TOKEN_DRIFT_CODE, rows, period, grain }).headline).toEqual({
      value: "+20%",
      label: `tokens, last full ${unit} against the first`,
    });
  });

  /** @scenario "Widget quality: a day short by up to an hour still counts as whole" */
  it("gives an hour no slack at its end", () => {
    vi.setSystemTime(Date.parse("2026-12-24T03:59:00Z"));
    const at = (hour: number) => `2026-12-24 0${hour}:00:00`;
    const rows = [tokens(at(1), 1000), tokens(at(2), 1200), tokens(at(3), 1900)];
    const period = { start: Date.parse("2026-12-24T01:00:00Z"), end: Date.now() };

    const { headline } = draw({ card: TOKEN_DRIFT_CODE, rows, period, grain: HOUR });
    expect(headline?.value).toBe("+20%");
  });
});

describe("given a last day that is short by up to an hour", () => {
  /** @scenario "Widget quality: a day short by up to an hour still counts as whole" */
  it("counts the last day of a custom period that ends at 23:59", () => {
    const rows = [tokens(day(20), 1000), tokens(day(21), 1100), tokens(day(22), 1500)];
    const period = {
      start: Date.parse("2026-12-20T03:00:00Z"),
      end: Date.parse("2026-12-23T02:59:00Z"),
    };

    const { headline } = draw({ card: TOKEN_DRIFT_CODE, rows, period });
    expect(headline?.value).toBe("+50%");
  });

  /** @scenario "Widget quality: a day short by up to an hour still counts as whole" */
  it.each([
    { clock: "00:07", now: "2026-03-09T04:07:00Z", change: "+10%" },
    { clock: "01:00", now: "2026-03-09T05:00:00Z", change: "+30%" },
  ])("reads $change at $clock after the 23-hour day", ({ now, change }) => {
    // New York, 8 March 2026: the day starts at 05:00 UTC and the next one at 04:00 UTC.
    vi.setSystemTime(Date.parse(now));
    const rows = [
      tokens("2026-03-06 05:00:00", 1000),
      tokens("2026-03-07 05:00:00", 1100),
      tokens("2026-03-08 05:00:00", 1300),
      tokens("2026-03-09 04:00:00", 8),
    ];
    const period = { start: Date.parse("2026-03-06T05:00:00Z"), end: Date.now() };

    const { headline } = draw({ card: TOKEN_DRIFT_CODE, rows, period });
    expect(headline?.value).toBe(change);
  });
});

describe("given a minute that ends while the card still draws the rows read during it", () => {
  const minute = (at: string) => `2026-12-24 ${at}:00`;
  const start = Date.parse("2026-12-24T03:00:00Z");
  const readAt = Date.parse("2026-12-24T03:02:30Z");
  const later = Date.parse("2026-12-24T03:03:05Z");
  const during = { start, end: readAt };
  const after = { start, end: later };

  beforeEach(() => {
    vi.setSystemTime(readAt);
  });

  /** @scenario "Widget quality: rows are judged by the period they were read for" */
  it.each([
    { refresh: "is under way", state: { isFetching: true } },
    { refresh: "has failed", state: { isRefetchError: true } },
  ])("keeps the change and the flag while a refresh $refresh", ({ state }) => {
    const used = [tokens(minute("03:00"), 1000), tokens(minute("03:01"), 1050)];
    const sent = [requests(minute("03:00"), 1000), requests(minute("03:01"), 1000)];
    const tokenRows = [...used, tokens(minute("03:02"), 50)];
    const requestRows = [...sent, requests(minute("03:02"), 50)];
    const tokenCard = mount({ card: TOKEN_DRIFT_CODE, grain: MINUTE });
    const requestCard = mount({ card: TRAFFIC_CODE, grain: MINUTE });
    const change = tokenCard({ rows: tokenRows, period: during });
    expect(change.headline?.value).toBe("+5%");
    expect(requestCard({ rows: requestRows, period: during }).problem).toBe(false);

    vi.setSystemTime(later);

    expect(tokenCard({ rows: tokenRows, period: after, ...state })).toEqual(change);
    expect(requestCard({ rows: requestRows, period: after, ...state }).problem).toBe(false);
  });

  /** @scenario "Widget quality: rows are judged by the period they were read for" */
  it("counts the minute once new rows arrive", () => {
    const card = mount({ card: TOKEN_DRIFT_CODE, grain: MINUTE });
    const rows = [tokens(minute("03:00"), 1000), tokens(minute("03:01"), 1050)];
    card({ rows: [...rows, tokens(minute("03:02"), 50)], period: during });

    vi.setSystemTime(later);
    const fresh = [...rows, tokens(minute("03:02"), 1500), tokens(minute("03:03"), 8)];

    expect(card({ rows: fresh, period: after }).headline?.value).toBe("+50%");
  });

  /** @scenario "Widget quality: rows are judged by the period they were read for" */
  it("does not count a day that ends while its rows stay on screen", () => {
    const card = mount({ card: TOKEN_DRIFT_CODE });
    const rows = [tokens(day(22), 1000), tokens(day(23), 1200), tokens(day(24), 50)];
    // A custom period to the end of today, read at 23:30.
    const period = {
      start: Date.parse("2026-12-22T03:00:00Z"),
      end: Date.parse("2026-12-25T02:59:00Z"),
    };
    vi.setSystemTime(Date.parse("2026-12-25T02:30:00Z"));
    expect(card({ rows, period }).headline?.value).toBe("+20%");

    vi.setSystemTime(Date.parse("2026-12-25T03:10:00Z"));
    expect(card({ rows, period }).headline?.value).toBe("+20%");
  });
});

describe("given fewer than two whole days", () => {
  /** @scenario "Widget quality: with fewer than two whole days a card shows no change" */
  it("shows the tokens used in the period, with no percentage", () => {
    const rows = [tokens(day(23), 1200), tokens(day(24), 8)];

    expect(draw({ card: TOKEN_DRIFT_CODE, rows, period: lastDays(3) })).toEqual({
      headline: { value: "1.2K", label: "tokens used in this period" },
      problem: false,
    });
  });

  /** @scenario "Widget quality: with fewer than two whole days a card shows no change" */
  it("shows the latest day's conversation length and error rate alone", () => {
    const turns = [
      { bucket: day(23), turns: 1 },
      { bucket: day(24), turns: 5 },
    ];
    const rates = [errors(day(23), 0.02), errors(day(24), 0.5)];
    const period = lastDays(3);

    expect(draw({ card: CONVERSATION_LENGTH_CODE, rows: turns, period }).headline).toEqual({
      value: "5.0",
      label: "messages per conversation lately",
    });
    expect(draw({ card: ERROR_RATE_CODE, rows: rates, period }).headline).toEqual({
      value: "50.0%",
      label: "of requests ended in an error lately",
    });
  });

  /** @scenario "Widget quality: a problem flag needs two whole days to compare" */
  it("does not count today as the second one at 23:30", () => {
    vi.setSystemTime(Date.parse("2026-12-25T02:30:00Z"));
    const rows = [errors(day(23), 0.02), errors(day(24), 0.5)];

    expect(draw({ card: ERROR_RATE_CODE, rows, period: lastDays(2) })).toEqual({
      headline: { value: "50.0%", label: "of requests ended in an error lately" },
      problem: false,
    });
  });

  /** @scenario "Widget quality: a problem flag needs two whole days to compare" */
  it("flags no problem, however far the latest day moved", () => {
    const rates = [errors(day(23), 0.02), errors(day(24), 0.5)];
    const shares = [resolved(day(23), 0.8), resolved(day(24), 0.1)];
    const kept = [...outputs(day(23), 8), ...outputs(day(24), 1)];
    const period = lastDays(3);

    const drawn = [
      draw({ card: ERROR_RATE_CODE, rows: rates, period }),
      draw({ card: RESOLVED_TREND_CODE, query: "trend", rows: shares, period }),
      draw({ card: ACCEPTANCE_CODE, query: "actions", rows: kept, period }),
    ];
    expect(drawn.map(({ problem }) => problem)).toEqual([false, false, false]);
  });
});
