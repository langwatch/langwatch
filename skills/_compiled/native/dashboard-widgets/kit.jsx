/* oxlint-disable no-unused-vars -- a prelude pasted above each widget, which uses what it needs */
import {
  ResponsiveContainer,
  LineChart,
  Line,
  ReferenceLine,
  XAxis,
  YAxis,
  Tooltip,
} from "recharts";
// Widget kit: paste it whole at the top of each widget file until widgets can share code.
// Grey by default, one accent (also "watch"), red for "act"; a status always has a word.
const C = (n) => `var(--chakra-colors-${n})`;
const INK = C("fg");
const GREY = C("fg-subtle");
const RULE = C("border-muted");
const ACCENT = C("chart-1");
const RED = C("fg-error");
const SERIES = [C("chart-1"), C("chart-2"), C("chart-3"), C("chart-4"), C("chart-5")];
const STATUS = {
  ok: { color: GREY, icon: "●" },
  watch: { color: ACCENT, icon: "▲" },
  act: { color: RED, icon: "■" },
};

const num = (v) =>
  v === null || v === undefined || v === "" || Number.isNaN(Number(v)) ? null : Number(v);
const fmt = (v) => (v == null ? "–" : Math.round(v).toLocaleString());
const pct = (v) => (v == null ? "–" : `${v < 10 ? v.toFixed(1) : Math.round(v)}%`);

/**
 * A sum as text, "830+" when `query.completeness` says rows or prices are missing for `field`.
 * Never for a rate or an average. A sum that prints as 0 says what is missing, never "0+".
 */
function total({ value, query, field, format = fmt }) {
  const text = format(value);
  if (value == null || !field) return text;
  // The frame serves `@langwatch/charts` as the global LWCharts.
  if (!LWCharts.isLowerBound({ completeness: query?.completeness, field })) return text;
  if (text !== format(0)) return `${text}+`;
  const isUnpriced = /cost/i.test(field) && query.completeness.unpriced?.count > 0;
  return `${text}, ${isUnpriced ? "some requests not priced" : "some data still missing"}`;
}

/** "ok", "watch" or "act" against two thresholds; `higherIsWorse: false` when a drop is bad. */
function statusOf({ value, watch, act, higherIsWorse = true }) {
  const past = (limit) => (higherIsWorse ? value >= limit : value <= limit);
  if (value === null) return "ok";
  if (past(act)) return "act";
  if (past(watch)) return "watch";
  return "ok";
}

/**
 * One comparison line: "Up 12% from 1,075 last period", or "1.9% → 2.4%" with `format: pct`.
 * Pass both `queries`: while either is partial, a change could be only the missing data.
 */
function versus({ now, before, label = "last period", format = fmt, queries = [] }) {
  if (queries.some((q) => q.completeness?.state === "partial")) return "Some data still missing";
  if (before == null) return `No data ${label} to compare with`;
  if (now == null) return `No data this period (${format(before)} ${label})`;
  if (now === before) return `Same as ${label} (${format(before)})`;
  if (format === pct) return `${pct(before)} → ${pct(now)}`;
  const word = now > before ? "Up" : "Down";
  const change = before === 0 ? "" : ` ${Math.round((100 * Math.abs(now - before)) / before)}%`;
  return `${word}${change} from ${format(before)} ${label}`;
}

/** The board's own period as the epoch-ms range LW.navigate("traces", ...) reads. */
const boardWindow = () => ({
  startDate: LW.dashboardContext.timeWindow.start,
  endDate: Math.min(LW.dashboardContext.timeWindow.end, Date.now()),
});
const go = (target, params) => () => LW.navigate(target, params || {});
const toTraces = (filters) => go("traces", { ...boardWindow(), ...filters });

const Root = ({ children, style }) => (
  <div
    style={{
      height: "100%",
      display: "flex",
      flexDirection: "column",
      gap: 4,
      color: INK,
      fontSize: 12,
      fontVariantNumeric: "tabular-nums",
      ...style,
    }}
  >
    {children}
  </div>
);
const Note = ({ children, color = GREY }) => (
  <div style={{ fontSize: 11, color, lineHeight: 1.35 }}>{children}</div>
);
const BUTTON_RESET = {
  background: "none",
  border: "none",
  padding: 0,
  margin: 0,
  font: "inherit",
  color: "inherit",
  textAlign: "inherit",
  cursor: "pointer",
};
/** A button when there is somewhere to go, plain text otherwise. */
const Open = ({ onOpen, title, style, children }) =>
  onOpen ? (
    <button type="button" title={title} onClick={onOpen} style={{ ...BUTTON_RESET, ...style }}>
      {children}
    </button>
  ) : (
    <div style={style}>{children}</div>
  );

/**
 * Null once every query answered, else `{ face }` to return. The frame draws the first load and
 * failures, so `face` is null then; its skeleton goes at the first answer, so later ones say so.
 */
function gate(...queries) {
  if (queries.every((q) => q.data !== null)) return null;
  LW.signal?.({ problem: false });
  const isFrameDrawing = queries.some((q) => q.isError) || queries.every((q) => q.data === null);
  const loading = (
    <Root>
      <Note>Loading…</Note>
    </Root>
  );
  return { face: isFrameDrawing ? null : loading };
}

