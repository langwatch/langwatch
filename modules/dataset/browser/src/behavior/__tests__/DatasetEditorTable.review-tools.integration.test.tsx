/**
 * @vitest-environment jsdom
 * The dataset page's reading tools, transport mocked: column filters, hidden columns and the
 * row panel, in the editor the page mounts with `reviewTools`.
 * Spec: specs/datasets/dataset-review-table.feature
 */
import { setUiStorageReader } from "@langwatch/browser-host/storage";
import type { DatasetColumns } from "@langwatch/dataset-contract";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useReducer } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DatasetEditorTable } from "../../ui/sections/datasets/editor/dataset-editor-table.tsx";

vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({
    project: { id: "proj-1", slug: "acme-app" },
    organization: { id: "org-1", name: "Acme" },
    team: { id: "team-1", name: "Platform" },
  }),
}));

const downloadCsvSpy = vi.fn();
vi.mock("@langwatch/csv/download", () => ({
  downloadCsv: (args: unknown) => downloadCsvSpy(args),
}));

const updateMutate = vi.fn();
const listPaginatedQuery = vi.fn();
const refetchSpy = vi.fn();
const downloadAsync = vi.fn();

vi.mock("../dataset-api.ts", () => ({ datasetApi: { useUtils: () => ({}) } }));
vi.mock("@langwatch/dataset-client", () => ({
  datasetClient: {
    useUtils: () => ({}),
    datasetRecord: {
      getAll: { useQuery: (...args: unknown[]) => listPaginatedQuery(...args) },
      listPaginated: { useQuery: (...args: unknown[]) => listPaginatedQuery(...args) },
      update: { useMutation: () => ({ mutate: updateMutate }) },
      deleteMany: { useMutation: () => ({ mutate: vi.fn() }) },
      create: { useMutation: () => ({ mutate: vi.fn() }) },
      download: { useMutation: () => ({ mutateAsync: downloadAsync, isLoading: false }) },
    },
    dataset: { upsert: { useMutation: () => ({ mutate: vi.fn(), isLoading: false }) } },
  },
}));

type Row = { id: string; entry: Record<string, string> };
type Filter = { column: string; operator: "contains" | "is"; value: string };
type Sort = { column: string; direction: "asc" | "desc" };
type Request = {
  page?: number;
  limit?: number;
  search?: string;
  columnFilters?: Filter[];
  sort?: Sort;
};

const defaultColumns: DatasetColumns = [
  { name: "label", type: "string" },
  { name: "text", type: "string" },
  { name: "meta", type: "json" },
];

const matchesFilter = (entry: Record<string, string>, filter: Filter) => {
  const cell = entry[filter.column] ?? "";
  return filter.operator === "is"
    ? cell === filter.value
    : cell.toLowerCase().includes(filter.value.toLowerCase());
};

/** Serves the page asked for, narrowed by search text and column filters as the server does. */
const serve = (
  records: Row[],
  {
    pageSize = 50,
    columnTypes = defaultColumns,
  }: { pageSize?: number; columnTypes?: DatasetColumns } = {},
) => {
  const requests: Request[] = [];
  const cache = new Map<string, unknown>();
  listPaginatedQuery.mockImplementation((input: Request) => {
    const page = input?.page ?? 1;
    const search = input?.search?.trim().toLowerCase();
    const filters = input?.columnFilters ?? [];
    const key = JSON.stringify([page, search, filters, columnTypes, input?.sort]);
    requests.push({
      page,
      search: input?.search,
      columnFilters: input?.columnFilters,
      sort: input?.sort,
    });
    const cached = cache.get(key);
    if (cached) return cached;
    const filtered = records.filter(
      (r) =>
        filters.every((filter) => matchesFilter(r.entry, filter)) &&
        (!search || Object.values(r.entry).some((v) => v.toLowerCase().includes(search))),
    );
    const sort = input?.sort;
    const matching = sort
      ? filtered.toSorted(
          (a, b) =>
            (sort.direction === "asc" ? 1 : -1) *
            (a.entry[sort.column] ?? "").localeCompare(b.entry[sort.column] ?? ""),
        )
      : filtered;
    const result = {
      data: {
        id: "ds",
        name: "ds",
        columnTypes,
        count: matching.length,
        totalPages: Math.ceil(matching.length / pageSize),
        page,
        datasetRecords: matching.slice((page - 1) * pageSize, page * pageSize),
      },
      isLoading: false,
      refetch: refetchSpy,
    };
    cache.set(key, result);
    return result;
  });
  return requests;
};

const makeRows = (count: number): Row[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `r${i}`,
    entry: {
      label: i % 3 === 0 ? "spam" : "ham",
      text: i === 0 ? "please refund me" : `message ${i}`,
      meta: i === 0 ? '{"a":1,"b":[2,3]}' : "",
    },
  }));

const smallRows = makeRows(3);
/** 120 rows: 40 spam; with a page size of 50 the dataset spans three pages. */
const manyRows = makeRows(120);

