import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { EditorRecord } from "../../../use-dataset-editor-store.ts";
import { useOpenRow } from "../use-open-row.ts";

const records = [{ id: "a" }, { id: "b" }] as EditorRecord[];

describe("useOpenRow()", () => {
  /** @scenario Previous and next follow the filtered order across pages */
  it("lets previous and next work again when the crossed page fails to load", () => {
    const setPage = vi.fn();
    const base = {
      records,
      isSettled: true,
      currentPage: 1,
      shownPage: 1,
      pageCount: 2,
      pageSize: 2,
      hasPendingWrites: false,
      setPage,
      clearRowSelection: vi.fn(),
    };
    const view = renderHook((props: { hasFailed: boolean }) => useOpenRow({ ...base, ...props }), {
      initialProps: { hasFailed: false },
    });
    act(() => view.result.current.open("b"));
    expect(view.result.current.canNext).toBe(true);

    act(() => view.result.current.next());
    expect(setPage).toHaveBeenCalledWith(2);
    expect(view.result.current.canNext).toBe(false);

    view.rerender({ hasFailed: true });

    expect(view.result.current.isCrossing).toBe(false);
    expect(view.result.current.canNext).toBe(true);
  });

  it("keeps the row number of the page being left while crossing", () => {
    const base = {
      records,
      isSettled: true,
      hasFailed: false,
      pageCount: 2,
      pageSize: 2,
      hasPendingWrites: false,
      clearRowSelection: vi.fn(),
    };
    const view = renderHook(
      (props: { currentPage: number }) =>
        useOpenRow({ ...base, ...props, shownPage: props.currentPage, setPage: vi.fn() }),
      { initialProps: { currentPage: 1 } },
    );
    act(() => view.result.current.open("b"));
    act(() => view.result.current.next());
    view.rerender({ currentPage: 2 });

    expect(view.result.current.position).toBe(2);
  });

  /** @scenario Previous and next follow the filtered order across pages */
  it("keeps the panel open when a filtered crossing fails and the store empties", () => {
    const base = {
      isSettled: true,
      currentPage: 1,
      shownPage: 1,
      pageCount: 2,
      pageSize: 2,
      hasPendingWrites: false,
      setPage: vi.fn(),
      clearRowSelection: vi.fn(),
    };
    const view = renderHook(
      (props: { hasFailed: boolean; records: EditorRecord[] }) => useOpenRow({ ...base, ...props }),
      { initialProps: { hasFailed: false, records } },
    );
    act(() => view.result.current.open("b"));
    act(() => view.result.current.next());

    view.rerender({ hasFailed: true, records: [] });
    view.rerender({ hasFailed: true, records: [] });
    expect(view.result.current.openId).toBe("b");

    view.rerender({ hasFailed: false, records });
    expect(view.result.current.record?.id).toBe("b");
  });

  it("closes the panel when a new filter read fails without a crossing", () => {
    const base = {
      isSettled: true,
      currentPage: 1,
      shownPage: 1,
      pageCount: 2,
      pageSize: 2,
      hasPendingWrites: false,
      setPage: vi.fn(),
      clearRowSelection: vi.fn(),
    };
    const view = renderHook(
      (props: { hasFailed: boolean; records: EditorRecord[] }) => useOpenRow({ ...base, ...props }),
      { initialProps: { hasFailed: false, records } },
    );
    act(() => view.result.current.open("b"));
    view.rerender({ hasFailed: true, records: [] });

    expect(view.result.current.openId).toBeUndefined();
  });
});
