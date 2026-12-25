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
  { value: "plain", label: "Simple" },
  { value: "query", label: "Query" },
];

function tabsOf({
  check = { status: "valid" },
  statement = "SELECT TraceId FROM traces",
  onChange = () => undefined,
  ...props
}: Partial<Omit<StatementEditorTabsProps, "check">> & {
  check?: StatementCheck;
  statement?: string;
  onChange?: (statement: string) => void;
} = {}) {
  return (
    <StatementEditorTabs
      tabs={TABS}
      panes={{ plain: <p>Every trace</p> }}
      query={{ statement, onChange, emptyHint: "Write a statement." }}
      check={check}
      isEditableInWords
      isBeyondWords={false}
      onRetry={() => undefined}
      {...props}
    />
  );
}

const renderTabs = (props: Parameters<typeof tabsOf>[0] = {}) =>
  renderWithDesignSystem(tabsOf(props));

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

  /** @scenario "Words left behind by a Query edit stay readable under a small notice" */
  it("keeps the words and says under them where the issue is", async () => {
    renderTabs({
      isEditableInWords: false,
      check: {
        status: "invalid",
        issues: [
          { code: "unknown_column", message: "No column Nmae.", at: { line: 3, column: 7 } },
        ],
      },
    });

    expect(screen.getByText("Every trace")).toBeInTheDocument();
    const notice = screen.getByTestId("what-words-stale");
    expect(notice).toHaveTextContent("The query has an issue on line 3.");
    expect(screen.getByText("Every trace").compareDocumentPosition(notice)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    await userEvent.setup().click(within(notice).getByRole("button", { name: "Open Query" }));
    expect(screen.getByTestId("query-issue")).toHaveTextContent("Line 3, column 7");
  });

  /** @scenario "A check that could not run offers Retry" */
  it("runs the retry handler from the failed notice", async () => {
    const onRetry = vi.fn();
    renderTabs({ check: { status: "failed" }, isEditableInWords: false, onRetry });

    const failed = screen.getByTestId("what-check-failed");
    await userEvent.setup().click(within(failed).getByRole("button", { name: "Retry" }));

    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  /** @scenario "The words wait only while the query is checked" */
  it("says the query is being checked, and nothing when it says more than the words", () => {
    renderTabs({ check: { status: "checking" }, isEditableInWords: false });
    expect(screen.getByTestId("what-checking")).toHaveTextContent("Checking the query");
    cleanup();

    renderTabs({ isEditableInWords: false, isBeyondWords: true });
    expect(screen.getByText("Every trace")).toBeInTheDocument();
    expect(screen.queryByTestId("what-checking")).toBeNull();
    expect(screen.queryByRole("button", { name: "Open Query" })).toBeNull();
  });

  /** @scenario "A tab that needs the whole statement closes while the words hold less" */
  it("opens Query in its place and stays there once the words hold it all", () => {
    const tabs = [{ ...TABS[0]!, needsWholeStatement: true }, TABS[1]!];
    const beyond = { tabs, isEditableInWords: false, isBeyondWords: true };
    const { rerender } = renderTabs(beyond);

    expect(screen.queryByText("Every trace")).toBeNull();
    expect(screen.getByTestId("query-statement")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Simple" })).toBeDisabled();

    rerender(tabsOf({ tabs }));
    expect(screen.getByTestId("query-statement")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Simple" })).toBeEnabled();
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

  /** @scenario "A caller draws its own input for the statement" */
  it("draws the caller's input in place of the code box, refusals still under it", async () => {
    const onChange = vi.fn<(statement: string) => void>();
    const issue = { code: "bad", message: "Unknown column Foo.", at: { line: 1, column: 8 } };
    renderTabs({
      onChange,
      check: { status: "invalid", issues: [issue] },
      query: {
        statement: "SELECT Foo FROM traces",
        onChange,
        renderInput: (input) => (
          <input
            data-testid="own-input"
            aria-label={input["aria-label"]}
            aria-invalid={input.invalid}
            data-issues={input.issues.length}
            value={input.statement}
            onChange={(event) => input.onChange(event.target.value)}
          />
        ),
      },
    });
    await openQuery();

    const own = screen.getByTestId("own-input");
    expect(screen.queryByTestId("query-statement")).toBeNull();
    expect(own).toHaveValue("SELECT Foo FROM traces");
    expect(own).toHaveAttribute("aria-invalid", "true");
    expect(own).toHaveAttribute("data-issues", "1");
    expect(screen.getByTestId("query-issue")).toHaveTextContent("Unknown column Foo.");
    fireEvent.change(own, { target: { value: "SELECT TraceId FROM traces" } });
    expect(onChange).toHaveBeenLastCalledWith("SELECT TraceId FROM traces");
  });
});
