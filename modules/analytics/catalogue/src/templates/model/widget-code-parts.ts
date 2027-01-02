/**
 * The pieces every Flight Deck widget's stored TSX is built from. The sandbox has no Chakra
 * or shared module, so each widget carries its helpers. PALETTE, BARS and CHART_STYLE read
 * LW.palette, LW.chartStyle and LW.dashboardContext.colors at runtime: no colour is copied.
 */

import { CALLS_TO_ACTION, type WidgetSource } from "./widget-calls-to-action.ts";

export type { WidgetSource } from "./widget-calls-to-action.ts";

export const PALETTE = `const TOKENS = LW.dashboardContext.colors;
const C = {
  text: TOKENS["fg"],
  subtle: TOKENS["fg.subtle"],
  faint: TOKENS["fg.subtle"],
  border: LW.chartStyle.grid,
  strong: TOKENS["border.card"],
  muted: LW.chartStyle.track,
  panel: TOKENS["bg.card"],
  teal: LW.palette.series[5],
  orange: LW.palette.series[0],
  pink: LW.palette.series[7],
  red: TOKENS["fg.error"],
  green: TOKENS["fg.success"],
};`;

/**
 * Number helpers. A missing value (null, undefined, NaN) stays null and prints as a dash:
 * a widget never shows missing as 0. `add` and `ratio` keep the gap through arithmetic,
 * which plain `+` and `/` would turn into 0.
 */
export const NUMBERS = `// null, undefined, NaN and "" stay null: a gap, never 0.
const num = (value) =>
  value === null || value === undefined || value === "" || !Number.isFinite(Number(value))
    ? null
    : Number(value);
const known = (value) => num(value) !== null;
// The known values summed; null only when none is known.
const add = (...values) =>
  values.some(known) ? values.filter(known).reduce((sum, value) => sum + num(value), 0) : null;
// A share, or null when the part is unknown or the whole is not above zero.
const ratio = (part, whole) => (known(part) && num(whole) > 0 ? num(part) / num(whole) : null);
const GAP = "–";
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const count = (value) => (known(value) ? compact.format(num(value)) : GAP);
const pct = (value, digits = 1) => (known(value) ? (num(value) * 100).toFixed(digits) + "%" : GAP);
function usd(raw) {
  const value = num(raw);
  if (value === null) return GAP;
  if (value === 0) return "$0.00";
  const abs = Math.abs(value);
  const sign = value < 0 ? "-$" : "$";
  if (abs < 1000) return sign + abs.toFixed(abs < 0.01 ? 4 : 2);
  return sign + compact.format(abs);
}
// A cost sum, "+" when some spans had no price ("$830+"). "$0.00+" would read as a known zero.
function costText({ sum, priced, unpriced }) {
  if (!unpriced) return usd(sum);
  if (!priced) return "Not priced";
  if (num(sum) === 0) return "$0.00, some requests not priced";
  return usd(sum) + (known(sum) ? "+" : "");
}
function ms(raw) {
  const value = num(raw);
  if (value === null) return GAP;
  if (value >= 1000) return (value / 1000).toFixed(value >= 10000 ? 0 : 1) + "s";
  return Math.round(value) + "ms";
}`;

/** ClickHouse sends buckets as `YYYY-MM-DD hh:mm:ss` in UTC; labels read the reader's clock. */
export const DATES = `const utc = (value) => new Date(String(value).replace(" ", "T") + "Z");
function bucketLabel(value) {
  const daily = LW.dashboardContext.granularitySeconds >= 86400;
  const parts = daily
    ? { month: "short", day: "numeric" }
    : { month: "short", day: "numeric", hour: "numeric" };
  return LW.formatTime(value, parts);
}
// The bucket's start as an ISO instant, which a click hands Langy beside the label.
const bucketStart = (value) => utc(value).toISOString();
// The span one point of a chart covers, in words: "minute", "hour", "day" or "week".
function bucketUnit() {
  const seconds = LW.dashboardContext.granularitySeconds;
  if (seconds >= 86400) return seconds >= 604800 ? "week" : "day";
  return seconds >= 3600 ? "hour" : "minute";
}`;

/**
 * A right axis's width in px. Recharts starts a tick label 8 px past the axis, and "100.0%" at
 * AXIS's 14 px takes up to ~53 px in system-ui's widest fallback: 60 leaves slack.
 */
