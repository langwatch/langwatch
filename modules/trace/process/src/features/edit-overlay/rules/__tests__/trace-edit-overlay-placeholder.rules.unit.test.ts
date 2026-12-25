/**
 * @vitest-environment node
 * Putting placeholders back does work in step with the correction's size, counted in reads.
 */
import type { Span, TraceEditOverlayPatch } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { withPlaceholdersResolved } from "../trace-edit-overlay-placeholder.rules.ts";

const SHOWN = "[REDACTED] (visible to admins)";

function counting<T extends object>(target: T, onRead: (key: PropertyKey) => void): T {
  return new Proxy(target, {
    get(object, key, receiver) {
      onRead(key);
      return Reflect.get(object, key, receiver);
    },
  });
}

function patchOf(spans: TraceEditOverlayPatch["spans"]): TraceEditOverlayPatch {
  return { version: 1, spans, deletedSpanIds: [] };
}

describe("given a correction of many spans beside a stored one", () => {
  const COUNT = 400;
  const ids = Array.from({ length: COUNT }, (_, index) => `span-${index}`);

  /** @scenario "A save does work in step with the size of the correction" */
  it("looks each span up once, not once per span", () => {
    const reads = { stored: 0, original: 0 };
    const patch = patchOf(ids.map((spanId) => ({ spanId, params: { a: 1 } })));
    const stored = patchOf(
      ids.map((spanId) =>
        counting({ spanId, params: { a: 0 } }, (key) => key === "spanId" && reads.stored++),
      ),
    );
    const spans = ids.map((span_id) => {
      const span: Span = {
        span_id,
        trace_id: "trace-1",
        type: "llm",
        timestamps: { started_at: 1_000, finished_at: 2_000 },
        params: { a: 0 },
      };
      return counting(span, (key) => key === "span_id" && reads.original++);
    });

    const result = withPlaceholdersResolved({
      patch,
      stored,
      original: { spans, metadata: {}, input: void 0, output: void 0 },
      hiddenAttributes: [],
      toolsHidden: true,
    });

    expect(result.spans).toEqual(patch.spans);
    expect(reads.stored).toBeLessThanOrEqual(2 * COUNT);
    expect(reads.original).toBeLessThanOrEqual(2 * COUNT);
  });
});

describe("given a span whose many hidden attributes each come back as a placeholder", () => {
  const COUNT = 300;
  const keys = Array.from({ length: COUNT }, (_, index) => `k${index}`);
  const values = Object.fromEntries(keys.map((key) => [key, `value of ${key}`]));

  /** @scenario "A save does work in step with the size of the correction" */
  it("hides the stored attributes once and writes every value into one copy", () => {
    const reads = { stored: 0, saved: 0 };
    const saved = counting(Object.fromEntries(keys.map((key) => [key, SHOWN])), () => {
      reads.saved++;
    });
    const stored = counting({ ...values }, () => {
      reads.stored++;
    });

    const result = withPlaceholdersResolved({
      patch: patchOf([{ spanId: "span-1", params: { app: saved } }]),
      stored: patchOf([{ spanId: "span-1", params: { app: stored } }]),
      original: null,
      hiddenAttributes: [{ pattern: "app.*", visibleTo: "admins" }],
    });

    expect(result.spans[0]?.params).toEqual({ app: values });
    expect(reads.stored).toBeLessThanOrEqual(10 * COUNT);
    expect(reads.saved).toBeLessThanOrEqual(10 * COUNT);
  });
});

describe("given many hidden attributes beside many short captured texts", () => {
  const COUNT = 200;
  const keys = Array.from({ length: COUNT }, (_, index) => `k${index}`);
  const words = Array.from({ length: COUNT }, (_, index) => `w${index}`);
  const values = Object.fromEntries(keys.map((key) => [key, `value of ${key}`]));

  /** @scenario "A save does work in step with the size of the correction" */
  it("checks each hidden value against the captured texts without a pattern per text", () => {
    const span: Span = {
      span_id: "span-1",
      trace_id: "trace-1",
      type: "llm",
      timestamps: { started_at: 1_000, finished_at: 2_000 },
      input: { type: "json", value: words },
      params: { app: values },
    };
    const patterns = vi.spyOn(RegExp.prototype, "test");

    const result = withPlaceholdersResolved({
      patch: patchOf([
        { spanId: "span-1", params: { app: Object.fromEntries(keys.map((k) => [k, SHOWN])) } },
      ]),
      stored: null,
      original: { spans: [span], metadata: {}, input: void 0, output: void 0 },
      hiddenAttributes: [{ pattern: "app.*", visibleTo: "admins" }],
    });
    const tested = patterns.mock.calls.length;
    patterns.mockRestore();

    expect(result.spans[0]?.params).toEqual({ app: values });
    expect(tested).toBeLessThanOrEqual(25 * COUNT);
  });
});

describe("given a placeholder with no value known to put back", () => {
  const refusalOf = (patch: TraceEditOverlayPatch, toolsHidden = false): unknown => {
    try {
      withPlaceholdersResolved({
        patch,
        stored: null,
        original: null,
        hiddenAttributes: [],
        toolsHidden,
      });
      return null;
    } catch (error) {
      return error;
    }
  };

  /** @scenario "A placeholder with no value to put back refuses the save" */
  it.each<[string, TraceEditOverlayPatch, boolean]>([
    ["params", patchOf([{ spanId: "span-1", params: { app: { tier: SHOWN } } }]), false],
    ["params", patchOf([{ spanId: "span-1", params: { note: "see [REDACTED] here" } }]), true],
    ["metadata", { ...patchOf([]), trace: { metadata: { tier: SHOWN } } }, false],
    ["metadata", { ...patchOf([]), trace: { metadata: { note: "a [REDACTED] call" } } }, true],
    ["input", patchOf([{ spanId: "span-1", input: { type: "text", value: "[REDACTED]" } }]), true],
    ["output", { ...patchOf([]), trace: { output: { value: "said [REDACTED]" } } }, true],
  ])("refuses, naming the %s and no attribute key", (field, patch, toolsHidden) => {
    const refusal = refusalOf(patch, toolsHidden);

    expect(refusal).toMatchObject({ code: "trace_edit_hidden_value_unclear", meta: { field } });
    expect(JSON.stringify(refusal)).not.toMatch(/tier|note|app/);
  });
});
