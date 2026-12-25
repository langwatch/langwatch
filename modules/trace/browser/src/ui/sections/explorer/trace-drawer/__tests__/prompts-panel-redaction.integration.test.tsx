/**
 * The trace's Prompts section for a viewer who cannot see tool calls.
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { ContentPrivacy, SpanDetail } from "@langwatch/trace-contract";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { traceHeaderPlaceholder } from "../../../../../model/traces/trace-header-placeholder.ts";

const mocks = vi.hoisted(() => ({ spans: [] as unknown[] }));

vi.mock("@langwatch/browser-host/drawer", () => ({ useDrawer: () => ({ openDrawer: vi.fn() }) }));
vi.mock("@langwatch/prompt-client", () => ({ PromptEditorDrawerToken: "prompt-editor" }));
vi.mock("../../../../../behavior/trace-host.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTraceHost: () => ({ hasPermission: () => false }),
}));
vi.mock("../../../../../behavior/prompts/use-span-playground-href.ts", () => ({
  useSpanPlaygroundHref: () => () => "",
}));
vi.mock("../../../../../features/span/behavior/use-spans-full.ts", () => ({
  useSpansFull: () => ({ data: { spans: mocks.spans, truncation: null }, isLoading: false }),
}));
vi.mock("../../../../../features/trace-drawer/behavior/use-prompt-by-handle.ts", () => ({
  usePromptByHandle: () => ({ resolvedHandle: null, latestVersion: null, missing: false }),
}));

import { PromptsPanel } from "../prompts-panel.tsx";

const VISIBLE = { state: "visible", visibleTo: null } as const;

function renderPanel({
  tools,
  prompt,
  containsPrompt = true,
}: {
  tools: ContentPrivacy["tools"];
  prompt: unknown;
  containsPrompt?: boolean;
}) {
  const span: SpanDetail = {
    spanId: "span-1",
    parentSpanId: null,
    name: "answer",
    type: "llm",
    startTimeMs: 1,
    endTimeMs: 2,
    durationMs: 1,
    status: "ok",
    events: [],
    params: { langwatch: { prompt } },
    contentPrivacy: { input: VISIBLE, output: VISIBLE, system: VISIBLE, tools },
  };
  mocks.spans = [span];
  const header = traceHeaderPlaceholder({
    traceId: "trace-1",
    timestamp: 1,
    name: "answer",
    serviceName: "support",
    origin: "application",
    durationMs: 1,
    spanCount: 1,
    status: "ok",
    error: null,
    input: null,
    output: null,
    models: [],
    totalCost: 0,
    nonBilledCost: 0,
    totalTokens: 0,
    ttft: null,
  });

  renderWithDesignSystem(
    <PromptsPanel
      trace={{ ...header, containsPrompt }}
      spans={[]}
      onSelectSpan={vi.fn()}
      hideHeader
    />,
  );
}

afterEach(cleanup);

describe("given a trace that ran a managed prompt", () => {
  describe("when tool calls are restricted and the prompt arrives as a placeholder", () => {
    it("says the prompts are redacted and who can see them", () => {
      renderPanel({
        tools: { state: "restricted", visibleTo: "Admins" },
        prompt: "[REDACTED] (visible to Admins)",
      });

      expect(screen.getByText("Redacted")).toBeInTheDocument();
      expect(screen.getByText("(visible to Admins)")).toBeInTheDocument();
    });
  });

  describe.each([
    ["the viewer is in the audience", { state: "visible", visibleTo: "Admins" } as const],
    ["the project has no rule", VISIBLE],
  ])("when %s", (_case, tools) => {
    it("shows the prompt's card", () => {
      renderPanel({ tools, prompt: { id: "support-reply:3" } });

      expect(screen.getByText("support-reply")).toBeInTheDocument();
      expect(screen.queryByText("Redacted")).not.toBeInTheDocument();
    });
  });
});

describe("given a trace that ran no prompt, with tool calls restricted", () => {
  it("still says there are no prompts", () => {
    renderPanel({
      tools: { state: "restricted", visibleTo: "Admins" },
      prompt: undefined,
      containsPrompt: false,
    });

    expect(screen.getByText("No prompts in this trace")).toBeInTheDocument();
    expect(screen.queryByText("Redacted")).not.toBeInTheDocument();
  });
});