/** Answers a held read with the previous one, as keepPreviousData does, until it is landed. */
const holdReads = (isHeld: (input: Request) => boolean) => {
  const served = listPaginatedQuery.getMockImplementation()!;
  const listeners = new Set<() => void>();
  let isLanded = false;
  let previous: unknown;
  listPaginatedQuery.mockImplementation((input: Request) => {
    const [, rerender] = useReducer((n: number) => n + 1, 0);
    useEffect(() => {
      listeners.add(rerender);
      return () => void listeners.delete(rerender);
    }, []);
    const result: unknown = served(input);
    if (isLanded || !isHeld(input)) {
      previous = result;
      return result;
    }
    return { ...(previous as object), isPlaceholderData: true };
  });
  return () => {
    isLanded = true;
    act(() => listeners.forEach((notify) => notify()));
  };
};

const renderEditor = () =>
  renderWithDesignSystem(<DatasetEditorTable datasetId="ds" reviewTools />);

const renderFloatingEditor = () =>
  renderWithDesignSystem(<DatasetEditorTable datasetId="ds" reviewTools floatingSelectionBar />);

const applyContains = async (
  user: ReturnType<typeof userEvent.setup>,
  column: string,
  text: string,
) => {
  await user.click(await screen.findByRole("button", { name: `Filter ${column}` }));
  await user.type(await screen.findByRole("textbox", { name: `${column} contains` }), text);
  await user.click(screen.getByRole("button", { name: "Apply" }));
};

beforeEach(() => {
  updateMutate.mockReset();
  listPaginatedQuery.mockReset();
  refetchSpy.mockReset();
  downloadAsync.mockReset();
  downloadCsvSpy.mockReset();
  window.localStorage.clear();
  setUiStorageReader("user-1");
  listPaginatedQuery.mockReturnValue({ data: undefined, isLoading: false, refetch: vi.fn() });
});

afterEach(() => {
  cleanup();
  setUiStorageReader(undefined);
});