/** Rows arrived but give no ratio: say why, e.g. "No evaluation gave a verdict". */
const empty = (why) => {
  LW.signal?.({ problem: false });
  return (
    <Root>
      <Note>{why}</Note>
    </Root>
  );
};

/** A top-row tile: headline, status word, comparison, optional sparkline; signals a problem. */
function StatusTile({
  status = "ok",
  headline,
  word,
  detail,
  comparison,
  spark,
  onOpen,
  openTitle,
}) {
  const s = STATUS[status];
  LW.signal?.({ problem: status !== "ok" });
  return (
    <Root style={spark ? undefined : { justifyContent: "center" }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <Open
          onOpen={onOpen}
          title={openTitle}
          style={{
            fontSize: 30,
            fontWeight: 600,
            lineHeight: 1.1,
            color: status === "ok" ? INK : s.color,
          }}
        >
          {headline}
        </Open>
        <span style={{ fontSize: 12, fontWeight: 600, color: s.color }}>
          {s.icon} {word}
        </span>
      </div>
      {detail ? <div style={{ fontSize: 12, lineHeight: 1.35 }}>{detail}</div> : null}
      <Note>{comparison}</Note>
      {spark ? <div style={{ flex: 1, minHeight: 28 }}>{spark}</div> : null}
    </Root>
  );
}

/** Thin grey trend lines on a bare axis; a dashed line marks the baseline, target or limit. */
function Spark({ data, series, refY, refLabel, domain, xKey = "label" }) {
  const label = refLabel
    ? { value: refLabel, position: "insideTopLeft", fontSize: 9, fill: GREY }
    : undefined;
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={data} margin={{ top: 8, right: 4, bottom: 2, left: 4 }}>
        <XAxis
          dataKey={xKey}
          tick={{ fontSize: 10, fill: GREY }}
          tickLine={false}
          axisLine={false}
          minTickGap={24}
          interval="preserveStartEnd"
        />
        <YAxis hide domain={domain || [0, "auto"]} />
        <Tooltip
          contentStyle={{
            background: C("bg-card"),
            border: `1px solid ${C("border-card")}`,
            fontSize: 11,
          }}
          labelFormatter={(l) => (l === null || l === undefined ? "" : String(l))}
          formatter={(v, name) => [v === null ? "–" : v, name]}
        />
        {refY === null || refY === undefined ? null : (
          <ReferenceLine y={refY} stroke={GREY} strokeDasharray="3 3" label={label} />
        )}
        {series.map((s) => (
          <Line
            key={s.key}
            name={s.name || s.key}
            dataKey={s.key}
            type="linear"
            stroke={s.color || GREY}
            strokeWidth={1.5}
            dot={false}
            isAnimationActive={false}
          />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}

/** One bar of HBars: the value from zero, a dark tick at the previous period, a note. */
function HBar({ name, value, text, format, prev, max, note, onOpen, title }) {
  return (
    <Open
      onOpen={onOpen}
      title={title}
      style={{
        display: "grid",
        gridTemplateColumns: "minmax(72px, 32%) 1fr auto",
        alignItems: "center",
        gap: 6,
      }}
    >
      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {name}
      </span>
      <div style={{ position: "relative", height: 12 }}>
        <div
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: 0,
            width: `${(100 * value) / max}%`,
            background: GREY,
            opacity: 0.45,
            borderRadius: 2,
          }}
        />
        {prev === null || prev === undefined ? null : (
          <div
            title={`Previous period: ${format(prev)}`}
            style={{
              position: "absolute",
              top: -2,
              bottom: -2,
              left: `calc(${(100 * prev) / max}% - 1px)`,
              width: 2,
              background: INK,
            }}
          />
        )}
      </div>
      <span style={{ whiteSpace: "nowrap", textAlign: "right" }}>
        {text}
        {note ? (
          <span style={{ marginLeft: 6, color: note.color || GREY }}>{note.text}</span>
        ) : null}
      </span>
    </Open>
  );
}

/**
 * Sorted horizontal bars from zero, labelled directly, at most 5 rows plus "other".
 * `prev(row)` draws the previous-period tick, `note(row)` a `{ text, color }` on the right,
 * `onOpen(row)` the click handler. `query`, `field` and `format` go to `total`.
 */
function HBars({ rows, label, value, query, field, format = fmt, prev, note, onOpen, openTitle }) {
  const prevOf = (r) => (prev ? prev(r) : null);
  const max = Math.max(0, ...rows.map((r) => Math.max(value(r), prevOf(r) ?? 0))) || 1;
  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        overflow: "auto",
        display: "flex",
        flexDirection: "column",
        gap: 3,
      }}
    >
      {rows.map((r) => (
        <HBar
          key={label(r)}
          name={label(r)}
          value={value(r)}
          text={total({ value: value(r), query, field, format })}
          format={format}
          prev={prevOf(r)}
          max={max}
          note={note ? note(r) : null}
          onOpen={onOpen ? onOpen(r) : undefined}
          title={openTitle}
        />
      ))}
    </div>
  );
}