export const RIGHT_AXIS_WIDTH = 60;

export const CHART_STYLE = `const AXIS = { fontSize: 14, fill: LW.chartStyle.axis };
const TIP = { background: C.panel, border: "1px solid " + C.border, borderRadius: 8, fontSize: 12 };
const dot = (color) => ({ width: 8, height: 8, borderRadius: 4, background: color });

// kind names what an entry is ("series", "model"): Langy reads the click by it.
function Legend({ items, kind = "series" }) {
  return (
    <div style={{ display: "flex", gap: 12, marginBottom: 4, fontSize: 10.5, color: C.subtle }}>
      {items.map(([color, label, dashed]) => (
        <span key={label} {...askable({ kind, label })}
          style={{ display: "flex", alignItems: "center", gap: 6, ...askCursor() }}>
          <span style={dashed ? { width: 12, borderTop: "2px dashed " + color } : dot(color)} />
          {label}
        </span>
      ))}
    </div>
  );
}`;

export const BARS = `const RAMP = LW.palette.series;
// A headline model keeps its colour on every chart; any other name takes its rank's.
// Indices into LW.palette.series.
const FIXED_COLOURS = {
  "gpt-5": 1,
  "claude-sonnet-4.5": 0,
  "llama-4-70b": 4,
  "gemini-2.5-pro": 2,
  "claude-opus-4.5": 7,
  "gpt-5-mini": 5,
};
const colourFor = (label, index) => RAMP[FIXED_COLOURS[label] ?? index % RAMP.length];
const ELLIPSIS = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
const bar = (colour) => ({
  display: "block",
  height: "100%",
  borderRadius: LW.chartStyle.barCornerRadius,
  opacity: 0.8,
  background: colour,
});

// height fixes the list's box, else it fills what the panel leaves. A row with no value (a model
// with no price) shows its note where the bar goes and a dash, never a $0.00 bar, and asks nothing.
// kind names what a row is ("model", "tool"); a row's key is its raw value when the label is not.
function Bars({ rows, format, height, kind }) {
  const max = Math.max(...rows.filter((row) => known(row.value)).map((row) => row.value),
    Number.MIN_VALUE);
  const box = height ? { height } : { flex: 1 };
  return (
    <div style={{ ...box, display: "flex", flexDirection: "column", justifyContent: "center",
      gap: 6 }}>
      {rows.map((row, index) => (
        <div key={row.key ?? row.label}
          {...(known(row.value)
            ? askable({ kind, label: row.label || "Unknown", value: row.key ?? row.label })
            : {})}
          {...(row.title ? { title: row.title } : {})}
          style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11.5,
            ...(known(row.value) ? askCursor() : {}) }}>
          <span style={{ width: 128, flexShrink: 0, color: C.subtle, ...ELLIPSIS }}>
            {row.label || "Unknown"}
          </span>
          <span style={{ flex: 1, height: 16, borderRadius: LW.chartStyle.barCornerRadius,
            background: C.muted, fontSize: 10.5, lineHeight: "16px", paddingLeft: known(row.value) ? 0 : 6,
            color: C.faint }}>
            {known(row.value) ? (
              <span style={{ ...bar(colourFor(row.label, index)),
                width: (row.value / max) * 100 + "%" }} />
            ) : row.note}
          </span>
          <span style={{ width: 56, textAlign: "right", fontWeight: 500,
            fontVariantNumeric: "tabular-nums" }}>{known(row.value) ? format(row.value) : GAP}</span>
        </div>
      ))}
    </div>
  );
}`;

export const TABLE = `// rowPadding is the space above and below each cell, in px. ask(row) names what a row is,
// { kind, label, value }, to make it a button that asks Langy about it; null leaves it plain.
function Table({ columns, rows, rowPadding = 4, ask }) {
  const cell = (column, index) => ({
    textAlign: column.align || "left",
    padding: rowPadding + "px 0",
    paddingRight: index === columns.length - 1 ? 0 : 6,
    fontWeight: 500,
  });
  return (
    <div style={{ overflowX: "auto" }}>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11.5,
        fontVariantNumeric: "tabular-nums" }}>
        <thead>
          <tr style={{ color: C.faint }}>
            {columns.map((column, index) => (
              <th key={column.header} style={cell(column, index)}>{column.header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex} {...askableRow(ask, row)}
              style={{ borderTop: "1px solid " + C.border, ...(ask ? askCursor() : {}) }}>
              {columns.map((column, index) => (
                <td key={column.header} style={{ ...cell(column, index), fontWeight: 400 }}>
                  {column.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function askableRow(ask, row) {
  const subject = ask ? ask(row) : null;
  return subject && subject.label ? askable(subject) : {};
}
const mono = (text, color = C.subtle) => (
  <span style={{ fontFamily: "ui-monospace, monospace", fontSize: 10.5, color }}>{text}</span>
);`;