describe("given the dataset page's reading tools", () => {
  describe("when I filter a column by text", () => {
    /** @scenario Filtering from a column header asks the server for the matches */
    it("asks the server for the filtered rows and reports N of the total", async () => {
      const user = userEvent.setup();
      const requests = serve(manyRows);
      renderEditor();

      await applyContains(user, "text", "refund");

      await waitFor(() =>
        expect(requests.at(-1)?.columnFilters).toEqual([
          { column: "text", operator: "contains", value: "refund" },
        ]),
      );
      await waitFor(() =>
        expect(screen.getByTestId("dataset-row-count")).toHaveTextContent("1 of 120 records"),
      );
      expect(screen.getByText("text contains refund")).toBeInTheDocument();
    });
  });

  describe("when I pick a value seen in the rows loaded", () => {
    /** @scenario A value seen in the rows loaded can be picked in one click */
    it("filters to exactly that value", async () => {
      const user = userEvent.setup();
      const requests = serve(smallRows);
      renderEditor();

      await user.click(await screen.findByRole("button", { name: "Filter label" }));
      expect(await screen.findByText("From rows loaded so far")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "spam" }));

      await waitFor(() =>
        expect(requests.at(-1)?.columnFilters).toEqual([
          { column: "label", operator: "is", value: "spam" },
        ]),
      );
      // The list does not collapse to the chosen value once the filter is on.
      await user.click(screen.getByRole("button", { name: "Edit filter label is spam" }));
      expect(await screen.findByRole("button", { name: "ham" })).toBeInTheDocument();
    });
  });

  describe("when I reopen an exact-value filter and confirm without typing", () => {
    /** @scenario A value seen in the rows loaded can be picked in one click */
    it("keeps the filter and marks the active value", async () => {
      const user = userEvent.setup();
      const requests = serve(smallRows);
      renderEditor();

      await user.click(await screen.findByRole("button", { name: "Filter label" }));
      await user.click(await screen.findByRole("button", { name: "spam" }));
      await user.click(await screen.findByRole("button", { name: "Edit filter label is spam" }));
      expect(await screen.findByRole("button", { name: "spam" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await user.keyboard("{Enter}");

      await waitFor(() =>
        expect(screen.queryByRole("button", { name: "Remove filter" })).toBeNull(),
      );
      expect(screen.getByText("label is spam")).toBeInTheDocument();
      expect(requests.at(-1)?.columnFilters).toEqual([
        { column: "label", operator: "is", value: "spam" },
      ]);
    });
  });

  describe("when two filters and a search are on", () => {
    /** @scenario Two filters and a search narrow together and each can be removed */
    it("removes one chip at a time and clears only the filters", async () => {
      const user = userEvent.setup();
      const requests = serve(manyRows);
      renderEditor();

      await applyContains(user, "label", "spam");
      await waitFor(() => expect(screen.getByText("label contains spam")).toBeInTheDocument());
      await applyContains(user, "text", "message");
      await waitFor(() => expect(screen.getByText("text contains message")).toBeInTheDocument());
      await user.type(screen.getByTestId("dataset-row-search"), "5");
      await waitFor(() => expect(requests.at(-1)?.search).toBe("5"));
      expect(requests.at(-1)?.columnFilters).toHaveLength(2);

      await user.click(screen.getByRole("button", { name: "Remove filter label contains spam" }));
      await waitFor(() => expect(requests.at(-1)?.columnFilters).toHaveLength(1));
      expect(requests.at(-1)?.search).toBe("5");

      await user.click(screen.getByRole("button", { name: "Clear filters" }));
      await waitFor(() => expect(requests.at(-1)?.columnFilters).toBeUndefined());
      expect(requests.at(-1)?.search).toBe("5");
      expect(screen.getByTestId("dataset-row-search")).toHaveValue("5");
    });

    /** @scenario Two filters and a search narrow together and each can be removed */
    it("keeps a second filter form open when the first filter's read lands", async () => {
      const user = userEvent.setup();
      const plain = serve(manyRows);
      const land = holdReads((input) => !!input?.columnFilters);
      renderEditor();

      await applyContains(user, "label", "spam");
      await user.click(await screen.findByRole("button", { name: "Filter text" }));
      const box = await screen.findByRole("textbox", { name: "text contains" });
      await user.type(box, "half typed");

      land();

      await waitFor(() => expect(plain.at(-1)?.columnFilters).toHaveLength(1));
      expect(screen.getByRole("textbox", { name: "text contains" })).toHaveValue("half typed");
    });
  });

  describe("when I am on a later page", () => {
    const goToPageTwo = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(await screen.findByRole("button", { name: "Open row 50" }));
      await user.click(await screen.findByRole("button", { name: "Next row" }));
      await screen.findByText("Row 51 of 120");
    };

    let user: ReturnType<typeof userEvent.setup>;
    let requests: Request[];
    beforeEach(async () => {
      user = userEvent.setup();
      requests = serve(manyRows);
      renderEditor();
      await goToPageTwo(user);
      await user.click(screen.getByLabelText("Select row 2"));
    });

    /** @scenario Applying an empty filter changes nothing */
    it("stays on the page when Apply is pressed with an empty box", async () => {
      await user.click(await screen.findByRole("button", { name: "Filter label" }));
      await user.click(await screen.findByRole("button", { name: "Apply" }));

      expect(requests.at(-1)?.page).toBe(2);
      expect(screen.getByTestId("dataset-selection-bar")).toHaveTextContent("1 selected");
    });

    /** @scenario Two filters and a search narrow together and each can be removed */
    it("returns to that page and drops ticked rows around a filter", async () => {
      await applyContains(user, "label", "spam");
      await waitFor(() => expect(requests.at(-1)?.page).toBe(1));
      expect(screen.queryByTestId("dataset-selection-bar")).toBeNull();

      await user.click(await screen.findByRole("button", { name: "Clear filters" }));
      await waitFor(() => expect(requests.at(-1)?.page).toBe(2));
      expect(requests.at(-1)?.columnFilters).toBeUndefined();
    });
  });

  describe("when a column filter is on", () => {
    /** @scenario No way to add a row is offered while filtered */
    it("withdraws Add row and Add rows", async () => {
      const user = userEvent.setup();
      serve(smallRows);
      renderEditor();
      expect(await screen.findByTestId("add-row")).toBeInTheDocument();

      await applyContains(user, "text", "message");

      await waitFor(() => expect(screen.queryByTestId("add-row")).not.toBeInTheDocument());
      expect(screen.queryByTestId("add-rows-from-csv")).not.toBeInTheDocument();
    });

    /** @scenario A filter that matches nothing says so plainly */
    it("says no records match and offers Clear filters", async () => {
      const user = userEvent.setup();
      serve(smallRows);
      renderEditor();

      await applyContains(user, "text", "zzz");

      const notice = await screen.findByTestId("dataset-filter-notice");
      expect(notice).toHaveTextContent("No records match these filters.");
      await user.click(within(notice).getByRole("button", { name: "Clear filters" }));
      await waitFor(() => expect(screen.queryByTestId("dataset-filter-notice")).toBeNull());
    });

    /** @scenario Selecting rows says the selection is for this page */
    it("says a selection is for this page when the dataset spans pages", async () => {
      const user = userEvent.setup();
      serve(manyRows);
      renderEditor();

      await user.click(await screen.findByLabelText("Select row 1"));

      expect(await screen.findByTestId("dataset-selection-bar")).toHaveTextContent(
        "1 selected on this page",
      );
    });
  });

  describe("when a filter is typed while a cell is selected", () => {
    /** @scenario Typing a space in the filter box works while a cell is selected */
    it("keeps the space, as the grid's key handler is not swallowing it", async () => {
      const user = userEvent.setup();
      serve(smallRows);
      renderEditor();

      await user.click(await screen.findByTestId("cell-0-label_0"));
      await user.click(screen.getByRole("button", { name: "Filter text" }));
      const box = await screen.findByRole("textbox", { name: "text contains" });
      // The popover puts focus on the box itself; no click, which would clear the selection.
      await waitFor(() => expect(box).toHaveFocus());
      await user.keyboard("two words");

      expect(box).toHaveValue("two words");
    });
  });

  describe("when a stored record has no entry", () => {
    it("still draws the editor with the review tools on", async () => {
      // wrong-typed input: a stored line of `null` reaches the browser as an empty entry
      serve([...smallRows, { id: "bad", entry: null } as unknown as Row]);
      renderEditor();

      expect(await screen.findByTestId("cell-0-label_0")).toBeInTheDocument();
    });
  });

  describe("when a filter popover opens over a selected cell", () => {
    /** @scenario Typing a space in the filter box works while a cell is selected */
    it("drops the selection, so Space is no longer taken by the grid", async () => {
      const user = userEvent.setup();
      serve(smallRows);
      renderEditor();

      await user.click(await screen.findByTestId("cell-0-label_0"));
      // While a cell is selected the grid takes Space (default prevented).
      expect(fireEvent.keyDown(document.body, { key: " " })).toBe(false);
      await user.click(screen.getByRole("button", { name: "Filter text" }));

      expect(fireEvent.keyDown(document.body, { key: " " })).toBe(true);
    });
  });

  describe("when an edit has not finished saving", () => {
    const filterHamThenEditFirstRow = async () => {
      updateMutate.mockImplementation(() => undefined);
      const user = userEvent.setup();
      serve(smallRows);
      renderEditor();
      await applyContains(user, "label", "ham");
      await screen.findByText("label contains ham");
      expect(screen.getAllByRole("button", { name: "Clear filters" }).length).toBeGreaterThan(0);
      await user.dblClick(await screen.findByTestId("cell-0-text_1"));
      const editor = await screen.findByRole("textbox");
      await user.clear(editor);
      await user.type(editor, "edited{Enter}");
    };

    /** @scenario Filters wait for pending saves */
    it("disables applying and removing a filter", async () => {
      await filterHamThenEditFirstRow();

      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Remove filter label contains ham" }),
        ).toBeDisabled(),
      );
    });

    /** @scenario Filters wait for pending saves */
    it("withdraws Clear filters so the edit is neither lost nor sent stale", async () => {
      await filterHamThenEditFirstRow();

      await waitFor(() =>
        expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull(),
      );
      expect(screen.getByText("edited")).toBeTruthy();
    });
  });

  describe("when a cell is edited while a filter read is still loading", () => {
    const editWhileHeld = async () => {
      const user = userEvent.setup();
      updateMutate.mockImplementation((_input: unknown, options?: { onSuccess?: () => void }) =>
        options?.onSuccess?.(),
      );
      serve(smallRows);
      const land = holdReads((input) => !!input?.columnFilters?.length);
      renderEditor();
      await applyContains(user, "label", "ham");
      await screen.findByText("label contains ham");
      for (const row of [0, 1]) {
        await user.dblClick(await screen.findByTestId(`cell-${row}-text_1`));
        const editor = await screen.findByRole("textbox");
        await user.clear(editor);
        await user.type(editor, `edited ${row}{Enter}`);
      }
      return land;
    };

    /** @scenario An edit made while a read is loading is kept */
    it("saves the edit of a row the filtered rows still hold, and shows it", async () => {
      const land = await editWhileHeld();
      land();

      await waitFor(
        () =>
          expect(updateMutate).toHaveBeenCalledWith(
            expect.objectContaining({
              recordId: "r1",
              updatedRecord: expect.objectContaining({ label: "ham", text: "edited 1" }),
            }),
            expect.anything(),
          ),
        { timeout: 3000 },
      );
      expect(screen.getByText("edited 1")).toBeInTheDocument();
    });

    /** @scenario An edit made while a read is loading is kept */
    it("saves the edit of a row the filter then leaves off the page, and unblocks filters", async () => {
      const land = await editWhileHeld();
      land();

      await waitFor(
        () =>
          expect(updateMutate).toHaveBeenCalledWith(
            expect.objectContaining({
              recordId: "r0",
              updatedRecord: expect.objectContaining({ label: "spam", text: "edited 0" }),
            }),
            expect.anything(),
          ),
        { timeout: 3000 },
      );
      expect(screen.queryByText("edited 0")).toBeNull();
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Remove filter label contains ham" }),
        ).toBeEnabled(),
      );
    });
  });

  describe("when a row lacks a column named like an Object member", () => {
    /** @scenario A missing cell is empty, whatever the column is called */
    it("shows an empty cell and offers no value read from Object.prototype", async () => {
      const user = userEvent.setup();
      serve([{ id: "r0", entry: {} }], {
        columnTypes: [{ name: "__proto__", type: "string" }],
      });
      renderEditor();

      const cell = await screen.findByTestId("cell-0-__proto___0");
      expect(cell).not.toHaveTextContent("{}");
      await user.click(await screen.findByRole("button", { name: "Filter __proto__" }));
      expect(await screen.findByRole("textbox", { name: "__proto__ contains" })).toBeVisible();
      expect(screen.queryByRole("button", { name: "{}" })).toBeNull();
    });
  });

  describe("when the filtered column is no longer in the dataset", () => {
    /** @scenario A filter on a column that is gone is dropped */
    it("removes the filter", async () => {
      const user = userEvent.setup();
      serve(smallRows);
      const view = renderEditor();
      await applyContains(user, "text", "message");
      await screen.findByText("text contains message");

      serve(smallRows, { columnTypes: [{ name: "label", type: "string" }] });
      view.rerender(<DatasetEditorTable datasetId="ds" reviewTools />);

      await waitFor(() => expect(screen.queryByText("text contains message")).toBeNull());
    });
  });
});

