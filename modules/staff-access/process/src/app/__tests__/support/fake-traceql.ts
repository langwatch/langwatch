/**
 * Reads and evaluates the TraceQL staff access sends, as Tempo 2.10 does. It shares no code with
 * the module, and the Tempo parity test holds it to a real Tempo's answers.
 */
export type TraceQlSpan = Readonly<{
  traceId: string;
  spanId: string;
  name: string;
  service: string;
  startMs: number;
  durationMs?: number;
  parentId?: string;
  status?: "ok" | "error";
  attributes?: Readonly<Record<string, Stored>>;
  resource?: Readonly<Record<string, Stored>>;
}>;
/** A list is how OTLP writes several values under one name. */
export type Stored = string | number | boolean | readonly string[];
type Value = string | number | boolean | undefined;
type Test = (span: TraceQlSpan) => boolean;
/** One trace's spans, and the subset an expression is asked about. */
type Scope = Readonly<{ trace: readonly TraceQlSpan[]; spans: readonly TraceQlSpan[] }>;
type Spanset = (scope: Scope) => TraceQlSpan[];
type Group = readonly TraceQlSpan[];
type Stage = (input: { trace: readonly TraceQlSpan[]; groups: readonly Group[] }) => Group[];
type Metric = Readonly<{ name: string; field: string; quantiles: number[]; by: string[] }>;
type Limit = Readonly<{ name: string; count: number }>;

export type TraceQlProgram = Readonly<{
  groupsOf: (trace: readonly TraceQlSpan[]) => Group[];
  selected: string[];
  metric: Metric | undefined;
  limits: Limit[];
}>;

const TOKENS =
  /"(?:\\.|[^"\\])*"|&>>|&<<|!>>|!<<|&&|\|\||>>|<<|=~|!~|!=|>=|<=|&>|&<|&~|!>|!<|[={}(),|<>~]|[\w.:µ]+/g;
const STRUCTURAL = new Set(">> << > < ~ !>> !<< !> !< !~ &>> &<< &> &< &~".split(" "));

/** Each selector's text, read by braces outside strings. */
export function selectorsOf(query: string): string[] {
  const tokens: string[] = query.match(TOKENS) ?? [];
  const opened = tokens.flatMap((token, at) => (token === "{" ? [at] : []));
  return opened.map((at) => tokens.slice(at + 1, tokens.indexOf("}", at)).join(" "));
}

type Reader = ReturnType<typeof readerOf>;

function readerOf(query: string) {
  const tokens: string[] = query.match(TOKENS) ?? [];
  let at = 0;
  const peek = () => tokens[at];
  const take = () => tokens[at++] ?? "";
  const expect = (token: string) => {
    if (take() !== token) throw new Error(`${token} was expected in ${query}`);
  };
  const listed = (): string[] => {
    const names: string[] = [];
    expect("(");
    while (peek() !== ")") {
      const name = take();
      if (name !== ",") names.push(name);
    }
    expect(")");
    return names;
  };
  return { peek, take, expect, listed };
}

/** Reads selectors and what joins them. */
function spansetsOf({ peek, take, expect }: Reader): () => Spanset {
  /** `&&` and `||` bind equally, left to right, in conditions and between selectors alike. */
  const joined = <Item>(one: () => Item, join: (left: Item, sign: string, right: Item) => Item) => {
    let left = one();
    while (peek() === "&&" || peek() === "||") left = join(left, take(), one());
    return left;
  };
  const condition = (): Test =>
    joined<Test>(comparison, (left, sign, right) =>
      sign === "&&" ? (span) => left(span) && right(span) : (span) => left(span) || right(span),
    );
  const comparison = (): Test => {
    const token = take();
    if (token === "(") {
      const inner = condition();
      expect(")");
      return inner;
    }
    if (token === "true" || token === "false") return () => token === "true";
    const operator = take();
    const literal = take();
    return (span) => isCompared({ span, field: token, operator, literal });
  };
  const primary = (): Spanset => {
    if (peek() === "(") {
      take();
      const inner = spansets();
      expect(")");
      return inner;
    }
    expect("{");
    const test: Test = peek() === "}" ? () => true : condition();
    expect("}");
    return ({ spans }) => spans.filter(test);
  };
  const structural = (): Spanset => {
    let left = primary();
    while (STRUCTURAL.has(peek() ?? "")) {
      const operator = take();
      const [before, after] = [left, primary()];
      left = (scope) =>
        related({ operator, left: before(scope), right: after(scope), trace: scope.trace });
    }
    return left;
  };
  const spansets = (): Spanset =>
    joined<Spanset>(structural, (left, sign, right) => (scope) => {
      const [a, b] = [left(scope), right(scope)];
      const isBothNeeded = sign === "&&" && (a.length === 0 || b.length === 0);
      return isBothNeeded ? [] : [...new Set([...a, ...b])];
    });
  return spansets;
}

