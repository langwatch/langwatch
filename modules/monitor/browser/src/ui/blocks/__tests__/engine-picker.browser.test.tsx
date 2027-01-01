/**
 * The engine tiles laid out by real Chromium in a narrow and a wide form: jsdom lays nothing out.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { ENGINE_CHOICES } from "@langwatch/monitor-contract/draft";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { EnginePicker } from "../engine-picker.tsx";

afterEach(cleanup);

const SAVED_TILE = { kind: "workflow", label: "Workflow", hint: "Runs a workflow" } as const;

/** @scenario "The form fits its column beside Langy" */
it.each([
  { width: 340, rows: [4, 3] },
  { width: 460, rows: [7] },
])("lays the engine tiles in rows of $rows inside $width px", ({ width, rows }) => {
  renderWithDesignSystem(
    <div data-testid="form" style={{ width }}>
      <EnginePicker value={null} onChange={vi.fn()} savedTile={SAVED_TILE} />
    </div>,
  );

  const form = screen.getByTestId("form").getBoundingClientRect();
  const tiles = ENGINE_CHOICES.map(({ kind }) =>
    screen.getByTestId(`engine-${kind}`).getBoundingClientRect(),
  );
  const tops = [...new Set(tiles.map(({ top }) => top))];
  expect(tops.map((top) => tiles.filter((tile) => tile.top === top).length)).toEqual(rows);
  expect(Math.min(...tiles.map(({ left }) => left))).toBeGreaterThanOrEqual(form.left - 0.5);
  expect(Math.max(...tiles.map(({ right }) => right))).toBeLessThanOrEqual(form.right + 0.5);
});