describe("given the Columns menu", () => {
  const hideColumn = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    await user.click(await screen.findByRole("button", { name: "Show or hide columns" }));
    await user.click(await screen.findByRole("menuitemcheckbox", { name: name }));
    await user.keyboard("{Escape}");
  };

  /** @scenario Hidden columns belong to the signed-in reader */
  it("shows the next reader's own choice and never writes one reader's names to another", async () => {
    const user = userEvent.setup();
    serve(smallRows);
    renderEditor();
    await screen.findByTestId("cell-0-label_0");
    await hideColumn(user, "text");
    await waitFor(() => expect(screen.queryByTestId("cell-0-text_1")).toBeNull());

    act(() => setUiStorageReader("user-2"));
    expect(await screen.findByTestId("cell-0-text_1")).toBeInTheDocument();
    await hideColumn(user, "label");
    await waitFor(() => expect(screen.queryByTestId("cell-0-label_0")).toBeNull());

    act(() => setUiStorageReader("user-1"));
    expect(await screen.findByTestId("cell-0-label_0")).toBeInTheDocument();
    expect(screen.queryByTestId("cell-0-text_1")).toBeNull();
  });

  /** @scenario Hiding a column removes it from the grid and the choice is remembered */
  it("hides a column, remembers it across a reload and brings it back with Show all", async () => {
    const user = userEvent.setup();
    serve(smallRows);
    const first = renderEditor();
    await screen.findByTestId("cell-0-label_0");

    await hideColumn(user, "text");

    await waitFor(() => expect(screen.queryByTestId("cell-0-text_1")).toBeNull());
    expect(screen.getByTestId("dataset-hidden-columns")).toHaveTextContent("1 hidden");

    first.unmount();
    renderEditor();
    await screen.findByTestId("cell-0-label_0");
    expect(screen.queryByTestId("cell-0-text_1")).toBeNull();
    expect(screen.getByTestId("dataset-hidden-columns")).toHaveTextContent("1 hidden");

    await user.click(screen.getByRole("button", { name: "Show all" }));
    expect(await screen.findByTestId("cell-0-text_1")).toBeInTheDocument();
    expect(screen.queryByTestId("dataset-hidden-columns")).toBeNull();
  });

  /** @scenario The last visible column cannot be hidden */
  it("locks the last visible column", async () => {
    const user = userEvent.setup();
    serve(smallRows);
    renderEditor();
    await screen.findByTestId("cell-0-label_0");

    await hideColumn(user, "text");
    await hideColumn(user, "meta");
    await user.click(await screen.findByRole("button", { name: "Show or hide columns" }));

    const last = await screen.findByRole("menuitemcheckbox", { name: "label" });
    expect(last).toHaveAttribute("aria-disabled", "true");
  });

  /** @scenario The CSV download still has every column */
  it("downloads every column while some are hidden", async () => {
    const user = userEvent.setup();
    serve(smallRows);
    downloadAsync.mockResolvedValue({
      columnTypes: defaultColumns,
      datasetRecords: smallRows,
    });
    renderEditor();
    await screen.findByTestId("cell-0-label_0");
    await hideColumn(user, "text");

    await user.click(screen.getByTestId("download-csv"));

    await waitFor(() => expect(downloadCsvSpy).toHaveBeenCalled());
    expect(downloadCsvSpy.mock.calls[0]?.[0]).toMatchObject({ fields: ["label", "text", "meta"] });
  });

  it("keeps a filter on a hidden column and says so on its chip", async () => {
    const user = userEvent.setup();
    serve(smallRows);
    renderEditor();
    await applyContains(user, "text", "message");
    await screen.findByText("text contains message");

    await hideColumn(user, "text");

    expect(await screen.findByText("text contains message (hidden column)")).toBeInTheDocument();
  });
});