export const THUMBS = `const THUMB_UP =
  "M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8" +
  "a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88ZM7 10v12";
function Thumb({ up, color }) {
  const flip = up ? undefined : "rotate(180 12 12)";
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2">
      <path d={THUMB_UP} transform={flip} />
    </svg>
  );
}`;

/** A small labelled figure on a muted tile. */
export const STAT = `function Stat({ label, value }) {
  return (
    <div style={{ borderRadius: 6, background: C.muted, padding: "6px 8px" }}>
      <div style={{ fontSize: 10, color: C.faint }}>{label}</div>
      <div style={{ fontSize: 14, fontWeight: 600 }}>{value}</div>
    </div>
  );
}`;

/** A trace id that opens the trace; reads `mono` from `TABLE`. */
export const TRACE_LINK = `function TraceLink({ id }) {
  // Opens the request, never also the row's ask under it.
  const open = (event) => {
    event.stopPropagation();
    LW.navigate("trace", { traceId: id });
  };
  return (
    <span onClick={open} title={id} style={{ cursor: "pointer", display: "block", maxWidth: 240,
      overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
      {mono(id, C.teal)}
    </span>
  );
}`;

/**
 * Rows over every bucket of the window, the latest value a bucket has, and which buckets are
 * whole; reads `DATES`. A report bucketed on other edges (a week from Monday) leaves the rows
 * as they are. `widgetCode` has every query keep its reading.
 */
export const BUCKETS = `// The period rows were read for, and when they came in. A refresh
// moves the board's period while the old rows are still drawn, and a failed one keeps them.
const readings = new WeakMap();
let reading;
function keepReading(query) {
  if (!query.data || query.isFetching || query.isRefetchError || readings.has(query.data)) return;
  const { timeWindow, granularitySeconds } = LW.dashboardContext;
  readings.set(query.data, { timeWindow, granularitySeconds, readAt: Date.now() });
}
// series: keys, or { key, kind: "count" } for a count, whose empty bucket is a real 0.
function withBuckets(query, series, rows = query.data) {
  reading = readings.get(query.data);
  const buckets = query.completeness?.buckets || [];
  const starts = new Set(buckets.map((bucket) => Date.parse(bucket.start)));
  const aligned = buckets.length > 0 && rows.every((row) => starts.has(utc(row.bucket).getTime()));
  if (!aligned) return [...rows];
  return mergeBuckets({ rows, buckets, x: "bucket", series });
}
// "Lately" is the last bucket with a value: an empty one never stands in for it.
const latest = (points, key) =>
  [...points].reverse().find((point) => known(point[key]))?.[key] ?? null;
const earliest = (points, key) => points.find((point) => known(point[key]))?.[key] ?? null;
// The window cuts today short, and often the first day. A day or a week may run up to an hour past
// the period's end, for a period that ends at 23:59, but never past when the rows came in.
function isWhole({ at }) {
  if (!reading) return false;
  const { timeWindow, granularitySeconds, readAt } = reading;
  const slack = granularitySeconds >= 86400 ? 3600 : 0;
  const start = Date.parse(at);
  const end = start + granularitySeconds * 1000;
  return start >= timeWindow.start && end <= readAt && end - slack * 1000 <= timeWindow.end;
}
const wholeOf = (points, key) => points.filter((point) => known(point[key]) && isWhole(point));
// Whether a start and an end can be compared: with fewer than two whole buckets, no card shows
// a change or flags one.
const comparable = (points, key) => wholeOf(points, key).length > 1;`;

/**
 * What a query's completeness report says about a sum or an average that reads cost. Uses
 * `isLowerBound` from the chart kit.
 */
