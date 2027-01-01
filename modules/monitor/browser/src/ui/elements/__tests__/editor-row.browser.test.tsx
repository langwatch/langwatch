/**
 * The editor's rows laid out by real Chromium in a narrow and a wide form: jsdom lays nothing out.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { EditorRow, RowField } from "../editor-row.tsx";
import { FieldGroup } from "../field-group.tsx";

const ROWS = [
  { kind: "a row of controls", Row: EditorRow },
  { kind: "a field", Row: RowField },
  { kind: "a group of controls", Row: FieldGroup },
];

const UNBROKEN = {
  display: "block",
  width: "100%",
  overflow: "hidden",
  whiteSpace: "nowrap",
} as const;

/** The row in a form this wide, its control holding one line of text wider than any form here. */
function renderRow({ Row, width }: { Row: (typeof ROWS)[number]["Row"]; width: number }) {
  renderWithDesignSystem(
    <div data-testid="form" style={{ width }}>
      <Row label="Check">
        <button type="button" data-testid="control" style={UNBROKEN}>
          {"The answer names the order it is about. ".repeat(10)}
        </button>
      </Row>
    </div>,
  );
  const boxOf = (element: HTMLElement) => element.getBoundingClientRect();
  return {
    form: boxOf(screen.getByTestId("form")),
    // A group also has its label in a hidden legend, which comes first.
    label: boxOf(screen.getAllByText("Check").at(-1)!),
    control: boxOf(screen.getByTestId("control")),
  };
}

afterEach(cleanup);

describe("given a form with no room for a label beside its controls", () => {
  /** @scenario "The form fits its column beside Langy" */
  it.each(ROWS.flatMap((row) => [240, 340].map((width) => ({ ...row, width }))))(
    "puts the control of $kind below its label and inside $width px",
    ({ Row, width }) => {
      const { form, label, control } = renderRow({ Row, width });

      expect(control.top).toBeGreaterThanOrEqual(label.bottom);
      expect(control.left).toBeCloseTo(form.left, 0);
      expect(control.right).toBeCloseTo(form.right, 0);
    },
  );
});

describe("given a form with room for a label beside its controls", () => {
  /** @scenario "The form fits its column beside Langy" */
  it.each(ROWS)("keeps the control of $kind beside its label and inside the form", ({ Row }) => {
    const { form, label, control } = renderRow({ Row, width: 380 });

    expect(control.left).toBeGreaterThanOrEqual(label.right);
    expect(control.top).toBeLessThan(label.bottom);
    expect(control.right).toBeCloseTo(form.right, 0);
  });
});