describe("given the row panel", () => {
  const panel = () => screen.getByTestId("dataset-row-panel-body");

  /** @scenario A row opens from its button and by Shift+Enter */
  it("opens from the row's button and shows every column in full, JSON indented", async () => {
    const user = userEvent.setup();
    serve(smallRows);
    renderEditor();

    await user.click(await screen.findByRole("button", { name: "Open row 1" }));

    expect(await screen.findByText("Row 1 of 3")).toBeInTheDocument();
    expect(within(panel()).getByText("please refund me")).toBeInTheDocument();
    const meta = screen.getByTestId("row-panel-value-meta");
    expect(meta).toHaveTextContent('"a": 1');
    // The same row, marked as the one open.
    expect(screen.getByTestId("cell-0-label_0").closest("tr")).toHaveAttribute(
      "aria-current",
      "true",
    );
  });

  /** @scenario A row opens from its button and by Shift+Enter */
  it("draws the selection bar inline while a row is open so the panel never covers it", async () => {
    const user = userEvent.setup();
    serve(smallRows);
    renderFloatingEditor();

    await user.click(await screen.findByLabelText("Select row 1"));
    expect(await screen.findByTestId("dataset-selection-bar")).toHaveAttribute(
      "data-placement",
      "floating",
    );
    await user.click(screen.getByRole("button", { name: "Open row 1" }));

    await screen.findByText("Row 1 of 3");
    expect(screen.getByTestId("dataset-selection-bar")).toHaveAttribute("data-placement", "inline");
  });

  /** @scenario A row opens from its button and by Shift+Enter */
  it("opens with Shift+Enter on a selected cell", async () => {
    const user = userEvent.setup();
    serve(smallRows);
    renderEditor();

    await user.click(await screen.findByTestId("cell-1-text_1"));
    await user.keyboard("{Shift>}{Enter}{/Shift}");

    expect(await screen.findByText("Row 2 of 3")).toBeInTheDocument();
    expect(within(panel()).getByText("message 1")).toBeInTheDocument();
  });

  /** @scenario The panel closes when a filter read fails */
  it("closes when a filter read fails instead of showing an unmatched row", async () => {
    const user = userEvent.setup();
    serve(manyRows);
    renderEditor();
    await user.click(await screen.findByRole("button", { name: "Open row 3" }));
    expect(await screen.findByTestId("dataset-row-panel-body")).toBeInTheDocument();

    const ok = listPaginatedQuery.getMockImplementation()!;
    listPaginatedQuery.mockImplementation((input: Request) =>
      input?.columnFilters?.length
        ? { data: undefined, error: new Error("too large"), isLoading: false, refetch: vi.fn() }
        : ok(input),
    );
    await applyContains(user, "text", "message");

    expect(await screen.findByText("Couldn’t filter this dataset.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId("dataset-row-panel-body")).toBeNull());
  });

  /** @scenario The open row is marked */
  it("moves to another row when a cell there is selected, and marks it", async () => {
    const user = userEvent.setup();
    serve(smallRows);
    renderEditor();
    await user.click(await screen.findByRole("button", { name: "Open row 1" }));
    await screen.findByText("Row 1 of 3");

    await user.click(screen.getByTestId("cell-2-text_1"));

    expect(await screen.findByText("Row 3 of 3")).toBeInTheDocument();
    expect(screen.getByTestId("cell-2-text_1").closest("tr")).toHaveAttribute(
      "aria-current",
      "true",
    );
    expect(screen.getByTestId("cell-0-text_1").closest("tr")).not.toHaveAttribute("aria-current");
  });

  /** @scenario Previous and next follow the filtered order across pages */
  it("goes next across the page edge within the filtered matches", async () => {
    const user = userEvent.setup();
    const requests = serve(manyRows);
    renderEditor();
    await applyContains(user, "text", "message");
    await waitFor(() =>
      expect(screen.getByTestId("dataset-row-count")).toHaveTextContent("119 of 120 records"),
    );

    await user.click(await screen.findByRole("button", { name: "Open row 50" }));
    expect(await screen.findByText("Match 50 of 119")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Next row" }));

    expect(await screen.findByText("Match 51 of 119")).toBeInTheDocument();
    expect(requests.at(-1)?.page).toBe(2);
    expect(requests.at(-1)?.columnFilters).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Previous row" }));
    expect(await screen.findByText("Match 50 of 119")).toBeInTheDocument();
  });

  /** @scenario Previous and next follow the filtered order across pages */
  it("goes back to the page it left when the next page cannot be read", async () => {
    const user = userEvent.setup();
    const requests = serve(manyRows);
    renderEditor();
    await user.click(await screen.findByRole("button", { name: "Open row 50" }));
    expect(await screen.findByText("Row 50 of 120")).toBeInTheDocument();

    const ok = listPaginatedQuery.getMockImplementation()!;
    listPaginatedQuery.mockImplementation((input: Request) =>
      (input?.page ?? 1) > 1
        ? { data: undefined, error: new Error("down"), isLoading: false, refetch: vi.fn() }
        : ok(input),
    );
    await user.click(screen.getByRole("button", { name: "Next row" }));
    await waitFor(() => expect(requests.at(-1)?.page).toBe(1));
    expect(await screen.findByText("Row 50 of 120")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Next row" }));
    await waitFor(() => expect(requests.at(-1)?.page).toBe(1));
    expect(requests.some((request) => request.page === 3)).toBe(false);
  });

  /** @scenario The panel's title keeps to the row on screen while a read loads */
  it("keeps the title of the last row of page two while page three loads", async () => {
    const user = userEvent.setup();
    serve(manyRows);
    const land = holdReads((input) => input?.page === 3);
    renderEditor();
    await user.click(await screen.findByTestId("pagination-next"));
    await waitFor(() => expect(screen.getByText("message 99")).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Open row 50" }));
    expect(await screen.findByText("Row 100 of 120")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Next row" }));
    expect(screen.getByText("Row 100 of 120")).toBeInTheDocument();

    land();
    expect(await screen.findByText("Row 101 of 120")).toBeInTheDocument();
  });

  /** @scenario The panel's title keeps to the row on screen while a read loads */
  it("keeps the title while the pager or a filter loads other rows", async () => {
    const user = userEvent.setup();
    serve(manyRows);
    const land = holdReads((input) => input?.page === 2 || !!input?.columnFilters?.length);
    renderEditor();
    await user.click(await screen.findByRole("button", { name: "Open row 5" }));
    expect(await screen.findByText("Row 5 of 120")).toBeInTheDocument();

    await user.click(screen.getByTestId("pagination-next"));
    expect(screen.getByText("Row 5 of 120")).toBeInTheDocument();
    await applyContains(user, "label", "ham");
    expect(screen.getByText("Row 5 of 120")).toBeInTheDocument();

    land();
    expect(await screen.findByText("Match 3 of 80")).toBeInTheDocument();
  });

  /** @scenario The panel's title keeps to the row on screen while a read loads */
  it("keeps the row's place when the page size changes while it loads", async () => {
    const user = userEvent.setup();
    serve(manyRows);
    const land = holdReads((input) => input?.limit === 100);
    renderEditor();
    await user.click(await screen.findByTestId("pagination-next"));
    await waitFor(() => expect(screen.getByText("message 50")).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Open row 1" }));
    expect(await screen.findByText("Row 51 of 120")).toBeInTheDocument();

    await user.selectOptions(screen.getByTestId("pagination-page-size"), "100");
    expect(screen.getByText("Row 51 of 120")).toBeInTheDocument();

    land();
  });

  /** @scenario Previous and next wait while another read loads */
  it("holds next at the page edge while the pager's read is pending", async () => {
    const user = userEvent.setup();
    const requests = serve(manyRows);
    const land = holdReads((input) => input?.page === 2);
    renderEditor();
    await user.click(await screen.findByRole("button", { name: "Open row 50" }));
    expect(await screen.findByText("Row 50 of 120")).toBeInTheDocument();

    await user.click(screen.getByTestId("pagination-next"));
    expect(screen.getByRole("button", { name: "Next row" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Next row" }));
    expect(requests.some((request) => request.page === 3)).toBe(false);

    land();
  });

  it("never reports a position past the total for a row just added", async () => {
    const user = userEvent.setup();
    serve(smallRows);
    renderEditor();

    await user.click(await screen.findByTestId("add-row"));
    await user.click(await screen.findByRole("button", { name: "Open row 4" }));

    expect(await screen.findByText("Row 4 of 4")).toBeInTheDocument();
  });

  it("disables previous on the first row of the dataset", async () => {
    const user = userEvent.setup();
    serve(smallRows);
    renderEditor();

    await user.click(await screen.findByRole("button", { name: "Open row 1" }));

    expect(await screen.findByRole("button", { name: "Previous row" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next row" })).toBeEnabled();
  });

  /** @scenario The panel shows an unsaved edit */
  it("shows a cell edit that has not finished saving", async () => {
    updateMutate.mockImplementation(() => undefined);
    const user = userEvent.setup();
    serve(smallRows);
    renderEditor();

    await user.dblClick(await screen.findByTestId("cell-1-text_1"));
    const editor = await screen.findByRole("textbox");
    await user.clear(editor);
    await user.type(editor, "freshly edited{Enter}");
    await user.click(screen.getByRole("button", { name: "Open row 2" }));

    expect(await within(panel()).findByText("freshly edited")).toBeInTheDocument();
  });

  /** @scenario A row opens from its button and by Shift+Enter */
  it("drops the selected cell when a row is opened by its button", async () => {
    const user = userEvent.setup();
    serve(smallRows);
    renderEditor();

    const outlined = (testId: string) =>
      screen.getByTestId(testId).closest("td")?.style.outline.includes("2px");
    await user.click(await screen.findByTestId("cell-0-text_1"));
    expect(outlined("cell-0-text_1")).toBe(true);
    await user.click(screen.getByRole("button", { name: "Open row 2" }));
    await screen.findByText("Row 2 of 3");

    expect(outlined("cell-0-text_1")).toBe(false);
  });

  /** @scenario Escape cancels a cell edit and leaves the panel open */
  it("cancels a cell edit on Escape without closing the panel", async () => {
    const user = userEvent.setup();
    serve(smallRows);
    renderEditor();
    await user.click(await screen.findByRole("button", { name: "Open row 1" }));
    await screen.findByText("Row 1 of 3");

    await user.dblClick(screen.getByTestId("cell-0-text_1"));
    await screen.findByRole("textbox");
    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    expect(screen.getByText("Row 1 of 3")).toBeInTheDocument();
  });

  it("keeps a double click on a cell editing as before", async () => {
    const user = userEvent.setup();
    serve(smallRows);
    renderEditor();
    await user.click(await screen.findByRole("button", { name: "Open row 1" }));

    await user.dblClick(screen.getByTestId("cell-1-text_1"));

    expect(await screen.findByRole("textbox")).toBeInTheDocument();
  });

  it("shows hidden columns in full", async () => {
    const user = userEvent.setup();
    serve(smallRows);
    renderEditor();
    await user.click(await screen.findByRole("button", { name: "Show or hide columns" }));
    await user.click(await screen.findByRole("menuitemcheckbox", { name: "text" }));
    await user.keyboard("{Escape}");

    await user.click(await screen.findByRole("button", { name: "Open row 1" }));

    expect(await within(panel()).findByText("please refund me")).toBeInTheDocument();
  });
});

describe("given the grid is lent with a dataset but without the reading tools", () => {
  /** @scenario The lent grid is unchanged */
  it("has no filter, Columns menu or open button", async () => {
    serve(smallRows);
    renderWithDesignSystem(<DatasetEditorTable datasetId="ds" />);

    await screen.findByTestId("cell-0-label_0");
    expect(screen.queryByRole("button", { name: /^Filter / })).toBeNull();
    expect(screen.queryByRole("button", { name: "Show or hide columns" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Open row/ })).toBeNull();
    expect(screen.getByTestId("dataset-row-search")).toBeInTheDocument();
  });
});

describe("given the column sort", () => {
  /** @scenario The sort control cycles ascending, descending and off */
  it("asks the read for the column ascending, then descending, then no order", async () => {
    const user = userEvent.setup();
    const requests = serve(manyRows);
    renderEditor();

    await user.click(await screen.findByTestId("column-sort-text"));
    await waitFor(() =>
      expect(requests.at(-1)?.sort).toEqual({ column: "text", direction: "asc" }),
    );
    expect(requests.at(-1)?.page).toBe(1);

    await user.click(screen.getByTestId("column-sort-text"));
    await waitFor(() =>
      expect(requests.at(-1)?.sort).toEqual({ column: "text", direction: "desc" }),
    );

    await user.click(screen.getByTestId("column-sort-text"));
    await waitFor(() => expect(requests.at(-1)?.sort).toBeUndefined());
  });

  /** @scenario The sort control cycles ascending, descending and off */
  it("moves the order to another column when that column's control is clicked", async () => {
    const user = userEvent.setup();
    const requests = serve(smallRows);
    renderEditor();

    await user.click(await screen.findByTestId("column-sort-text"));
    await user.click(screen.getByTestId("column-sort-label"));

    await waitFor(() =>
      expect(requests.at(-1)?.sort).toEqual({ column: "label", direction: "asc" }),
    );
    expect(screen.getByTestId("column-sort-label")).toHaveAccessibleName(
      "Sorted by label, A to Z. Sort Z to A",
    );
  });

  /** @scenario A refused sort says so in the grid and can be cleared */
  it("says the sort failed and clears it back to the stored order", async () => {
    const user = userEvent.setup();
    const requests = serve(smallRows);
    const ok = listPaginatedQuery.getMockImplementation()!;
    listPaginatedQuery.mockImplementation((input: Request) => {
      if (!input?.sort) return ok(input);
      requests.push({ page: input.page, sort: input.sort });
      return {
        data: undefined,
        error: new Error("dataset_too_large_to_search"),
        isLoading: false,
        refetch: vi.fn(),
      };
    });
    renderEditor();
    expect(await screen.findByTestId("cell-0-label_0")).toBeInTheDocument();

    await user.click(screen.getByTestId("column-sort-text"));

    const notice = await screen.findByTestId("dataset-sort-failed");
    expect(notice).toHaveTextContent("Couldn’t sort this dataset.");
    expect(screen.queryByTestId("cell-0-label_0")).toBeNull();

    await user.click(within(notice).getByRole("button", { name: "Clear sort" }));

    await waitFor(() => expect(screen.queryByTestId("dataset-sort-failed")).toBeNull());
    expect(requests.at(-1)?.sort).toBeUndefined();
    expect(await screen.findByTestId("cell-0-label_0")).toBeInTheDocument();
  });
});

describe("given the open control on each row", () => {
  /** @scenario The open control sits at the row's far end and opens only that row */
  it("sits in the row's last cell and opens that row alone", async () => {
    const user = userEvent.setup();
    serve(smallRows);
    renderEditor();

    const button = await screen.findByRole("button", { name: "Open row 2" });
    const row = button.closest("tr")!;
    const cells = row.querySelectorAll("td");
    expect(cells[cells.length - 1]!.contains(button)).toBe(true);
    expect(cells[0]!.contains(button)).toBe(false);

    await user.click(button);

    expect(await screen.findByText("Row 2 of 3")).toBeInTheDocument();
    expect(row).toHaveAttribute("aria-current", "true");
    const otherRow = screen.getByTestId("cell-0-label_0").closest("tr");
    expect(otherRow).not.toHaveAttribute("aria-current");
    expect(screen.getByLabelText("Select row 2")).not.toBeChecked();
  });

  /** @scenario The open control sits at the row's far end and opens only that row */
  it("keeps the selection column no wider than its checkbox", async () => {
    serve(smallRows);
    renderEditor();

    const grid = await screen.findByTestId("dataset-editor-grid");
    const firstCol = grid.querySelector("colgroup col");
    expect(firstCol).toHaveStyle({ width: "36px" });
  });
});