export function traceQlProgramOf(query: string): TraceQlProgram {
  const reader = readerOf(query);
  const { peek, take, expect, listed } = reader;
  const spansets = spansetsOf(reader);
  const first = spansets();
  const stages: Stage[] = [];
  const selected: string[] = [];
  const limits: Limit[] = [];
  let metric: Metric | undefined;
  while (peek() !== undefined) {
    expect("|");
    if (peek() === "{" || peek() === "(") {
      const filter = spansets();
      stages.push(({ trace, groups }) => groups.map((spans) => filter({ trace, spans })));
      continue;
    }
    const name = take();
    const args = listed();
    const [field = ""] = args;
    if (name === "select")
      selected.push(...[...new Set(args)].filter((arg) => !selected.includes(arg)));
    else if (name === "by") stages.push(({ groups }) => groups.flatMap(splitBy(field)));
    else if (name === "coalesce") {
      stages.push(({ groups }) => [[...new Set(groups.flat())]]);
    } else if (name === "topk" || name === "bottomk") limits.push({ name, count: Number(field) });
    else if (![undefined, "|", "by"].includes(peek())) {
      const [operator, literal] = [take(), take()];
      stages.push(({ groups }) =>
        groups.filter((spans) =>
          compares({ stored: aggregateOf({ name, field, spans }), operator, literal }),
        ),
      );
    } else {
      const by = peek() === "by" ? (take(), listed()) : [];
      metric = { name, field, quantiles: args.slice(1).map(Number), by };
    }
  }
  return {
    groupsOf: (trace) =>
      stages
        .reduce<readonly Group[]>(
          (groups, stage) => stage({ trace, groups }).filter((spans) => spans.length > 0),
          [first({ trace, spans: trace })].filter((spans) => spans.length > 0),
        )
        .map((spans) => [...spans]),
    selected,
    metric,
    limits,
  };
}

function splitBy(field: string) {
  return (spans: Group): Group[] => groupedBy(spans, (span) => String(valueOf({ span, field })));
}

export function groupedBy<Item>(items: readonly Item[], keyOf: (item: Item) => string): Item[][] {
  const groups = new Map<string, Item[]>();
  for (const item of items) groups.set(keyOf(item), [...(groups.get(keyOf(item)) ?? []), item]);
  return [...groups.values()];
}

/** The right side's spans that stand in the relation to one of the left, or to none (`!`). */
function related({
  operator,
  left,
  right,
  trace,
}: {
  operator: string;
  left: readonly TraceQlSpan[];
  right: readonly TraceQlSpan[];
  trace: readonly TraceQlSpan[];
}): TraceQlSpan[] {
  const relation = operator.replace(/^[!&]/, "");
  const byId = new Map(trace.map((span) => [span.spanId, span]));
  const ancestorsOf = (span: TraceQlSpan): TraceQlSpan[] => {
    const parent = byId.get(span.parentId ?? "");
    return parent ? [parent, ...ancestorsOf(parent)] : [];
  };
  const holds = (a: TraceQlSpan, b: TraceQlSpan): boolean => {
    if (relation === ">>") return ancestorsOf(b).includes(a);
    if (relation === "<<") return ancestorsOf(a).includes(b);
    if (relation === ">") return b.parentId !== undefined && b.parentId === a.spanId;
    if (relation === "<") return a.parentId !== undefined && a.parentId === b.spanId;
    return a !== b && a.parentId !== undefined && a.parentId === b.parentId;
  };
  if (operator.startsWith("!")) return right.filter((b) => !left.some((a) => holds(a, b)));
  const found = right.filter((b) => left.some((a) => holds(a, b)));
  if (!operator.startsWith("&")) return found;
  const sources = left.filter((a) => right.some((b) => holds(a, b)));
  return [...new Set([...sources, ...found])];
}

