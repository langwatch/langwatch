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
      (props: { currentPage: number }) => useOpenRow({ ...base, ...props, setPage: vi.fn() }),
      { initialProps: { currentPage: 1 } },
    );
    act(() => view.result.current.open("b"));
    act(() => view.result.current.next());
    view.rerender({ currentPage: 2 });

    expect(view.result.current.position).toBe(2);
  });
});