export const COMPLETENESS = `// "+" on a sum that can only grow once the missing rows or prices arrive ("$830+").
const plus = (query, field = "TotalCost") =>
  isLowerBound({ completeness: query.completeness, field }) ? "+" : "";
// What the report says of a cost sum, for costText, read off the cost field itself: with no
// row priced the report is "missing", not "partial", so isLowerBound would say nothing.
function costParts(query, sum, field = "TotalCost") {
  const report = query.completeness;
  if (!report) return { sum, priced: true, unpriced: false };
  const present = report.fields?.find((item) => item.field === field)?.present ?? report.total;
  const unpriced = present < report.total || (report.unpriced?.count ?? 0) > 0;
  return { sum, priced: present > 0, unpriced };
}
const costFigure = (query, sum, field = "TotalCost") => costText(costParts(query, sum, field));
// The share of rows with a known price: an average cost divides by these rows only.
function pricedShare(query) {
  const report = query.completeness;
  if (!report || !report.unpriced || !(report.total > 0)) return 1;
  return (report.total - report.unpriced.count) / report.total;
}
// The models the report found with no price, as rows a cost list shows with a dash.
const unpricedRows = (query, listed = []) => (query.completeness?.unpriced?.models || [])
  .filter((model) => !listed.includes(model))
  .map((model) => ({ label: model, value: null, note: "price unknown",
    title: model + " has no price, so its cost is unknown." }));`;

/**
 * What the cost figure says while nothing is resolved; reads `NUMBERS` and `COMPLETENESS`. A
 * spend with no price at all is left out, and a zero sum names its gap: never "$0.00+".
 */
export const SPENT_HINT = `function spentHint(query, sum) {
  const parts = costParts(query, sum);
  if (parts.unpriced && !parts.priced) return "Nothing resolved yet";
  if (parts.unpriced && num(sum) === 0) return "$0.00 spent, some requests not priced";
  return costText(parts) + " spent, no conversation resolved yet";
}`;

/** The Recharts components `SERIES_CHART` draws with. */
export const SERIES_CHART_IMPORTS = [
  "ResponsiveContainer",
  "ComposedChart",
  "CartesianGrid",
  "XAxis",
  "YAxis",
  "Tooltip",
  "Bar",
  "Line",
] as const;

/**
 * The faint dashed line under a measure, joining the points either side of an empty bucket so
 * the trend still reads while the line itself breaks; reads `CHART_STYLE`.
 */
export const GAP_BRIDGE = `function bridge({ key, colour, yAxisId }) {
  return (
    <Line key={key + "-bridge"} yAxisId={yAxisId} type="monotone" dataKey={key} stroke={colour}
      strokeOpacity={0.4} strokeWidth={1} strokeDasharray="2 3" dot={false} connectNulls
      legendType="none" tooltipType="none" isAnimationActive={false} />
  );
}
// An empty bucket of a measure has no value: the hover says so instead of showing 0.
const tipValue = (format) => (value, name) => [known(value) ? format(value) : "No data", name];`;

/** A change marker's label: no text on the plot, its readable names on hover and on focus. */
export const MARK_HOVER = `// A thin band over the dashed line; hovering it names the change, so no label crowds the axes.
// A keyboard reaches it too, and its focus outlines the band.
const MARK_FOCUS = ".lw-mark:focus-visible { stroke: currentColor; stroke-width: 2; outline: none; }";
const markHover = (name) => ({ viewBox }) => (
  <g>
    <style>{MARK_FOCUS}</style>
    <rect className="lw-mark" x={viewBox.x - 4} y={viewBox.y} width={8} height={viewBox.height}
      fill="transparent" tabIndex={0} role="img" aria-label={name}>
      <title>{name}</title>
    </rect>
  </g>
);`;