/** Durations are in nanoseconds. */
export function valueOf({ span, field }: { span: TraceQlSpan; field: string }): Value {
  if (field === "name") return span.name;
  if (field === "status") return span.status ?? "unset";
  if (field === "duration") return Math.round((span.durationMs ?? 5) * 1_000_000);
  if (field === "resource.service.name") return span.service;
  if (field === "trace:id") return span.traceId;
  if (field === "span:id") return span.spanId;
  if (field === "span:parentID") return span.parentId ?? "0000000000000000";
  const stored = storedOf({ span, field });
  return typeof stored === "object" ? undefined : stored;
}

/** An attribute as it was written, a list included. */
export function storedOf({
  span,
  field,
}: {
  span: TraceQlSpan;
  field: string;
}): Stored | undefined {
  if (field.startsWith("resource.")) return span.resource?.[field.slice("resource.".length)];
  const key = field.replace(/^(?:span)?\./, "");
  return span.attributes?.[key];
}

/** A list is compared value by value, and any of them decides, `!=` included. */
function isCompared({
  span,
  field,
  operator,
  literal,
}: {
  span: TraceQlSpan;
  field: string;
  operator: string;
  literal: string;
}): boolean {
  const list = storedOf({ span, field });
  if (typeof list === "object") {
    const isNil = literal === "nil";
    return isNil
      ? operator === "!="
      : list.some((stored) => compares({ stored, operator, literal }));
  }
  return compares({ stored: valueOf({ span, field }), operator, literal });
}

function compares({
  stored,
  operator,
  literal,
}: {
  stored: Value;
  operator: string;
  literal: string;
}): boolean {
  if (literal === "nil") return (operator === "=") === (stored === undefined);
  if (stored === undefined) return false;
  const wanted = literal.startsWith('"') ? (JSON.parse(literal) as string) : literal;
  if (operator === "=~") return new RegExp(`^(?:${wanted})$`).test(String(stored));
  if (operator === "!~") return !new RegExp(`^(?:${wanted})$`).test(String(stored));
  if (typeof stored !== "number" || literal.startsWith('"')) {
    const isSameType = typeof stored === "string";
    return isSameType && (operator === "=" ? stored === wanted : stored !== wanted);
  }
  const number = numberOf(literal);
  const decided: Readonly<Record<string, boolean>> = {
    "=": stored === number,
    "!=": stored !== number,
    ">": stored > number,
    "<": stored < number,
    ">=": stored >= number,
    "<=": stored <= number,
  };
  return decided[operator] ?? false;
}

const NANOS: Readonly<Record<string, number>> = {
  ns: 1,
  us: 1e3,
  µs: 1e3,
  ms: 1e6,
  s: 1e9,
  m: 6e10,
  h: 3.6e12,
};

function numberOf(literal: string): number {
  const parts = [...literal.matchAll(/([\d.]+)(ns|us|µs|ms|s|m|h)/g)];
  if (parts.length === 0) return Number(literal);
  return parts.reduce((sum, [, n, unit]) => sum + Number(n) * (NANOS[unit ?? ""] ?? 1), 0);
}

function aggregateOf({
  name,
  field,
  spans,
}: {
  name: string;
  field: string;
  spans: Group;
}): number | undefined {
  if (name === "count") return spans.length;
  const values = spans.flatMap((span) => {
    const value = valueOf({ span, field });
    return typeof value === "number" ? [value] : [];
  });
  if (values.length === 0) return undefined;
  const sum = values.reduce((total, value) => total + value, 0);
  if (name === "max") return Math.max(...values);
  if (name === "min") return Math.min(...values);
  return name === "avg" ? sum / values.length : sum;
}

export type FakeSeries = { labels: Record<string, Value>; points: Map<number, number> };

/** A metrics query's series; a point covers the step that ends at its time. */
export function seriesOf({
  program,
  traces,
  stepSeconds,
}: {
  program: TraceQlProgram;
  traces: readonly (readonly TraceQlSpan[])[];
  stepSeconds: number;
}): FakeSeries[] {
  const { metric } = program;
  if (!metric) return [];
  const spans = traces.flatMap((trace) => program.groupsOf(trace).flat());
  const grouped = groupedBy(spans, (span) =>
    JSON.stringify(metric.by.map((field) => plainOf({ span, field }) ?? null)),
  );
  const series = grouped.flatMap((group) => {
    const [span] = group;
    const labels = Object.fromEntries(
      metric.by.map((field) => [field, span ? plainOf({ span, field }) : undefined]),
    );
    return metricSeriesOf({ metric, group, labels, stepSeconds });
  });
  return program.limits.reduce(limitedBy, series);
}

