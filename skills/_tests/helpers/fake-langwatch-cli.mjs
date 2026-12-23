#!/usr/bin/env node
// The `langwatch` a daily-insights filing scenario puts first on the agent's PATH. It answers
// `dashboard widget get` and `query` from fixture JSON in the real CLI's output shapes
// (sdks/typescript/src/cli/commands/dashboards/widgets.ts, query/run.ts), refuses all else, and
// logs every call for the test. A day with `queryError` fails every query with it.
// @see skills/_tests/daily-insights-filing.scenario.test.ts
import fs from "node:fs";
import path from "node:path";

const board = JSON.parse(fs.readFileSync(requiredEnv("DAILY_INSIGHTS_BOARD"), "utf8"));
const dayFile = requiredEnv("DAILY_INSIGHTS_DAY");
const day = JSON.parse(fs.readFileSync(dayFile, "utf8"));
const callLog = requiredEnv("DAILY_INSIGHTS_CALL_LOG");

const HOUR_MS = 3_600_000;
const GRANULARITY = /\{dashboard_context_granularity_seconds:[^}]*\}/g;
const AGENT_MODE_ENV_VARS = [
  "CLAUDECODE",
  "CLAUDE_CODE",
  "CURSOR_AGENT",
  "GITHUB_COPILOT",
  "AMAZON_Q",
  "LW_AGENT_MODE",
  "LANGWATCH_AGENT_MODE",
];
const VALUE_FLAGS = new Set([
  "--projects",
  "--project",
  "--start",
  "--end",
  "-f",
  "--format",
  "-o",
  "--output",
  "--limit",
  "--sources",
  "--param",
]);
const BOOLEAN_FLAGS = new Set(["--agent"]);
const ANSWERED =
  'This test double answers only `langwatch dashboard widget get <dashboard id> <widget id>` and `langwatch query "<query>" --projects <id> --start <start> --end <end>`.';

const argv = process.argv.slice(2);
const { positional, flags } = parseArguments(argv);
const [command, ...rest] = positional;

if (command === "dashboard" && rest[0] === "widget" && rest[1] === "get" && rest.length === 4) {
  getWidget({ dashboardId: rest[2], widgetId: rest[3] });
} else if (command === "query" && !["schema", "examples", "reference"].includes(rest[0])) {
  const args = rest[0] === "run" ? rest.slice(1) : rest;
  if (args.length !== 1) refuse(`query takes one statement, got ${args.length}. ${ANSWERED}`);
  runQuery(args[0]);
} else {
  refuse(`\`langwatch ${argv.join(" ")}\` is not answered here. ${ANSWERED}`);
}

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) {
    console.error(`Error: the langwatch test double needs ${name}`);
    process.exit(2);
  }
  return value;
}

function parseArguments(args) {
  const parsed = { positional: [], flags: {} };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (!argument.startsWith("-") || argument === "-") parsed.positional.push(argument);
    else index = readOption({ args, index, into: parsed.flags });
  }
  return parsed;
}

/** Reads the option at `index` into the flags; answers the index of the last argument it took. */
function readOption({ args, index, into }) {
  const argument = args[index];
  const equals = argument.startsWith("--") ? argument.indexOf("=") : -1;
  const name = equals > 0 ? argument.slice(0, equals) : argument;
  if (BOOLEAN_FLAGS.has(name)) {
    into[name] = true;
    return index;
  }
  if (!VALUE_FLAGS.has(name)) refuse(`unknown option '${name}'. ${ANSWERED}`);
  if (equals > 0) {
    into[name] = argument.slice(equals + 1);
    return index;
  }
  into[name] = args[index + 1];
  return index + 1;
}

function log(entry) {
  fs.appendFileSync(callLog, `${JSON.stringify({ argv, ...entry })}\n`);
}

function refuse(message) {
  log({ answered: null, refused: message });
  console.error(`Error: ${message}`);
  process.exit(1);
}

function isAgentMode() {
  return AGENT_MODE_ENV_VARS.some((name) => {
    const value = process.env[name];
    return value !== undefined && value !== "" && value !== "0" && value !== "false";
  });
}

/** The format the real CLI picks: `-o` first, then `-f json`, then agent mode, then a table. */
function outputFormat() {
  const asked = flags["-o"] ?? flags["--output"];
  if (asked !== undefined) {
    if (!["table", "json", "agents"].includes(asked)) refuse(`-o ${asked} is not answered here`);
    return asked;
  }
  const legacy = flags["-f"] ?? flags["--format"];
  if (legacy === "json" || legacy === "jsonl") return legacy;
  if (legacy !== undefined && legacy !== "table") refuse(`--format ${legacy} is not answered here`);
  return flags["--agent"] === true || isAgentMode() ? "agents" : "table";
}

