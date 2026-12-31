/**
 * @vitest-environment jsdom
 * The origin chip of the trace drawer's header.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import type { TraceHeader } from "@langwatch/trace-contract";
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@langwatch/browser-host/drawer", () => ({ useDrawer: () => ({ closeDrawer: vi.fn() }) }));
vi.mock("../../../../behavior/trace-drawer.ts", () => ({
  useTraceDrawer: (selector: (state: unknown) => unknown) => selector({ setViewMode: vi.fn() }),
}));
vi.mock("../use-prompt-by-handle.ts", () => ({
  usePromptByHandle: () => ({ latestVersion: null, missing: false, resolvedHandle: null }),
}));
vi.mock("../use-scenario-chip-data.ts", () => ({ useScenarioChipData: () => null }));
vi.mock("../use-trace-evaluations.ts", () => ({ useTraceEvaluations: () => ({ rich: [] }) }));

import { useTraceHeaderChips } from "../use-trace-header-chips.ts";

const headerFrom = (origin: string): TraceHeader => ({
  traceId: "trace-1",
  name: "trace",
  conversationId: null,
  input: null,
  output: null,
  timestamp: 1_000,
  serviceName: "",
  origin,
  userId: null,
  durationMs: 1,
  models: [],
  totalCost: null,
  nonBilledCost: 0,
  totalTokens: 0,
  inputTokens: null,
  outputTokens: null,
  tokensEstimated: false,
  traceName: "trace",
  rootSpanType: null,
  scenarioRunId: null,
  containsPrompt: false,
  selectedPromptId: null,
  selectedPromptSpanId: null,
  lastUsedPromptId: null,
  lastUsedPromptVersionNumber: null,
  lastUsedPromptVersionId: null,
  lastUsedPromptSpanId: null,
  status: "ok",
  spanCount: 1,
  attributes: {},
});

const chipKinds = (origin: string) => {
  const { result } = renderHook(() =>
    useTraceHeaderChips(headerFrom(origin), {
      onSelectSpan: vi.fn(),
      onOpenPromptsTab: vi.fn(),
    }),
  );
  return result.current.chips.map(({ kind }) => kind);
};

describe("given a trace whose origin is withheld from the reader", () => {
  /** @scenario "The traces page shows no origin when it is restricted" */
  it("shows no origin chip, and shows one for a trace with its origin", () => {
    expect(chipKinds("")).toEqual([]);
    expect(chipKinds("application")).toEqual(["origin"]);
  });
});
