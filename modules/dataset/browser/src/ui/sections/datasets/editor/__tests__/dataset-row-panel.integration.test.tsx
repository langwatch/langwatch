/**
 * @vitest-environment jsdom
 * The row panel formats a cell once per value, not once per render.
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { EditorColumn } from "../../../../../behavior/use-dataset-editor-store.ts";
import type * as PanelJson from "../../../../../model/dataset-panel-json.ts";
import { DatasetRowPanel } from "../dataset-row-panel.tsx";

const formatSpy = vi.hoisted(() => vi.fn());
vi.mock("../../../../../model/dataset-panel-json.ts", async (importOriginal) => {
  const original = await importOriginal<typeof PanelJson>();
  return {
    ...original,
    formatPanelValue: (value: string) => {
      formatSpy(value);
      return original.formatPanelValue(value);
    },
  };
});

afterEach(cleanup);

const columns: EditorColumn[] = [{ id: "meta_0", name: "meta", type: "json" }];

const panel = (value: string, onNext: () => void) => (
  <DatasetRowPanel
    title="Row 1 of 1"
    record={{ id: "r0", meta: value }}
    columns={columns}
    canPrevious={false}
    canNext
    onPrevious={() => undefined}
    onNext={onNext}
    onClose={() => undefined}
    canClose={() => true}
  />
);

describe("given a row panel is open", () => {
  /** @scenario The panel formats a value only when it changes */
  it("does not format an unchanged value again when the panel re-renders", () => {
    const view = renderWithDesignSystem(panel('{"a":1}', () => undefined));
    const afterFirst = formatSpy.mock.calls.length;
    expect(afterFirst).toBeGreaterThan(0);

    view.rerender(panel('{"a":1}', () => undefined));
    expect(formatSpy.mock.calls.length).toBe(afterFirst);

    view.rerender(panel('{"a":2}', () => undefined));
    expect(formatSpy.mock.calls.length).toBeGreaterThan(afterFirst);
  });
});