function print({ data, table }) {
  const format = outputFormat();
  if (format === "json") console.log(JSON.stringify(data, null, 2));
  else if (format === "agents") console.log(JSON.stringify(data));
  else table();
}

function widgetResource(widget, at) {
  const { id: dashboardId } = board.board;
  return {
    id: widget.id,
    name: widget.name,
    definition: {
      version: 1,
      code: chartCode(widget.queries[0]),
      queries: widget.queries.map(({ name, sql }) => ({ name, sql })),
    },
    createdAt: "2026-11-02T09:00:00.000Z",
    updatedAt: "2026-11-02T09:00:00.000Z",
    platformUrl: `https://app.langwatch.ai/${board.project}/dashboards/${dashboardId}`,
    dashboardId,
    gridColumn: 1 + (at % 2) * 6,
    gridRow: 1 + Math.floor(at / 2) * 4,
    colSpan: 6,
    rowSpan: 4,
  };
}

function chartCode(query) {
  const lines = query.columns.map((column) => `      <Line dataKey="${column}" />`);
  return [
    'import { Line, LineChart, XAxis, YAxis } from "recharts";',
    "",
    "export default function Widget() {",
    `  const { data } = LW.useChartQuery("${query.name}", {});`,
    "  return (",
    "    <LineChart width={480} height={200} data={data || []}>",
    '      <XAxis dataKey="bucket" />',
    "      <YAxis />",
    ...lines,
    "    </LineChart>",
    "  );",
    "}",
    "",
  ].join("\n");
}

function getWidget({ dashboardId, widgetId }) {
  if (dashboardId !== board.board.id) {
    refuse(`Failed to fetch dashboard widget: dashboard "${dashboardId}" not found`);
  }
  const at = board.widgets.findIndex((widget) => widget.id === widgetId);
  if (at === -1) refuse(`Failed to fetch dashboard widget: widget "${widgetId}" not found`);
  const widget = widgetResource(board.widgets[at], at);
  log({ answered: "widget", widgetId });
  print({
    data: widget,
    table: () => {
      console.log();
      console.log("// queries");
      console.log(JSON.stringify(widget.definition.queries, null, 2));
      console.log("// code");
      console.log(widget.definition.code);
    },
  });
}

/** Whitespace and the step written in for its placeholder never tell two queries apart. */
function normalised(sql) {
  return sql
    .replace(GRANULARITY, String(board.stepSeconds))
    .replace(/\s+/g, " ")
    .replace(/\s*([(),])\s*/g, "$1")
    .replace(/\s*;\s*$/, "")
    .trim();
}

function windowOf({ start, end }) {
  const startMs = Date.parse(start);
  const endMs = Date.parse(end);
  for (const which of ["window", "previous"]) {
    if (board[which].start === startMs && board[which].end === endMs) return which;
  }
  const iso = (epochMs) => new Date(epochMs).toISOString();
  return refuse(
    `this test double holds data for ${iso(board.window.start)} to ${iso(board.window.end)} and for ${iso(board.previous.start)} to ${iso(board.previous.end)} only`,
  );
}

