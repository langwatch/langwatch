/**
 * The judge's spans without `scenario.change` events (ADR-237): a call block's changes are events
 * on its turn's span, which the judge's trace digest would otherwise print.
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */

import * as ScenarioRunner from "@langwatch/scenario";

import { CHANGE_EVENT_NAME } from "./scenario-run-hooks.service.ts";

type Collector = ScenarioRunner.JudgeSpanCollector;
type CollectedSpan = ReturnType<Collector["getSpansForThread"]>[number];

type SpanFit = (input: { spans: CollectedSpan[] }) => CollectedSpan[];

function withoutChangeEvents(span: CollectedSpan): CollectedSpan {
  const events = span.events.filter(({ name }) => name !== CHANGE_EVENT_NAME);
  if (events.length === span.events.length) return span;
  // The span's own fields and methods stay reachable through the prototype; only events differ.
  return Object.create(span, { events: { value: events } }) as CollectedSpan;
}

/**
 * Hands every call to the collector the tracer feeds, and filters only what the judge reads. The
 * judge takes a `JudgeSpanCollector`, whose private fields make it nominal, hence the subclass.
 */
export class ChangeBlindSpanCollector extends ScenarioRunner.JudgeSpanCollector {
  /** `fit` is how the judge's model takes a long trace; absent, it reads the spans as they are. */
  static create({
    inner = ScenarioRunner.judgeSpanCollector,
    fit,
  }: { inner?: Collector; fit?: SpanFit | undefined } = {}): ChangeBlindSpanCollector {
    return new ChangeBlindSpanCollector(inner, fit);
  }

  private constructor(
    private readonly inner: Collector,
    private readonly fit: SpanFit | undefined,
  ) {
    super();
  }

  override getSpansForThread(threadId: string): CollectedSpan[] {
    const spans = this.inner.getSpansForThread(threadId).map(withoutChangeEvents);
    return this.fit ? this.fit({ spans }) : spans;
  }

  override onStart(...args: Parameters<Collector["onStart"]>): void {
    this.inner.onStart(...args);
  }

  override onEnd(...args: Parameters<Collector["onEnd"]>): void {
    this.inner.onEnd(...args);
  }

  override forceFlush(): Promise<void> {
    return this.inner.forceFlush();
  }

  override shutdown(): Promise<void> {
    return this.inner.shutdown();
  }

  override claimTraces(threadId: string, traceIds: string[]): void {
    this.inner.claimTraces(threadId, traceIds);
  }

  override isProcessSpan(traceId: string, spanId: string): boolean {
    return this.inner.isProcessSpan(traceId, spanId);
  }

  override removeSpanById(spanId: string): void {
    this.inner.removeSpanById(spanId);
  }

  override clearSpansForThread(threadId: string): void {
    this.inner.clearSpansForThread(threadId);
  }
}
