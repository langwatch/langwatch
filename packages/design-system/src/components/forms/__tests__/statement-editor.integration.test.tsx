// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderWithDesignSystem } from "../../../testing/index.tsx";
import {
  StatementEditorTabs,
  type StatementCheck,
  type StatementEditorTabsProps,
} from "../statement-editor.tsx";

afterEach(cleanup);

const TABS = [
  { value: "plain", label: "Plain words" },
  { value: "query", label: "Query" },
];

function renderTabs({
  check = { status: "valid" },
  statement = "SELECT TraceId FROM traces",
  onChange = () => undefined,
  ...props
}: Partial<Omit<StatementEditorTabsProps, "check">> & {
  check?: StatementCheck;
  statement?: string;
  onChange?: (statement: string) => void;
} = {}) {
  return renderWithDesignSystem(
    <StatementEditorTabs
      tabs={TABS}
      panes={{ plain: <p>Every trace</p> }}
      query={{ statement, onChange, emptyHint: "Write a statement." }}
      check={check}
      isEditableInWords
      isBeyondWords={false}
      onRetry={() => undefined}
      {...props}
    />,
  );
}

const openQuery = () => userEvent.setup().click(screen.getByText("Query", { selector: "span" }));

describe("Feature: One statement edited in words or as a query", () => {
  /** @scenario "The first tab shows its pane and Query edits the text" */
  it("shows the first pane, then reports a typed statement from Query", async () => {
    const onChange = vi.fn<(statement: string) => void>();
    renderTabs({ onChange });

    expect(screen.getByText("Every trace")).toBeInTheDocument();
    await openQuery();
    fireEvent.change(screen.getByTestId("query-statement"), {
      target: { value: "SELECT 1 FROM traces" },
    });

    expect(onChange).toHaveBeenLastCalledWith("SELECT 1 FROM traces");
  });

  /** @scenario "A refused statement names its issue on every tab" */
  it("names the issue in words, then at its line in Query", async () => {
    renderTabs({
      check: {
        status: "invalid",
        issues: [
          { code: "unknown_column", message: "No column Nmae.", at: { line: 3, column: 7 } },
        ],
      },
    });

    const issue = screen.getByTestId("what-words-issue");
    expect(issue).toHaveTextContent("This query cannot be saved.");
    await userEvent.setup().click(within(issue).getByRole("button", { name: "Open Query" }));

    expect(screen.getByTestId("query-issue")).toHaveTextContent("Line 3, column 7");
    expect(screen.getByTestId("query-statement")).toHaveAttribute("aria-invalid", "true");
  });

  /** @scenario "A refused statement names its issue on every tab" */
  it("names the issue in words after a Query edit left the words not editable", () => {
    renderTabs({
      isEditableInWords: false,
      check: {
        status: "invalid",
        issues: [{ code: "unknown_column", message: "No column Nmae." }],
      },
    });

    expect(screen.getByTestId("what-words-stale")).toHaveTextContent(
      "No column Nmae. Fix the query to edit here.",
    );
  });

  /** @scenario "A check that could not run offers Retry" */
  it("runs the retry handler from the failed notice", async () => {
    const onRetry = vi.fn();
    renderTabs({ check: { status: "failed" }, isEditableInWords: false, onRetry });

    const failed = screen.getByTestId("what-check-failed");
    await userEvent.setup().click(within(failed).getByRole("button", { name: "Retry" }));

    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  /** @scenario "The words say why they wait" */
  it("says the query is being checked, or says more than the words show", () => {
    renderTabs({ check: { status: "checking" }, isEditableInWords: false });
    expect(screen.getByTestId("what-checking")).toHaveTextContent("Checking the query");
    cleanup();

    renderTabs({ isEditableInWords: false, isBeyondWords: true });
    const beyond = screen.getByTestId("what-words-beyond");
    expect(within(beyond).getByRole("button", { name: "Open Query" })).toBeInTheDocument();
  });

  /** @scenario "An empty statement shows the hint under Query" */
  it("shows the hint under an empty Query", () => {
    renderTabs({
      statement: "",
      check: { status: "empty" },
      isEditableInWords: false,
      tab: "query",
    });

    expect(screen.getByTestId("what-empty")).toHaveTextContent("Write a statement.");
  });

  /** @scenario "A caller places the tab switch in its own frame" */
  it("renders the switch inside the caller's header", () => {
    renderTabs({
      renderFrame: ({ tabs, body }) => (
        <section>
          <header data-testid="header">{tabs}</header>
          {body}
        </section>
      ),
    });

    expect(within(screen.getByTestId("header")).getByText("Query")).toBeInTheDocument();
    expect(screen.getByTestId("header")).not.toHaveTextContent("Every trace");
  });
});
