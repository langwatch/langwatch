/**
 * Taking the results table to a row a metrics dot asked for.
 * Spec: modules/experiment/specs/experiment-single-run-metrics.feature
 *
 * @vitest-environment jsdom
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { type RowFocusRequest, useFocusedRow } from "../use-focused-row.ts";

type Props = { request: RowFocusRequest | null; rows: { index: number }[] };

const setup = ({ rows }: { rows: { index: number }[] }) => {
  const scrollToPosition = vi.fn();
  const onRowHidden = vi.fn();
  const onHandled = vi.fn();
  const container = document.createElement("div");
  const hook = renderHook(
    ({ request, rows: shownRows }: Props) =>
      useFocusedRow({
        request,
        rows: shownRows,
        scrollToPosition,
        container,
        onRowHidden,
        onHandled,
      }),
    { initialProps: { request: null, rows } as Props },
  );
  return { ...hook, scrollToPosition, onRowHidden, onHandled };
};

describe("useFocusedRow", () => {
  // Unmounting cancels the frames the hook waits on for a row to mount.
  afterEach(cleanup);

  /** @scenario "A dot whose row the filters hide clears the filters first" */
  it("asks for the filters to be cleared, then goes to the row once it is shown", () => {
    const { rerender, result, scrollToPosition, onRowHidden, onHandled } = setup({
      rows: [{ index: 0 }],
    });
    const request = { rowIndex: 1 };

    rerender({ request, rows: [{ index: 0 }] });
    expect(onRowHidden).toHaveBeenCalledTimes(1);
    expect(scrollToPosition).not.toHaveBeenCalled();
    expect(onHandled).not.toHaveBeenCalled();

    rerender({ request, rows: [{ index: 0 }, { index: 1 }] });
    expect(scrollToPosition).toHaveBeenCalledWith(1);
    expect(onHandled).toHaveBeenCalledTimes(1);
    expect(result.current).toBe(1);
  });

  /** @scenario "A dot whose row the filters hide clears the filters first" */
  it("gives up on a row that clearing the filters does not bring back", () => {
    const { rerender, scrollToPosition, onRowHidden, onHandled } = setup({ rows: [{ index: 0 }] });
    const request = { rowIndex: 7 };

    rerender({ request, rows: [{ index: 0 }] });
    rerender({ request, rows: [{ index: 0 }] });

    expect(onRowHidden).toHaveBeenCalledTimes(1);
    expect(onHandled).toHaveBeenCalledTimes(1);
    expect(scrollToPosition).not.toHaveBeenCalled();
  });

  /** @scenario "A clicked dot takes the reader to its row once" */
  it("hands the request back once it went to the row, and does not scroll again on new rows", () => {
    const rows = [{ index: 0 }, { index: 1 }];
    const { rerender, scrollToPosition, onHandled } = setup({ rows });
    const request = { rowIndex: 0 };

    rerender({ request, rows });
    rerender({ request, rows: [...rows, { index: 2 }] });

    expect(scrollToPosition).toHaveBeenCalledTimes(1);
    expect(onHandled).toHaveBeenCalledTimes(1);
  });
});
