import { StaffTraceQueryRefusedError } from "@langwatch/staff-access-contract";

import { parseTraceField, type TraceField } from "../rules/trace-field.rules.ts";
import {
  comparisonOf,
  isEquality,
  isOrdering,
  refuseToken,
  shortOf,
} from "../rules/traceql-comparison.rules.ts";
import type { TraceQlPart, TraceQlQuery } from "../rules/traceql-query.rules.ts";
import { traceQlTokensOf, type TraceQlToken } from "../rules/traceql-tokens.rules.ts";

const SPANSET_OPERATORS = new Set([
  "&&",
  "||",
  ">>",
  "<<",
  ">",
  "<",
  "~",
  "!>>",
  "!<<",
  "!>",
  "!<",
  "!~",
  "&>>",
  "&<<",
  "&>",
  "&<",
  "&~",
]);
const AGGREGATES = new Set(["avg", "min", "max", "sum"]);
const RATE_METRICS = new Set(["rate", "count_over_time"]);
const FIELD_METRICS = new Set([
  "min_over_time",
  "max_over_time",
  "avg_over_time",
  "sum_over_time",
  "quantile_over_time",
  "histogram_over_time",
]);
const METRIC_LIMITS = new Set(["topk", "bottomk"]);
const MAX_DEPTH = 20;
const MAX_SELECTORS = 10;

/** Parses a TraceQL query from its tokens, refusing what it does not read, and where. */
export class TraceQlParserService {
  readonly #parts: TraceQlPart[] = [];
  readonly #ids = new Set<string>();
  #at = 0;
  #depth = 0;
  #isLimited = false;

  private constructor(
    private readonly tokens: readonly TraceQlToken[],
    private readonly length: number,
  ) {}

  /** @throws {StaffTraceQueryRefusedError} at the first text that is not a token */
  static create({ query }: { query: string }): TraceQlParserService {
    return new TraceQlParserService(traceQlTokensOf(query), query.length);
  }

