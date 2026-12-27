/**
 * @vitest-environment jsdom
 *
 * How the editor's rows give way in a narrow form.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithMonitorHost } from "../../../testing.tsx";
import { EditorRow, RowField } from "../editor-row.tsx";
import { FieldGroup } from "../field-group.tsx";

describe("given a form with no room for a label beside its controls", () => {
  /** @scenario "The form fits its column beside Langy" */
  it.each([
    { kind: "a row of controls", Row: EditorRow },
    { kind: "a field", Row: RowField },
    { kind: "a group of controls", Row: FieldGroup },
  ])("lets the controls of $kind go below the label and shrink with the form", ({ Row }) => {
    renderWithMonitorHost(
      <Row label="Check">
        <input aria-label="Exact match" />
      </Row>,
    );

    const label = screen
      .getAllByText("Check")
      .find((text) => getComputedStyle(text.parentElement!).flexWrap === "wrap");
    expect(label).toBeDefined();
    expect(getComputedStyle(label!.nextElementSibling!).minWidth).toMatch(/^0/);
  });
});
