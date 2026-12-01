/**
 * Tempo's HTTP query API over a real socket, holding spans in memory. It evaluates the TraceQL
 * it receives with its own small reader, so a query that forgot a condition answers too much.
 */
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export type StoredSpan = Readonly<{
  traceId: string;
  spanId: string;
  name: string;
  service: string;
  startMs: number;
  durationMs?: number;
  parentId?: string;
  status?: "ok" | "error";
  statusMessage?: string;
  attributes?: Readonly<Record<string, string | number | boolean>>;
  events?: readonly Readonly<{ name: string; attributes: Readonly<Record<string, string>> }>[];
}>;

type Answering = (response: ServerResponse) => void;

export class FakeTempo {
  readonly asked: URL[] = [];
  readonly spans: StoredSpan[] = [];
  /** Answers instead of the spans, to play a store that fails. */
  answering: Answering | undefined;
  series: unknown[] = [];
  tags: { name: string; tags: string[] }[] = [];
  readonly #server: Server;

  private constructor() {
    this.#server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://tempo.test");
      this.asked.push(url);
      if (this.answering) return this.answering(response);
      return this.answer(url, response);
    });
  }

  static async start(): Promise<FakeTempo> {
    const fake = new FakeTempo();
    await new Promise<void>((listening) => fake.#server.listen(0, "127.0.0.1", listening));
    return fake;
  }

  get endpoint(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  stop(): Promise<void> {
    this.#server.closeAllConnections();
    return new Promise((stopped) => this.#server.close(() => stopped()));
  }

  private answer(url: URL, response: ServerResponse): void {
    const traceId = /^\/api\/v2\/traces\/([0-9a-f]+)$/.exec(url.pathname)?.[1];
    if (traceId !== undefined) return this.answerTrace(traceId, response);
    if (url.pathname === "/api/search") return this.answerSearch(url, response);
    if (url.pathname === "/api/metrics/query_range") return json(response, { series: this.series });
    if (url.pathname === "/api/v2/search/tags") return json(response, { scopes: this.tags });
    response.writeHead(404).end();
  }

  private answerSearch(url: URL, response: ServerResponse): void {
    const query = url.searchParams.get("q") ?? "";
    const spansPerTrace = Number(url.searchParams.get("spss"));
    const matched = this.spans.filter((span) => matchesTraceQl({ query, span }));
    const byTrace = groupedBy(matched, (span) => span.traceId);
    const traces = [...byTrace].slice(0, Number(url.searchParams.get("limit")));
    json(response, {
      traces: traces.map(([traceID, spans]) => ({
        traceID,
        rootServiceName: "root of another organization",
        rootTraceName: "GET /globex-secret",
        spanSets: [
          {
            matched: spans.length,
            spans: spans.slice(0, spansPerTrace).map((span) => ({
              spanID: span.spanId,
              name: span.name,
              startTimeUnixNano: nanosOf(span.startMs),
              durationNanos: nanosOf(span.durationMs ?? 5),
              attributes: keyValuesOf({
                ...span.attributes,
                "service.name": span.service,
                status: span.status ?? "unset",
              }),
            })),
          },
        ],
      })),
      metrics: { inspectedBytes: "1" },
    });
  }

  private answerTrace(traceId: string, response: ServerResponse): void {
    const spans = this.spans.filter((span) => span.traceId === traceId);
    const byService = groupedBy(spans, (span) => span.service);
    json(response, {
      trace: {
        resourceSpans: [...byService].map(([service, own]) => ({
          resource: { attributes: keyValuesOf({ "service.name": service }) },
          scopeSpans: [{ spans: own.map(otlpSpanOf) }],
        })),
      },
    });
  }
}

function groupedBy(spans: readonly StoredSpan[], keyOf: (span: StoredSpan) => string) {
  const groups = new Map<string, StoredSpan[]>();
  for (const span of spans) {
    const key = keyOf(span);
    groups.set(key, [...(groups.get(key) ?? []), span]);
  }
  return groups;
}

/** Ids as Tempo's JSON writes them: base64. */
const base64Of = (hex: string) => Buffer.from(hex, "hex").toString("base64");
const nanosOf = (ms: number) => `${Math.round(ms * 1000)}000`;

function otlpSpanOf(span: StoredSpan) {
  return {
    traceId: base64Of(span.traceId),
    spanId: base64Of(span.spanId),
    ...(span.parentId ? { parentSpanId: base64Of(span.parentId) } : {}),
    name: span.name,
    startTimeUnixNano: nanosOf(span.startMs),
    endTimeUnixNano: nanosOf(span.startMs + (span.durationMs ?? 5)),
    attributes: keyValuesOf(span.attributes ?? {}),
    status: {
      ...(span.status ? { code: `STATUS_CODE_${span.status.toUpperCase()}` } : {}),
      ...(span.statusMessage ? { message: span.statusMessage } : {}),
    },
    events: (span.events ?? []).map((event) => ({
      name: event.name,
      attributes: keyValuesOf(event.attributes),
    })),
  };
}

function keyValuesOf(attributes: Readonly<Record<string, string | number | boolean>>) {
  return Object.entries(attributes).map(([key, value]) => ({ key, value: anyValueOf(value) }));
}

function anyValueOf(value: string | number | boolean) {
  if (typeof value === "number") return { intValue: String(value) };
  return typeof value === "boolean" ? { boolValue: value } : { stringValue: value };
}

function json(response: ServerResponse, body: unknown): void {
  response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
}

/** Whether any selector of the query holds for the span; what joins selectors is not read. */
export function matchesTraceQl({ query, span }: { query: string; span: StoredSpan }): boolean {
  return selectorsOf(query).some((selector) => conditionHolds({ selector, span }));
}

/** Each selector's text, read by braces outside strings. */
export function selectorsOf(query: string): string[] {
  const selectors: string[] = [];
  let opened = -1;
  let isString = false;
  for (let at = 0; at < query.length; at += 1) {
    const char = query.charAt(at);
    if (isString) {
      if (char === "\\") at += 1;
      else if (char === '"') isString = false;
    } else if (char === '"') isString = true;
    else if (char === "{") opened = at;
    else if (char === "}") selectors.push(query.slice(opened + 1, at).trim());
  }
  return selectors;
}

function conditionHolds({ selector, span }: { selector: string; span: StoredSpan }): boolean {
  const tokens = selector.match(/"(?:\\.|[^"\\])*"|&&|\|\||[=!<>]=|[=!]~|[=<>()!]|[\w.:µ]+/g) ?? [];
  let at = 0;
  const take = () => tokens[at++] ?? "";
  const any = (): boolean => {
    let holds = every();
    while (tokens[at] === "||") {
      take();
      const next = every();
      holds ||= next;
    }
    return holds;
  };
  const every = (): boolean => {
    let holds = one();
    while (tokens[at] === "&&") {
      take();
      const next = one();
      holds &&= next;
    }
    return holds;
  };
  const one = (): boolean => {
    const token = take();
    if (token === "!") return !one();
    if (token === "(") {
      const holds = any();
      take();
      return holds;
    }
    if (token === "true" || token === "false") return token === "true";
    return compares({ stored: storedOf({ span, field: token }), operator: take(), text: take() });
  };
  return tokens.length === 0 || any();
}

function storedOf({ span, field }: { span: StoredSpan; field: string }) {
  if (field === "name") return span.name;
  if (field === "status") return span.status ?? "unset";
  if (field === "duration") return span.durationMs ?? 5;
  if (field === "resource.service.name") return span.service;
  return span.attributes?.[field.replace(/^span\./, "")];
}

function compares({
  stored,
  operator,
  text,
}: {
  stored: string | number | boolean | undefined;
  operator: string;
  text: string;
}): boolean {
  if (stored === undefined) return text === "nil" && operator === "=";
  if (text === "nil") return operator === "!=";
  const wanted = text.startsWith('"') ? (JSON.parse(text) as string) : text;
  if (operator === "=") return String(stored) === wanted;
  if (operator === "!=") return String(stored) !== wanted;
  if (operator === "=~") return new RegExp(`^(?:${wanted})$`).test(String(stored));
  const number = Number.parseFloat(wanted);
  return operator === ">" ? Number(stored) > number : Number(stored) < number;
}