/** A time series of bars and lines on one axis; reads `CHART_STYLE` and `GAP_BRIDGE`. */
export const SERIES_CHART = `// series: { key, label, colour, dashed?, bars? }; format labels the axis and the tooltip.
// A point's at is its bucket's start (bucketStart), which a click hands Langy.
// legendKind names what a legend entry is ("check", "model") when it is not a plain series.
function SeriesChart({ points, series, format, domain, legendKind }) {
  const legend = series.map((item) => [item.colour, item.label, item.dashed]);
  // A click asks about the bucket under the pointer, and the series of the bar or point hit;
  // off any, the one series drawn when there is one. The legend asks about a series.
  const drawn = series.filter((item) => !item.dashed);
  let pointed = null;
  const point = (item) => () => { pointed = item.label; };
  const onClick = (state) => {
    const index = state?.activeTooltipIndex;
    const at = index == null ? undefined : points[Number(index)];
    const hit = pointed ?? (drawn.length === 1 ? drawn[0].label : null);
    pointed = null;
    if (!at) return;
    askLangy({ kind: "day", label: String(at.x), ...(at.at ? { at: at.at } : {}),
      ...(hit ? { series: hit } : {}) });
  };
  return (
    <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
      <Legend items={legend} kind={legendKind} />
      <div style={{ flex: 1, minHeight: 0 }}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={points} margin={{ top: 6, right: 4, bottom: 0, left: 0 }}
            onClick={canAskLangy() && points.length > 0 ? onClick : undefined} style={askCursor()}>
            <CartesianGrid vertical={false} stroke={C.border} />
            <XAxis dataKey="x" tick={AXIS} tickLine={false} axisLine={false} minTickGap={28}
              dy={4} />
            <YAxis tick={AXIS} tickLine={false} axisLine={false} width={48} domain={domain}
              tickFormatter={format} allowDecimals={format !== count} />
            <Tooltip contentStyle={TIP} formatter={tipValue(format)} filterNull={false} />
            {series.filter((item) => !item.bars).map(bridge)}
            {series.map((item) => item.bars ? (
              <Bar key={item.key} dataKey={item.key} name={item.label} fill={item.colour}
                radius={[2, 2, 0, 0]} isAnimationActive={false} onClick={point(item)} />
            ) : (
              <Line key={item.key} type="monotone" dataKey={item.key} name={item.label}
                stroke={item.colour} strokeWidth={2} dot={false} isAnimationActive={false}
                activeDot={{ r: 4, onClick: point(item) }}
                strokeDasharray={item.dashed ? "4 3" : undefined} />
            ))}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}`;

/** The one big figure over a panel, and the change helpers; reads `NUMBERS`. */
export const HEADLINE = `const signed = (value) => (known(value) ? (value > 0 ? "+" : "") + pct(value, 0) : GAP);
// The change from the first value to the last, as a share of the first; null when unknown.
const drift = (first, last) => (known(last) && num(first) > 0 ? (last - first) / first : null);

function Headline({ value, label }) {
  return (
    <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 8 }}>
      <span style={{ fontSize: 22, fontWeight: 600 }}>{value}</span>
      <span style={{ fontSize: 11, color: C.subtle }}>{label}</span>
    </div>
  );
}`;

const BUTTON = `const BUTTON = {
  flexShrink: 0,
  height: 28,
  padding: "0 10px",
  border: 0,
  borderRadius: 8,
  background: C.teal,
  color: "var(--chakra-colors-bg-card)",
  fontFamily: "inherit",
  fontSize: 12,
  fontWeight: 500,
  whiteSpace: "nowrap",
  cursor: "pointer",
};
const DASHED = { border: "1px dashed " + C.strong, borderRadius: 8, background: C.muted + "4d" };`;

/** Below this frame height the full empty face drops its icon. */
export const FACE_ICON_MIN_HEIGHT_PX = 220;
/** Below this frame height the empty face is one row: title, truncated line, button. */
export const FACE_FULL_MIN_HEIGHT_PX = 180;

/**
 * Plain CSS, so a face adapts live as its card is resized. Measured with the body padding:
 * the full face is 208px with a two-line line, 164px without its icon; the row is 75px.
 */
const FIT_CSS = `.lw-row { display: none; }
[data-lw-ask]:hover { background: var(--chakra-colors-bg-muted); border-radius: 4px; }
@media (max-height: ${FACE_ICON_MIN_HEIGHT_PX - 1}px) { .lw-icon { display: none !important; } }
@media (max-height: ${FACE_FULL_MIN_HEIGHT_PX - 1}px) {
  .lw-full { display: none !important; }
  .lw-row { display: flex !important; }
  .lw-setup { padding: 8px 12px !important; }
}`;

/**
 * The empty face. It asks whether the source sent data lately: if so, one quiet-period
 * line; if not, icon tile, title, one sentence and the button to the page that turns the
 * source on. A short frame gets the one-row layout instead; a strip only ever has that.
 */