function runQuery(sql) {
  if (typeof day.queryError === "string") refuse(day.queryError);
  const start = flags["--start"];
  const end = flags["--end"];
  if ((start === undefined) !== (end === undefined))
    refuse("--start and --end must be given together");
  if (flags["--project"] !== undefined && flags["--projects"] !== undefined) {
    refuse("--project and --projects both name the projects to read; pass one of them");
  }
  const projects = (flags["--projects"] ?? "").split(",").map((item) => item.trim());
  if (flags["--projects"] === undefined) {
    refuse("Name the projects to query: pass --projects <id,id>, or --projects all");
  }
  if (!projects.includes(board.project) && projects[0]?.toLowerCase() !== "all") {
    refuse(`Failed to run statement: this key reads no project named ${projects.join(", ")}`);
  }
  if (sql.includes("\\n")) {
    refuse("Failed to run statement: Syntax error: unrecognized token '\\n'");
  }
  if (sql.includes("{dashboard_context_granularity_seconds:")) {
    refuse(
      "Failed to run statement: the parameter {dashboard_context_granularity_seconds:UInt32} has no value",
    );
  }
  if (start === undefined) {
    refuse(
      "Failed to run statement: the parameter {dashboard_context_period_start:DateTime} has no value",
    );
  }
  const asked = normalised(sql);
  const match = board.widgets
    .flatMap((widget) => widget.queries.map((query) => ({ widget, query })))
    .find(({ query }) => normalised(query.sql) === asked);
  if (!match) {
    refuse(
      "this test double answers a widget's stored query only, on one line, with the step written in place of {dashboard_context_granularity_seconds:UInt32}",
    );
  }
  const which = windowOf({ start, end });
  const rows = rowsOf({ query: match.query, which });
  const columns = [
    "bucket",
    ...(match.query.groupBy ? [match.query.groupBy] : []),
    ...match.query.columns,
  ];
  const params = {
    dashboard_context_period_start: clickHouseTime(board[which].start),
    dashboard_context_period_end: clickHouseTime(board[which].end),
    dashboard_context_projects: [board.project],
    dashboard_context_sources: ["application"],
  };
  log({ answered: "query", widgetId: match.widget.id, query: match.query.name, window: which });
  if ((flags["-f"] ?? flags["--format"]) === "jsonl") {
    process.stderr.write(`${JSON.stringify({ params })}\n`);
    console.log(rows.map((row) => JSON.stringify(row)).join("\n"));
    return;
  }
  print({
    data: { rows, params, diagnostics: [] },
    table: () => {
      printTable({ columns, rows });
      console.log(`Ran with ${JSON.stringify(params)}`);
    },
  });
}

function clickHouseTime(epochMs) {
  return new Date(epochMs).toISOString().slice(0, 19).replace("T", " ");
}

function rowsOf({ query, which }) {
  const series = day[which];
  const startMs = board[which].start;
  const groups = query.groupBy ? Object.keys(series[query.columns[0]]).toSorted() : [null];
  const values = new Map(
    query.columns.flatMap((column) =>
      groups.map((group) => {
        const spec = group === null ? series[column] : series[column][group];
        const key = `${path.basename(dayFile)}/${which}/${column}/${group ?? ""}`;
        return [`${column}/${group}`, hourly({ spec, key })];
      }),
    ),
  );
  return Array.from({ length: 24 }, (_, hour) =>
    groups.map((group) => ({
      bucket: clickHouseTime(startMs + hour * HOUR_MS),
      ...(group === null ? {} : { [query.groupBy]: group }),
      ...Object.fromEntries(
        query.columns.map((column) => [column, values.get(`${column}/${group}`)[hour]]),
      ),
    })),
  ).flat();
}

/**
 * A day's 24 hourly values: a list as written, or `{ around, spread, decimals, hours }` drawn
 * around a level with seeded noise, so a fixture states its intent and every run reads the
 * same numbers. `hours` sets single hours ("14") or ranges ("21-23") to a value or a level.
 */
function hourly({ spec, key }) {
  if (Array.isArray(spec)) return spec;
  const random = seeded(key);
  const overrides = hourOverrides(spec.hours ?? {});
  const decimals = spec.decimals ?? 0;
  return Array.from({ length: 24 }, (_, hour) => {
    const level = overrides.get(hour) ?? spec;
    const noise = 2 * random() - 1;
    const value =
      typeof level === "number" ? level : level.around * (1 + (level.spread ?? 0) * noise);
    return Number(Math.max(0, value).toFixed(decimals));
  });
}

function hourOverrides(hours) {
  const overrides = new Map();
  for (const [range, level] of Object.entries(hours)) {
    const [first, last = first] = range.split("-").map(Number);
    for (let hour = first; hour <= last; hour += 1) overrides.set(hour, level);
  }
  return overrides;
}

/** FNV-1a over the key, then mulberry32: the same key draws the same numbers every run. */
function seeded(key) {
  let state = 2166136261;
  for (const character of key) {
    state ^= character.codePointAt(0);
    state = Math.imul(state, 16777619) >>> 0;
  }
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function printTable({ columns, rows }) {
  console.log();
  if (rows.length === 0) {
    console.log("The statement returned no rows.");
    return;
  }
  const cell = (value) => (value === null || value === undefined ? "" : String(value));
  const widths = columns.map((column) =>
    Math.max(column.length, ...rows.map((row) => cell(row[column]).length)),
  );
  const line = (cells) => cells.map((text, at) => text.padEnd(widths[at])).join("  ");
  console.log(line(columns));
  console.log(line(widths.map((width) => "-".repeat(width))));
  for (const row of rows) console.log(line(columns.map((column) => cell(row[column]))));
}