/** A value as a search or a label writes it: a list of one as plain text. */
export function plainOf({ span, field }: { span: TraceQlSpan; field: string }): Value {
  const stored = storedOf({ span, field });
  if (typeof stored !== "object") return valueOf({ span, field });
  return stored.length === 1 ? stored[0] : undefined;
}

function metricSeriesOf({
  metric,
  group,
  labels,
  stepSeconds,
}: {
  metric: Metric;
  group: Group;
  labels: Record<string, Value>;
  stepSeconds: number;
}): FakeSeries[] {
  const stepMs = stepSeconds * 1_000;
  const isTimed = metric.field === "duration";
  const binned = new Map<number, number[]>();
  for (const span of group) {
    const value = metric.field === "" ? 1 : valueOf({ span, field: metric.field });
    if (typeof value !== "number") continue;
    const bin = Math.ceil(span.startMs / stepMs) * stepMs;
    binned.set(bin, [...(binned.get(bin) ?? []), isTimed ? value / 1e9 : value]);
  }
  const seriesWith = (extra: Record<string, Value>, read: (values: number[]) => number) => ({
    labels: { ...labels, ...extra },
    points: new Map([...binned].map(([bin, values]) => [bin, read(values)] as const)),
  });
  if (metric.name === "quantile_over_time") {
    return metric.quantiles.map((p) => seriesWith({ p }, (values) => quantileOf({ p, values })));
  }
  if (metric.name === "histogram_over_time") {
    const buckets = new Set([...binned.values()].flat().map(bucketOf));
    return [...buckets].map((bucket) =>
      seriesWith(
        { __bucket: bucket },
        (values) => values.filter((value) => bucketOf(value) === bucket).length,
      ),
    );
  }
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const reads: Readonly<Record<string, (values: number[]) => number>> = {
    rate: (values) => values.length / stepSeconds,
    count_over_time: (values) => values.length,
    sum_over_time: sum,
    avg_over_time: (values) => sum(values) / values.length,
    min_over_time: (values) => Math.min(...values),
    max_over_time: (values) => Math.max(...values),
  };
  const read = reads[metric.name];
  return read && binned.size > 0 ? [seriesWith({}, read)] : [];
}

/** Tempo keeps a power of two of nanoseconds per bucket, and answers seconds. */
const bucketOf = (seconds: number): number => 2 ** Math.ceil(Math.log2(seconds * 1e9)) / 1e9;

function quantileOf({ p, values }: { p: number; values: readonly number[] }): number {
  const wanted = Math.max(1, Math.ceil(p * values.length));
  const buckets = groupedBy(
    values.toSorted((a, b) => a - b),
    (value) => String(bucketOf(value)),
  );
  let before = 0;
  let bottom: number | undefined;
  for (const bucket of buckets) {
    const top = bucketOf(bucket[0] ?? 0);
    if (before + bucket.length >= wanted) {
      // From the top of the bucket below that holds any, not from half of this one.
      const from = bottom ?? top / 2;
      return from * (top / from) ** ((wanted - before) / bucket.length);
    }
    bottom = top;
    before += bucket.length;
  }
  return 0;
}

/** Each point keeps only the highest or lowest series; as in Tempo, a step without one is zero. */
function limitedBy(series: FakeSeries[], { name, count }: Limit): FakeSeries[] {
  const times = new Set(series.flatMap(({ points }) => [...points.keys()]));
  const kept = new Map(series.map((one) => [one, new Map<number, number>()]));
  const at = (one: FakeSeries, time: number) => one.points.get(time) ?? 0;
  for (const time of times) {
    const sign = name === "topk" ? -1 : 1;
    const ranked = series.toSorted((a, b) => sign * (at(a, time) - at(b, time)));
    for (const one of ranked.slice(0, count)) {
      if (one.points.has(time)) kept.get(one)?.set(time, at(one, time));
    }
  }
  return series
    .map((one) => ({ labels: one.labels, points: kept.get(one) ?? new Map<number, number>() }))
    .filter(({ points }) => points.size > 0);
}