function callToActionCode({ source, compact }: { source: WidgetSource; compact: boolean }) {
  const cta = CALLS_TO_ACTION[source];
  const icon = (className: string) => `<div${className}
        style={{ ...CENTRED, flexShrink: 0, width: 36, height: 36, borderRadius: 8,
        background: C.muted }}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={C.teal}
          strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          ${cta.icon}
        </svg>
      </div>`;
  const button = `<button style={BUTTON} onClick={() => LW.navigate("${cta.target}", {})}>
        ${cta.button}
      </button>`;
  const presence = `const present = LW.useChartQuery("present", {});
  if (present.isError) return <Note color={C.red}>{present.error.message}</Note>;
  if (!present.data) return <Note>Loading</Note>;
  if (present.data.length > 0) return <Note>${cta.quiet}</Note>;`;
  // The row's display comes from FIT_CSS when it stands in for the full face.
  const row = ({ fallback }: { fallback: boolean }) => `<div${fallback ? ' className="lw-row"' : ""}
      style={{ ...DASHED, ${fallback ? "" : 'display: "flex", '}alignItems: "center", gap: 12,
      padding: "12px 16px" }}>
      ${icon("")}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 600, ...CTA_CLIP }}>${cta.title}</div>
        <div style={{ fontSize: 11.5, color: C.subtle, ...CTA_CLIP }}>${cta.line}</div>
      </div>
      ${button}
    </div>`;
  const face = compact
    ? row({ fallback: false })
    : `<div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
      <div className="lw-full" style={{ ...DASHED, flex: 1, ...CENTRED, gap: 8,
        padding: "24px 20px", textAlign: "center" }}>
        ${icon(' className="lw-icon"')}
        <div style={{ fontSize: 13, fontWeight: 600 }}>${cta.title}</div>
        <div style={{ fontSize: 11.5, color: C.subtle, maxWidth: 320 }}>
          ${cta.line}
        </div>
        <div style={{ marginTop: 4 }}>
          ${button}
        </div>
      </div>
      ${row({ fallback: true })}
    </div>`;
  return `${BUTTON}
const CTA_CLIP = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };

function CallToAction() {
  ${presence}
  return (
    ${face}
  );
}`;
}

/**
 * The body frame every face sits in: the app's Inter and the height rules the empty faces
 * read. The card header draws the title and its info tip, so the body starts with the face.
 */
function panelCode(): string {
  return `const CENTRED = { display: "flex", flexDirection: "column", alignItems: "center",
  justifyContent: "center" };
const FRAME_CSS = '@import url("https://fonts.googleapis.com/css2?family=Inter:wght@400..700' +
  '&display=swap"); body { padding: 6px 8px 8px; } ' + ${JSON.stringify(FIT_CSS)} +
  ' [data-lw-ask]:focus-visible { outline: 2px solid ' + C.teal +
  '; outline-offset: 1px; border-radius: 4px; }';

function Panel({ children }) {
  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", color: C.text,
      fontFamily: "Inter, system-ui, sans-serif", fontSize: 13, lineHeight: 1.5 }}>
      <style>{FRAME_CSS}</style>
      {children}
    </div>
  );
}

function Note({ children, color = C.faint }) {
  return <div style={{ flex: 1, ...CENTRED, fontSize: 11.5, color }}>{children}</div>;
}`;
}

/** The loading and error faces, shared by every query the widget runs. */
function queryStatesCode({
  queries,
  keepsReadings,
}: {
  queries: readonly string[];
  /** Before any early return, so rows are stamped as they come in. */
  keepsReadings: boolean;
}): string {
  const calls = queries.map((name) => `  const ${name} = LW.useChartQuery("${name}", {});`);
  const pending = queries.map((name) => `!${name}.data`).join(" || ");
  const readings = keepsReadings ? `\n  [${queries.join(", ")}].forEach(keepReading);` : "";
  return `${calls.join("\n")}${readings}
  const failed = [${queries.join(", ")}].find((query) => query.isError);
  if (failed) return <Panel><Note color={C.red}>{failed.error.message}</Note></Panel>;
  if (${pending}) return <Panel><Note>Loading</Note></Panel>;`;
}

/** A widget's stored TSX, and the source its empty face checks for. */
export interface WidgetCode {
  readonly tsx: string;
  /** Absent when the query reads only trace fields its completeness report covers. */
  readonly source?: WidgetSource;
  /** What the card's info tip says; the stored code no longer draws it. */
  readonly description: string;
}

