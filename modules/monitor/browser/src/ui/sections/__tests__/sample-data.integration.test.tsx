/**
 * @vitest-environment jsdom
 *
 * Sample data under Your traces: asked for, marked, edited and judged as rows.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MonitorApiMap } from "../../../behavior/monitor-api.ts";
import { LAST_SEVEN_DAYS } from "../../../model/online-evaluation-test-range.ts";
import { renderWithMonitorHost } from "../../../testing.tsx";
import { TestItPanel } from "../test-it-panel.tsx";

type Sent = Record<string, unknown>;

const store = vi.hoisted(() => ({
  asked: [] as Record<string, unknown>[],
  tested: [] as Record<string, unknown>[],
  refusal: undefined as Error | undefined,
}));

const ROWS = [
  { id: "sample-1", variables: { input: "Can I return shoes?", output: "Yes, within 30 days." } },
  { id: "sample-2", variables: { input: "Where is my order?", output: "I cannot help." } },
];

/** A mutation that holds its failure, as the panel reads it. */
function useFakeMutation(answer: (input: Sent) => unknown) {
  const [error, setError] = useState<unknown>(undefined);
  const mutateAsync = async (input: Sent) => {
    setError(undefined);
    try {
      return answer(input);
    } catch (failure) {
      setError(failure);
      throw failure;
    }
  };
  return { mutateAsync, isPending: false, isError: error !== undefined, error };
}

vi.mock("../../../behavior/monitor-api.ts", () => ({
  monitorApi: createApiFixture<MonitorApiMap>(
    {
      evaluations: createApiFixture(
        {
          generateOnlineEvaluationSampleRows: {
            useMutation: () =>
              useFakeMutation((input) => {
                store.asked.push(input);
                if (store.refusal) throw store.refusal;
                return { rows: ROWS };
              }),
          },
          testEvaluator: {
            useMutation: () =>
              useFakeMutation((input) => {
                store.tested.push(input);
                const rows = input.rows as { id: string; variables: Record<string, unknown> }[];
                return {
                  rows: rows.map(({ id, variables }) => ({
                    rowId: id,
                    variables,
                    status: "processed",
                    passed: variables.output !== "I cannot help.",
                    score: null,
                    label: null,
                    details: null,
                    costUsd: 0.0001,
                    expected: null,
                    agrees: null,
                  })),
                  agreement: { matched: 0, compared: 0 },
                  totalCostUsd: 0.0002,
                  hasLateCosts: false,
                };
              }),
          },
        } as never,
        "monitorApi.evaluations",
      ),
    } as never,
    "monitorApi",
  ),
}));

const TRACE = { traceId: "trace_1", variables: { input: "Hi", output: "Hello" } };
const DRAFT = {
  statement: "SELECT TraceId, CapturedInput AS input, CapturedOutput AS output FROM traces",
  write: {
    type: "evaluator" as const,
    config: {},
    failOn: null,
    decisionAsks: null,
    evaluatorType: "langevals/llm_boolean",
    settings: { prompt: "Was the answer helpful? {{input}} {{output}}" },
    engine: { kind: "llm_judge" as const, resultType: "pass_fail" as const },
  },
  level: "trace" as const,
};

function renderPanel({
  traces = [],
  variables = ["input", "output"],
  isTopics = false,
}: {
  traces?: (typeof TRACE)[];
  variables?: string[];
  isTopics?: boolean;
} = {}) {
  return renderWithMonitorHost(
    <TestItPanel
      run={{ status: "idle" }}
      rows={{}}
      preview={{ status: "ready", traces }}
      reads={{
        controls: {
          range: LAST_SEVEN_DAYS,
          onRangeChange: () => undefined,
          count: 5,
          onCountChange: () => undefined,
          noun: "traces",
        },
        planLine: "",
      }}
      blockedReason={undefined}
      reading={{ failOn: [], isCategory: false }}
      judgedOn={{
        heading: "The judge's prompt:",
        text: "Was the answer helpful?",
        change: "the prompt",
      }}
      canViewCost
      onRun={() => undefined}
      onRunOne={() => undefined}
      isTopics={isTopics}
      backtest={{
        projectId: "project_1",
        draft: DRAFT,
        variables,
        blockedReason: undefined,
        canViewCost: true,
      }}
    />,
  );
}

