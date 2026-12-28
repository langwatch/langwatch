/**
 * "Add to Dataset" opened with rows another screen holds.
 * @vitest-environment jsdom
 * @see modules/trace/specs/add-rows-to-dataset.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { DatasetRowValues } from "@langwatch/trace-client";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  createRecord: vi.fn(),
  openDrawer: vi.fn(),
  goBack: vi.fn(),
  tracesRead: [] as unknown[],
  datasets: [
    {
      id: "dataset-1",
      name: "Support QA",
      columnTypes: ["question", "output", "expected_output"].map((name) => ({
        name,
        type: "string",
      })),
    },
  ],
}));

vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({ openDrawer: harness.openDrawer, goBack: harness.goBack }),
}));
vi.mock("../../../../behavior/use-organization-team-project.ts", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "project-1", slug: "acme" } }),
}));
vi.mock("../../../../behavior/use-local-storage-selected-dataset-id.ts", () => ({
  useLocalStorageSelectedDataSetId: () => ({
    selectedDataSetId: "dataset-1",
    setSelectedDataSetId: () => Promise.resolve(),
    rememberCreatedDataset: vi.fn(),
  }),
}));
vi.mock("../../../../behavior/trace-api.ts", () => ({
  api: {
    useUtils: () => ({}),
    traces: {
      getTracesWithSpans: {
        useQuery: (_input: unknown, options: { enabled: boolean }) => {
          harness.tracesRead.push(options.enabled);
          return { data: undefined };
        },
      },
    },
  },
}));
vi.mock("@langwatch/dataset-client", () => ({
  AddOrEditDatasetRoutedDrawerToken: { key: "addOrEditDataset" },
  datasetClient: {
    useUtils: () => ({
      dataset: { getAll: { invalidate: vi.fn() } },
      datasetRecord: { getAll: { invalidate: vi.fn() } },
    }),
    dataset: {
      getAll: { useQuery: () => ({ data: harness.datasets, isLoading: false, isError: false }) },
      updateMapping: { useMutation: () => ({ mutate: vi.fn() }) },
    },
    datasetRecord: {
      create: { useMutation: () => ({ mutateAsync: harness.createRecord, isPending: false }) },
    },
  },
}));
vi.mock("@langwatch/design-system/toaster", () => ({ toaster: { create: vi.fn() } }));

import { useRowsToDatasetDraftStore } from "../../../../behavior/rows-to-dataset-draft.store.ts";
import { AddDatasetRecordDrawer } from "../add-dataset-record-drawer.tsx";

const ROWS: readonly DatasetRowValues[] = [
  { input: "Where is my order?", output: "It ships today.", expected_output: "pass" },
];

const TWO_ROWS: readonly DatasetRowValues[] = [
  ...ROWS,
  { input: "Refund me", output: "No.", expected_output: "fail" },
];

function renderDrawer(readRows?: () => readonly DatasetRowValues[]) {
  return renderWithDesignSystem(
    <AddDatasetRecordDrawer isFromRows {...(readRows ? { readRows } : {})} />,
  );
}

const addRow = async () =>
  userEvent.click(await screen.findByRole("button", { name: /Add 1 row/ }));
const entriesAdded = () =>
  harness.createRecord.mock.calls.flatMap(
    ([input]) => (input as { entries: Record<string, unknown>[] }).entries,
  );

beforeEach(() => {
  vi.clearAllMocks();
  useRowsToDatasetDraftStore.getState().clear();
  harness.tracesRead = [];
  harness.createRecord.mockResolvedValue(undefined);
});

describe("given the drawer was opened with a row", () => {
  /** @scenario "Handed rows are added to the picked dataset" */
  it("adds the row with each value in its column, and reads no trace", async () => {
    renderDrawer(() => ROWS);
    await addRow();
    await waitFor(() => expect(harness.createRecord).toHaveBeenCalled());
    expect(entriesAdded()).toEqual([
      expect.objectContaining({
        question: "",
        output: "It ships today.",
        expected_output: "pass",
      }),
    ]);
    expect(harness.tracesRead).not.toContain(true);
  });

  /** @scenario "Another value is picked for a column" */
  it("fills a column with the value picked for it", async () => {
    renderDrawer(() => ROWS);
    fireEvent.change(await screen.findByLabelText("Value for question"), {
      target: { value: "input" },
    });
    await addRow();
    await waitFor(() => expect(harness.createRecord).toHaveBeenCalled());
    expect(entriesAdded()[0]).toMatchObject({ question: "Where is my order?" });
  });

  /** @scenario "Picking a value keeps the other cells and the deselected rows" */
  it("leaves a deselected row out after another value is picked", async () => {
    renderDrawer(() => TWO_ROWS);
    await userEvent.click(await screen.findByRole("checkbox", { name: "Select row 2" }));
    fireEvent.change(screen.getByLabelText("Value for question"), { target: { value: "input" } });
    await addRow();
    await waitFor(() => expect(harness.createRecord).toHaveBeenCalled());
    expect(entriesAdded()).toEqual([
      expect.objectContaining({ question: "Where is my order?", output: "It ships today." }),
    ]);
  });

  /** @scenario "Editing the columns keeps what was mapped" */
  it("comes back from Edit Columns with the same mapping and rows", async () => {
    const { unmount } = renderDrawer(() => TWO_ROWS);
    fireEvent.change(await screen.findByLabelText("Value for question"), {
      target: { value: "input" },
    });
    await userEvent.click(screen.getByRole("checkbox", { name: "Select row 2" }));
    await userEvent.click(screen.getByRole("button", { name: "Edit Columns" }));
    expect(harness.openDrawer).toHaveBeenCalled();
    unmount();
    renderDrawer(() => TWO_ROWS);
    expect(await screen.findByLabelText("Value for question")).toHaveValue("input");
    expect(screen.getByRole("button", { name: /Add 1 row/ })).toBeEnabled();
  });

  /** @scenario "A new dataset for handed rows starts with their columns" */
  /** @scenario "Create New makes a dataset while another one is picked" */
  it("opens the editor on a new dataset with one column per value", async () => {
    renderDrawer(() => ROWS);
    await userEvent.click(await screen.findByRole("button", { name: "+ Create New" }));
    expect(harness.openDrawer).toHaveBeenCalledWith(
      expect.objectContaining({ key: "addOrEditDataset" }),
      expect.objectContaining({
        datasetToSave: {
          columnTypes: ["input", "output", "expected_output"].map((name) => ({
            name,
            type: "string",
          })),
        },
      }),
    );
  });
});

describe("given the address names rows the page no longer holds", () => {
  /** @scenario "Rows that are gone after a reload" */
  it("says so and adds nothing", async () => {
    renderDrawer();
    expect(await screen.findByTestId("add-to-dataset-rows-gone")).toHaveTextContent(
      "These rows are gone.",
    );
    expect(screen.getByRole("button", { name: /to dataset/ })).toBeDisabled();
  });
});
