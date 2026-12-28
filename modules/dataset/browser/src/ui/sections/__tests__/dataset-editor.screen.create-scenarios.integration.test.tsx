/**
 * @vitest-environment jsdom
 * Spec: modules/dataset/specs/dataset-create-scenarios.feature
 */

import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithDatasetHost } from "../../../testing.tsx";

const mocks = vi.hoisted(() => ({ canAsk: true, ask: vi.fn() }));

vi.mock("../../../behavior/dataset-api.ts", () => ({ datasetApi: {} }));
vi.mock("@langwatch/browser-host/drawer", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useDrawer: () => ({ openDrawer: vi.fn() }),
}));
vi.mock("@langwatch/langy-client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAskLangy: () => ({ canAsk: mocks.canAsk, ask: mocks.ask }),
}));
vi.mock("@langwatch/dataset-client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  datasetClient: {
    dataset: {
      getById: {
        useQuery: () => ({
          data: { status: "ready", name: "Refund conversations" },
          isSuccess: true,
          isLoading: false,
          refetch: vi.fn(),
        }),
      },
      retryNormalize: { useMutation: () => ({ mutateAsync: vi.fn() }) },
    },
  },
}));
vi.mock("../../../ui/sections/datasets/editor/dataset-editor-table.tsx", () => ({
  DatasetEditorTable: ({ headerActions }: { headerActions?: ReactNode }) => (
    <div data-testid="dataset-editor-table">{headerActions}</div>
  ),
}));

const { default: DatasetEditorScreen } = await import("../dataset-editor.screen.tsx");
const { SCENARIOS_FROM_DATASET_QUESTION } =
  await import("../../../model/scenarios-from-dataset.ts");

const ROUTE = { params: { id: "ds-1" }, query: {} };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.canAsk = true;
});

describe("given a member with Langy on a ready dataset", () => {
  /** @scenario "The dataset page offers to create scenarios next to running an experiment" */
  it("shows Create scenarios right before Run experiment", () => {
    renderWithDatasetHost(<DatasetEditorScreen />, { route: ROUTE });

    const create = screen.getByTestId("create-scenarios-from-dataset");
    const run = screen.getByTestId("run-experiment-from-dataset");
    expect(create).toHaveTextContent("Create scenarios");
    expect(create.nextElementSibling).toBe(run);
  });

  /** @scenario "Creating scenarios opens Langy with the dataset and the request" */
  it("asks Langy to create scenarios with the dataset attached", async () => {
    const user = userEvent.setup();
    renderWithDatasetHost(<DatasetEditorScreen />, { route: ROUTE });

    await user.click(screen.getByTestId("create-scenarios-from-dataset"));

    expect(mocks.ask).toHaveBeenCalledWith({
      question: SCENARIOS_FROM_DATASET_QUESTION,
      context: [
        {
          kind: "dataset",
          ref: "ds-1",
          label: "dataset: Refund conversations",
          key: "dataset:ds-1",
        },
      ],
    });
    expect(SCENARIOS_FROM_DATASET_QUESTION).toMatch(/scenarios/i);
  });
});

describe("given a member who cannot start a Langy conversation", () => {
  /** @scenario "A reader without Langy is not offered to create scenarios" */
  it("does not offer Create scenarios", () => {
    mocks.canAsk = false;
    renderWithDatasetHost(<DatasetEditorScreen />, { route: ROUTE });

    expect(screen.getByTestId("dataset-editor-table")).toBeInTheDocument();
    expect(screen.queryByTestId("create-scenarios-from-dataset")).not.toBeInTheDocument();
  });
});