const user = () => userEvent.setup({ pointerEventsCheck: 0 });

beforeEach(() => {
  store.asked = [];
  store.tested = [];
  store.refusal = undefined;
});

describe("sample data under Your traces", () => {
  /** @scenario "Test it offers sample data when no trace matches, and always in its menu" */
  it("is offered on an empty list and in the menu, and made only when asked for", async () => {
    const empty = renderPanel();
    expect(screen.getByTestId("test-sample")).toBeEnabled();
    expect(store.asked).toHaveLength(0);
    empty.unmount();

    renderPanel({ traces: [TRACE] });
    expect(screen.queryByTestId("test-sample")).toBeNull();
    await user().click(screen.getByTestId("test-menu"));
    await user().click(await screen.findByTestId("test-menu-sample"));
    expect(await screen.findByTestId("sample-data")).toBeInTheDocument();
    expect(store.asked).toHaveLength(1);
  });

  /** @scenario "Sample data takes the place of the traces and is marked as such" */
  it("lists marked rows, judges them with the member's change and leads back", async () => {
    renderPanel();
    await user().click(screen.getByTestId("test-sample"));
    const pane = await screen.findByTestId("sample-data");
    expect(await within(pane).findByText("Can I return shoes?")).toBeInTheDocument();
    expect(pane).toHaveTextContent("Sample data");
    expect(store.asked).toEqual([
      {
        projectId: "project_1",
        level: "trace",
        variables: ["input", "output"],
        judgedOn: "Was the answer helpful?",
        query: DRAFT.statement,
      },
    ]);

    await user().click(within(pane).getByTestId("judge-test-cell-sample-2-output"));
    await user().clear(screen.getByRole("textbox"));
    await user().type(screen.getByRole("textbox"), "It ships today.");
    await user().tab();
    await user().click(within(pane).getByTestId("run-sample"));

    await waitFor(() =>
      expect(within(pane).getByTestId("judge-test-summary")).toHaveTextContent("Pass 2"),
    );
    expect(store.tested[0]).toMatchObject({
      draft: { evaluatorType: "langevals/llm_boolean" },
    });
    expect(store.tested.flatMap(({ rows }) => rows)).toMatchObject([
      { id: "sample-1", variables: ROWS[0]!.variables },
      { id: "sample-2", variables: { output: "It ships today." } },
    ]);
    expect(store.tested[0]).not.toHaveProperty("draft.query");

    await user().click(within(pane).getByTestId("sample-back"));
    expect(screen.getByTestId("test-empty")).toBeInTheDocument();
  });

  /** @scenario "Sample data that cannot be made says why" */
  it.each([
    [{ isTopics: true }, "Topics are found over many traces"],
    [{ variables: [] }, "The query gives no variables"],
  ])("is off for %o and says why", async (props, reason) => {
    renderPanel(props);
    expect(screen.getByTestId("test-sample")).toBeDisabled();
    await user().click(screen.getByTestId("test-menu"));
    const item = await screen.findByTestId("test-menu-sample");
    expect(item).toHaveAttribute("data-disabled");
    await user().hover(item);
    expect((await screen.findAllByText(new RegExp(reason))).length).toBeGreaterThan(0);
  });

  /** @scenario "Sample data without a model says where to choose one" */
  it("links to the project's models when none is chosen, and tries again in place", async () => {
    store.refusal = Object.assign(new Error("model_not_configured"), {
      data: { error: { code: "model_not_configured", meta: {}, httpStatus: 400 } },
    });
    renderPanel();
    await user().click(screen.getByTestId("test-sample"));
    const failed = await screen.findByTestId("sample-failed");
    expect(failed).toHaveTextContent("Choose a model first");
    expect(within(failed).getByRole("link", { name: "Choose a model" })).toHaveAttribute(
      "href",
      "/settings/model-providers",
    );

    store.refusal = undefined;
    await user().click(within(failed).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Can I return shoes?")).toBeInTheDocument();
  });
});
