// @vitest-environment jsdom
/**
 * The variables section as a form draws it over its own rows.
 * @see packages/design-system/specs/variable-mapping.feature
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { renderWithDesignSystem } from "../../../testing/index.tsx";
import { VariablesSection } from "../variables-section.tsx";

afterEach(cleanup);

describe("given a variables section with a note on one variable", () => {
  /** @scenario "A variable carries a short note beside its name" */
  it("shows the note on that row alone", () => {
    renderWithDesignSystem(
      <VariablesSection
        variables={[
          { identifier: "question", type: "str" },
          { identifier: "answer", type: "str" },
        ]}
        onChange={() => undefined}
        variableNotes={{ question: "Not in the prompt" }}
      />,
    );

    expect(screen.getByTestId("variable-note-question")).toHaveTextContent("Not in the prompt");
    expect(screen.queryByTestId("variable-note-answer")).toBeNull();
  });
});
