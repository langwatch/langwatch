// @vitest-environment jsdom
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import "@testing-library/jest-dom/vitest";
import { Temporal } from "@langwatch/time";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { type ScenarioListItem } from "../model/scenario-list.types.ts";
import { ScenarioTable } from "../ui/elements/scenario-table.tsx";

class TestResizeObserver {
  observe(): void {}

  unobserve(): void {}

  disconnect(): void {}
}

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

const scenarios: ScenarioListItem[] = [
  {
    id: "scenario-1",
    name: "Refund request",
    labels: ["support"],
    updatedAt: Temporal.Instant.from("2026-08-25T12:00:00.000Z"),
  },
  {
    id: "scenario-2",
    name: "Account upgrade",
    labels: ["billing"],
    updatedAt: Temporal.Instant.from("2026-08-24T12:00:00.000Z"),
  },
];

function renderTable(onRowSelectionChange = vi.fn(), listed = scenarios) {
  return renderWithDesignSystem(
    <ScenarioTable
      scenarios={listed}
      columnFilters={[]}
      onColumnFiltersChange={vi.fn()}
      onRowClick={vi.fn()}
      rowSelection={{}}
      onRowSelectionChange={onRowSelectionChange}
      onArchive={vi.fn()}
      formatUpdatedAt={(updatedAt) => updatedAt.toString()}
      renderLabels={(labels) => labels.join(", ")}
      renderModelNotice={(models) => models.length > 0 && <p>Notice for {models.join(", ")}</p>}
      renderRow={(_scenario, row) => row}
    />,
  );
}

describe("ScenarioTable", () => {
  afterEach(() => {
    cleanup();
  });

  /** @scenario "The scenarios list says it for the models a scenario overrides" */
  it("says under the name what the models a scenario overrides ask for", () => {
    const [first, second] = scenarios;
    renderTable(vi.fn(), [{ ...first!, models: ["openai/gpt-5.4-nano"] }, second!]);

    const row = screen.getByRole("row", { name: /Refund request/ });
    expect(row).toHaveTextContent("Notice for openai/gpt-5.4-nano");
    expect(screen.getAllByText(/^Notice for/)).toHaveLength(1);
  });

  it("keeps label rendering and select-all behaviour within the portable view", async () => {
    const onRowSelectionChange = vi.fn();
    const user = userEvent.setup();
    renderTable(onRowSelectionChange);

    expect(screen.getByText("support")).toBeInTheDocument();
    expect(screen.getByText("billing")).toBeInTheDocument();

    await user.click(screen.getByLabelText("Select all"));

    expect(onRowSelectionChange).toHaveBeenCalledWith({
      "scenario-1": true,
      "scenario-2": true,
    });
  });

  it("preserves app formatting, row actions, and the row render port", async () => {
    const onArchive = vi.fn();
    const onRowClick = vi.fn();
    const renderRow = vi.fn((_scenario: ScenarioListItem, row: ReactElement) => row);
    const user = userEvent.setup();
    renderWithDesignSystem(
      <ScenarioTable
        scenarios={scenarios}
        columnFilters={[]}
        onColumnFiltersChange={vi.fn()}
        onRowClick={onRowClick}
        rowSelection={{}}
        onRowSelectionChange={vi.fn()}
        onArchive={onArchive}
        formatUpdatedAt={(updatedAt) => `formatted:${updatedAt.toString()}`}
        renderLabels={(labels) => labels.join("|")}
        renderRow={renderRow}
      />,
    );

    expect(screen.getByText("formatted:2026-08-25T12:00:00Z")).toBeInTheDocument();
    expect(screen.getByText("support")).toBeInTheDocument();
    expect(renderRow).toHaveBeenCalledWith(
      expect.objectContaining({ id: "scenario-1" }),
      expect.anything(),
    );

    await user.click(screen.getByText("Refund request"));
    expect(onRowClick).toHaveBeenCalledWith("scenario-1");

    await user.click(screen.getByRole("button", { name: "Actions for Refund request" }));
    await user.click(screen.getByText("Archive"));
    expect(onArchive).toHaveBeenCalledWith(scenarios[0]);
  });
});