export interface WidgetCodeSpec {
  /** The one comment line at the top: what the panel shows. */
  readonly summary: string;
  /** One line on what the panel is for: the widget's description, not part of its code. */
  readonly subtitle: string;
  /**
   * The source a member connects or sets up; its empty face checks whether it ever sent data.
   * Leave it out when the frame's completeness report already says what is missing.
   */
  readonly source?: WidgetSource;
  /** Recharts components the panel imports, if it draws a chart. */
  readonly recharts?: readonly string[];
  /** Helper snippets from this file, in the order the widget reads them. */
  readonly parts: readonly string[];
  /** The widget's own components, after the helpers. */
  readonly components?: string;
  readonly queries: readonly string[];
  /** The rest of `Widget()` after its loading and error faces. */
  readonly body: string;
  /** Draws the not-connected face as one row, for a panel only a strip tall. */
  readonly compactCallToAction?: boolean;
}

/**
 * Asking Langy about a mark (dashboards-v2 AC124, AC245): a bar, row, point or legend entry the
 * reader clicks, and the problem signal (AC244). Only while the host takes asks is a mark a
 * named, focusable button with a pointer.
 */
export const ASK_CODE = `const canAskLangy = () => LW.dashboardContext?.canAskLangy === true;
const askLangy = (subject) => { if (canAskLangy()) LW.askLangy(subject); };
// Whether the problem this widget watches for is on the card now; only a change is sent.
let problemSignalled = false;
const signalProblem = (problem) => {
  problemSignalled = true;
  LW.signal?.({ problem: problem === true });
};
const askCursor = () => (canAskLangy() ? { cursor: "pointer" } : {});
function askable(subject) {
  if (!canAskLangy()) return {};
  const name = "Ask Langy about " + subject.label;
  return { role: "button", tabIndex: 0, "aria-label": name, title: name, "data-lw-ask": "",
    onClick: () => askLangy(subject),
    onKeyDown: (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      askLangy(subject);
    } };
}`;

/** The chart kit helpers a widget may call; each is imported only by the code that calls it. */
const CHART_KIT_HELPERS = ["isLowerBound", "mergeBuckets"] as const;

function importsOf({ recharts, code }: { recharts?: readonly string[]; code: string }): string {
  const charts = CHART_KIT_HELPERS.filter((name) => code.includes(`${name}(`));
  return [
    ...(recharts ? [`import { ${recharts.join(", ")} } from "recharts";`] : []),
    ...(charts.length > 0 ? [`import { ${charts.join(", ")} } from "@langwatch/charts";`] : []),
  ]
    .map((line) => `${line}\n`)
    .join("");
}

/**
 * `Widget()` itself. A body that signals a problem runs as one call, so a draw that returns
 * before its own `signalProblem` (an empty period, say) clears the problem the last draw showed.
 */
function widgetFunction({
  queries,
  body,
  keepsReadings,
}: {
  queries: readonly string[];
  body: string;
  keepsReadings: boolean;
}): string {
  const states = queryStatesCode({ queries, keepsReadings });
  if (!/\bsignalProblem\(/.test(body)) {
    return `export default function Widget() {\n${states}\n${body}\n}`;
  }
  return `export default function Widget() {
${states}
  problemSignalled = false;
  const drawn = (() => {
${body}
  })();
  if (!problemSignalled) signalProblem(false);
  return drawn;
}`;
}

/** One widget's stored TSX, put together from its spec. */
export function widgetCode({
  summary,
  subtitle,
  source,
  recharts,
  parts,
  components,
  queries,
  body,
  compactCallToAction = false,
}: WidgetCodeSpec): WidgetCode {
  const asks = [...parts, components ?? "", body].some((text) =>
    /\b(ask(able|Cursor|Langy)|signalProblem)\(/.test(text),
  );
  const sections = [
    PALETTE,
    ...(asks ? [ASK_CODE] : []),
    ...parts,
    panelCode(),
    ...(source ? [callToActionCode({ source, compact: compactCallToAction })] : []),
    ...(components ? [components] : []),
    widgetFunction({ queries, body, keepsReadings: parts.includes(BUCKETS) }),
  ];
  const code = sections.join("\n\n");
  const imports = importsOf({ recharts, code });
  const tsx = `// ${summary}\n${imports}${imports ? "\n" : ""}${code}\n`;
  return { tsx, ...(source ? { source } : {}), description: subtitle };
}
