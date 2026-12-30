/**
 * @vitest-environment jsdom
 * Column filters through the real tRPC client over a network the test answers, because only the
 * real client proves the query key: a mocked hook cannot tell a re-read from a cache hit.
 * Spec: specs/datasets/dataset-review-table.feature
 */
import { createUiQueryClient } from "@langwatch/browser/query-client";
import { answeringUiTransport, type UiProcedureCall } from "@langwatch/browser/testing-transport";
import { datasetClient } from "@langwatch/dataset-client";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DatasetEditorTable } from "../../ui/sections/datasets/editor/dataset-editor-table.tsx";

vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({
    project: { id: "proj-1", slug: "acme-app" },
    organization: { id: "org-1", name: "Acme" },
    team: { id: "team-1", name: "Platform" },
  }),
}));
vi.mock("../dataset-api.ts", () => ({ datasetApi: { useUtils: () => ({}) } }));

type Call = { columnFilters?: { column: string; operator: string; value: string }[] };

const page = (columnFilters: Call["columnFilters"]) => {
  const all = ["ham one", "spam one", "spam two"];
  const rows = all.filter((label) => (columnFilters ?? []).every((f) => label === f.value));
  return {
    id: "ds",
    name: "ds",
    columnTypes: [{ name: "label", type: "string" }],
    datasetRecords: rows.map((label, index) => ({
      id: `r${index}`,
      datasetId: "ds",
      projectId: "proj-1",
      entry: { label },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    })),
    count: rows.length,
    page: 1,
    limit: 50,
    totalPages: 1,
  };
};

afterEach(() => cleanup());

describe("given the real client over a faked network", () => {
  /** @scenario A filter change re-reads and removing it returns to the unfiltered read */
  it("re-reads on a filter change and returns to the unfiltered read on removal", async () => {
    const user = userEvent.setup();
    const sent: Call[] = [];
    const answer = async ({ path, input }: UiProcedureCall): Promise<unknown> => {
      if (path !== "datasetRecord.listPaginated") throw new Error(`unexpected ${path}`);
      sent.push(input as Call);
      return page((input as Call).columnFilters);
    };
    const queryClient = createUiQueryClient({ onMutationError: () => void 0 });
    renderWithDesignSystem(
      <datasetClient.Provider client={answeringUiTransport(answer)} queryClient={queryClient}>
        <DatasetEditorTable datasetId="ds" reviewTools />
      </datasetClient.Provider>,
    );

    await screen.findByText("ham one");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.columnFilters).toBeUndefined();

    await user.click(screen.getByRole("button", { name: "Filter label" }));
    await user.click(await screen.findByRole("button", { name: "spam one" }));
    await waitFor(() => expect(screen.queryByText("ham one")).toBeNull());
    expect(sent.at(-1)?.columnFilters).toEqual([
      { column: "label", operator: "is", value: "spam one" },
    ]);
    const filteredReads = sent.length;
    expect(filteredReads).toBe(2);

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    await screen.findByText("ham one");
    expect(sent.at(-1)?.columnFilters).toBeUndefined();
    expect(sent.length).toBe(filteredReads + 1);
  });
});