  /** @throws {StaffTraceQueryRefusedError} naming what it does not take, and where */
  parse(): TraceQlQuery {
    this.spansets();
    let isMetrics = false;
    while (this.#at < this.tokens.length) {
      const token = this.peek();
      if (token && this.is("with")) this.refuse("hints are not taken", token);
      this.take("|");
      this.text("|");
      const next = this.peek();
      if (next && this.isSpansetStart(next)) {
        if (isMetrics) this.refuse("a metrics query ends with its metric", next);
        this.spansets();
      } else {
        isMetrics = this.stage({ isMetrics });
      }
    }
    return { parts: this.#parts, isMetrics, ids: [...this.#ids] };
  }

  private spansets(): void {
    this.spanset();
    for (let next = this.peek(); next; next = this.peek()) {
      if (next.kind !== "operator" || !SPANSET_OPERATORS.has(next.text)) return;
      this.#at += 1;
      this.text(next.text);
      this.spanset();
    }
  }

  private spanset(): void {
    const opening = this.next("a selector");
    if (opening.text === "(" && opening.kind === "punctuation") {
      this.text("(");
      this.nested(opening, () => this.spansets());
      this.take(")");
      this.text(")");
      return;
    }
    if (opening.text !== "{" || opening.kind !== "punctuation") {
      this.refuse("a selector starts with {", opening);
    }
    const selector = this.is("}") ? null : this.conditions();
    this.take("}");
    this.#parts.push({ selector });
    if (this.#parts.filter((part) => "selector" in part).length > MAX_SELECTORS) {
      this.refuse(`a query holds at most ${MAX_SELECTORS} selectors`, opening);
    }
  }

  private conditions(): string {
    const written = [this.condition()];
    for (let next = this.peek(); next; next = this.peek()) {
      if (next.kind !== "operator" || (next.text !== "&&" && next.text !== "||")) break;
      this.#at += 1;
      written.push(next.text, this.condition());
    }
    return written.join(" ");
  }

  private condition(): string {
    const token = this.next("a condition");
    if (token.kind === "operator" && token.text === "!") {
      this.refuse("! before a group is not taken, so write the opposite comparison", token);
    }
    if (token.kind === "punctuation" && token.text === "(") {
      const inner = this.nested(token, () => this.conditions());
      this.take(")");
      return `(${inner})`;
    }
    if (token.kind === "word" && (token.text === "true" || token.text === "false")) {
      return token.text;
    }
    return this.comparison(this.fieldOf(token));
  }

  private comparison(field: TraceField): string {
    const operator = this.next("a comparison");
    const value = this.next("a value");
    if (field.isId && value.kind === "string") this.#ids.add(value.text);
    return comparisonOf({ field, operator, value });
  }

  /** Writes one stage and answers whether the query is now a metrics query. */
  private stage({ isMetrics }: { isMetrics: boolean }): boolean {
    const stage = this.next("a stage");
    if (stage.kind !== "word") this.refuse("a stage starts with its name", stage);
    if (stage.text === "with") this.refuse("hints are not taken", stage);
    if (isMetrics) {
      this.limitOnce(stage);
      this.text(`${stage.text}(${this.count()})`);
    } else if (RATE_METRICS.has(stage.text) || FIELD_METRICS.has(stage.text)) {
      this.metric(stage);
      return true;
    } else if (stage.text === "count" || AGGREGATES.has(stage.text)) {
      this.scalarFilter(stage);
    } else if (stage.text === "by" || stage.text === "select") {
      const isGrouping = stage.text === "by";
      this.text(`${stage.text}(${this.fields({ most: isGrouping ? 1 : 20, isGrouping })})`);
    } else if (stage.text === "coalesce") {
      this.take("(");
      this.take(")");
      this.text("coalesce()");
    } else {
      this.refuse(`the stage "${shortOf(stage.text)}" is not taken`, stage);
    }
    return isMetrics;
  }

  private metric(stage: TraceQlToken): void {
    this.take("(");
    const written: string[] = [];
    if (FIELD_METRICS.has(stage.text)) {
      const { name } = this.numericField();
      // Tempo answers no sum for a step in which one span lacks the attribute.
      if (stage.text === "sum_over_time" && name !== "duration") {
        this.refuse("sum_over_time takes duration", stage);
      }
      written.push(name);
      if (stage.text === "quantile_over_time") written.push(...this.quantiles());
    }
    this.take(")");
    const by = this.peek();
    if (by?.kind === "word" && by.text === "by") {
      this.#at += 1;
      this.text(
        `${stage.text}(${written.join(", ")}) by(${this.fields({ most: 4, isGrouping: true })})`,
      );
      return;
    }
    this.text(`${stage.text}(${written.join(", ")})`);
  }

  /** Limits the metric, which one stage does. */
  private limitOnce(stage: TraceQlToken): void {
    if (!METRIC_LIMITS.has(stage.text) || this.#isLimited) {
      this.refuse("a metrics query ends here", stage);
    }
    this.#isLimited = true;
  }

  private quantiles(): string[] {
    const written: string[] = [];
    do {
      this.take(",");
      const token = this.next("a quantile");
      const value = Number(token.text);
      if (token.kind !== "number" || !(value >= 0 && value <= 1)) {
        this.refuse("a quantile is a number from 0 to 1", token);
      }
      written.push(token.text);
    } while (this.is(","));
    return written;
  }

  private scalarFilter(stage: TraceQlToken): void {
    this.take("(");
    const field = stage.text === "count" ? undefined : this.numericField();
    if (field?.isFilterOnly) this.refuse(`"${field.name}" is not aggregated here`, stage);
    this.take(")");
    const operator = this.next("a comparison");
    if (!isEquality(operator) && !isOrdering(operator)) {
      this.refuse("an aggregate is compared with a number", operator);
    }
    const value = this.next("a number");
    if (value.kind !== (field?.type ?? "number")) {
      this.refuse(`this aggregate is compared with a ${field?.type ?? "number"}`, value);
    }
    this.text(`${stage.text}(${field?.name ?? ""}) ${operator.text} ${value.text}`);
  }

  private fields({ most, isGrouping }: { most: number; isGrouping: boolean }): string {
    this.take("(");
    const names = [this.listedField({ isGrouping })];
    while (this.is(",")) {
      this.take(",");
      names.push(this.listedField({ isGrouping }));
    }
    const closing = this.take(")");
    if (names.length > most) this.refuse(`at most ${most} fields are taken here`, closing);
    return names.join(", ");
  }

  private listedField({ isGrouping }: { isGrouping: boolean }): string {
    const token = this.next("a field");
    const field = this.fieldOf(token);
    if (isGrouping && field.isUnique) this.refuse(`"${field.name}" is not grouped by`, token);
    return field.name;
  }

  private numericField(): TraceField {
    const token = this.next("a field");
    const field = this.fieldOf(token);
    if (field.type !== "number" && field.type !== "duration") {
      this.refuse(`"${field.name}" is not a number`, token);
    }
    return field;
  }

  private fieldOf(token: TraceQlToken): TraceField {
    if (token.kind !== "word") this.refuse("a field was expected", token);
    return (
      parseTraceField(token.text) ??
      this.refuse(`the field "${shortOf(token.text)}" is not answered`, token)
    );
  }

  private count(): string {
    this.take("(");
    const token = this.next("a number");
    if (token.kind !== "number" || !/^[1-9]\d*$/.test(token.text)) {
      this.refuse("a whole number above 0 was expected", token);
    }
    this.take(")");
    return token.text;
  }

  private nested<Answer>(token: TraceQlToken, read: () => Answer): Answer {
    this.#depth += 1;
    if (this.#depth > MAX_DEPTH) this.refuse("the groups nest too deep", token);
    const answer = read();
    this.#depth -= 1;
    return answer;
  }

  private isSpansetStart(token: TraceQlToken): boolean {
    return token.kind === "punctuation" && (token.text === "{" || token.text === "(");
  }

  private text(text: string): void {
    this.#parts.push({ text });
  }

  private peek(): TraceQlToken | undefined {
    return this.tokens[this.#at];
  }

  private is(text: string): boolean {
    const token = this.peek();
    return token !== undefined && token.kind !== "string" && token.text === text;
  }

  private next(expected: string): TraceQlToken {
    const token = this.peek();
    if (!token) {
      throw new StaffTraceQueryRefusedError({
        reason: `it ends where ${expected} was expected`,
        position: this.length,
      });
    }
    this.#at += 1;
    return token;
  }

  private take(text: string): TraceQlToken {
    const token = this.next(text);
    if (token.kind === "string" || token.text !== text) this.refuse(`${text} was expected`, token);
    return token;
  }

  private refuse(reason: string, token: TraceQlToken): never {
    return refuseToken({ reason, token });
  }
}
