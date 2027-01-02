/**
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { AvailableSource, FieldMapping } from "@langwatch/workflow-contract";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Variable, VariablesSection } from "../variables-section.tsx";

const mockSources: AvailableSource[] = [
  {
    id: "dataset-1",
    name: "Test Data",
    type: "dataset",
    fields: [
      { name: "input", type: "str" },
      { name: "expected_output", type: "str" },
    ],
  },
];

const renderComponent = (props: Partial<Parameters<typeof VariablesSection>[0]> = {}) => {
  const defaultProps = {
    variables: [],
    onChange: vi.fn(),
  };

  return renderWithDesignSystem(<VariablesSection {...defaultProps} {...props} />);
};

describe("VariablesSection", () => {
  afterEach(() => {
    cleanup();
  });

  describe("given the header", () => {
    it("displays Variables title by default", () => {
      renderComponent();
      expect(screen.getByText("Variables")).toBeInTheDocument();
    });

    it("displays custom title when provided", () => {
      renderComponent({ title: "Inputs" });
      expect(screen.getByText("Inputs")).toBeInTheDocument();
    });

    it("shows add button when canAddRemove is true", () => {
      renderComponent({ canAddRemove: true });
      const addButton = screen.getByRole("button");
      expect(addButton).toBeInTheDocument();
    });

    it("hides add button when canAddRemove is false", () => {
      renderComponent({ canAddRemove: false });
      expect(screen.queryByRole("button")).not.toBeInTheDocument();
    });

    it("hides add button when readOnly is true", () => {
      renderComponent({ readOnly: true });
      expect(screen.queryByRole("button")).not.toBeInTheDocument();
    });
  });

  describe("given an empty state", () => {
    it("shows empty message when no variables", () => {
      renderComponent({ variables: [] });
      expect(screen.getByText("No variables defined")).toBeInTheDocument();
    });
  });

  describe("when displaying variables", () => {
    it("renders variable list", () => {
      const variables: Variable[] = [
        { identifier: "question", type: "str" },
        { identifier: "count", type: "float" },
      ];
      renderComponent({ variables });

      expect(screen.getByText("question")).toBeInTheDocument();
      expect(screen.getByText("count")).toBeInTheDocument();
    });
  });

  describe("when adding variables", () => {
    it("calls onChange with new variable when add button clicked", async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      renderComponent({ variables: [], onChange });

      // Open the type picker menu and select "Text"
      await user.click(screen.getByTestId("add-variable-button"));
      await user.click(await screen.findByRole("menuitem", { name: /Text/ }));

      expect(onChange).toHaveBeenCalledWith([{ identifier: "input", type: "str" }]);
    });

    it("generates unique identifier when adding duplicate", async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      const variables: Variable[] = [{ identifier: "input", type: "str" }];
      renderComponent({ variables, onChange });

      // Open the type picker menu and select "Text"
      await user.click(screen.getByTestId("add-variable-button"));
      await user.click(await screen.findByRole("menuitem", { name: /Text/ }));

      expect(onChange).toHaveBeenCalledWith([
        { identifier: "input", type: "str" },
        { identifier: "input_1", type: "str" },
      ]);
    });
  });

  describe("when editing a variable name", () => {
    it("enters edit mode on click", async () => {
      const user = userEvent.setup();
      const variables: Variable[] = [{ identifier: "question", type: "str" }];
      renderComponent({ variables, onChange: vi.fn(), showMappings: false });

      // There's already a value input, so count textboxes before clicking
      const initialTextboxes = screen.getAllByRole("textbox").length;

      await user.click(screen.getByText("question"));

      // Should show an additional input field for editing name
      expect(screen.getAllByRole("textbox").length).toBe(initialTextboxes + 1);
    });

    it("updates variable on blur", async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      const variables: Variable[] = [{ identifier: "question", type: "str" }];
      renderComponent({ variables, onChange, showMappings: false });

      await user.click(screen.getByText("question"));
      // Get the edit input (not the value input)
      const inputs = screen.getAllByRole("textbox");
      const editInput = inputs.find((input) => (input as HTMLInputElement).value === "question")!;
      await user.clear(editInput);
      await user.type(editInput, "new_name");
      fireEvent.blur(editInput);

      expect(onChange).toHaveBeenCalledWith([{ identifier: "new_name", type: "str" }]);
    });

    it("normalizes spaces to underscores", async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      const variables: Variable[] = [{ identifier: "question", type: "str" }];
      renderComponent({ variables, onChange, showMappings: false });

      await user.click(screen.getByText("question"));
      const inputs = screen.getAllByRole("textbox");
      const editInput = inputs.find((input) => (input as HTMLInputElement).value === "question")!;
      await user.clear(editInput);
      await user.type(editInput, "my variable");
      fireEvent.blur(editInput);

      expect(onChange).toHaveBeenCalledWith([{ identifier: "my_variable", type: "str" }]);
    });

    it("converts to lowercase", async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      const variables: Variable[] = [{ identifier: "question", type: "str" }];
      renderComponent({ variables, onChange, showMappings: false });

      await user.click(screen.getByText("question"));
      const inputs = screen.getAllByRole("textbox");
      const editInput = inputs.find((input) => (input as HTMLInputElement).value === "question")!;
      await user.clear(editInput);
      await user.type(editInput, "MyVariable");
      fireEvent.blur(editInput);

      expect(onChange).toHaveBeenCalledWith([{ identifier: "myvariable", type: "str" }]);
    });

    it("removes dashes from identifier", async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      const variables: Variable[] = [{ identifier: "question", type: "str" }];
      renderComponent({ variables, onChange, showMappings: false });

      await user.click(screen.getByText("question"));
      const inputs = screen.getAllByRole("textbox");
      const editInput = inputs.find((input) => (input as HTMLInputElement).value === "question")!;
      await user.clear(editInput);
      await user.type(editInput, "my-custom-score");
      fireEvent.blur(editInput);

      // Dashes should be removed
      expect(onChange).toHaveBeenCalledWith([{ identifier: "mycustomscore", type: "str" }]);
    });

    it("removes special characters from identifier", async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      const variables: Variable[] = [{ identifier: "question", type: "str" }];
      renderComponent({ variables, onChange, showMappings: false });

      await user.click(screen.getByText("question"));
      const inputs = screen.getAllByRole("textbox");
      const editInput = inputs.find((input) => (input as HTMLInputElement).value === "question")!;
      await user.clear(editInput);
      await user.type(editInput, "my@score!test#123");
      fireEvent.blur(editInput);

      // Special characters should be removed
      expect(onChange).toHaveBeenCalledWith([{ identifier: "myscoretest123", type: "str" }]);
    });

    it("preserves underscores in identifier", async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      const variables: Variable[] = [{ identifier: "question", type: "str" }];
      renderComponent({ variables, onChange, showMappings: false });

      await user.click(screen.getByText("question"));
      const inputs = screen.getAllByRole("textbox");
      const editInput = inputs.find((input) => (input as HTMLInputElement).value === "question")!;
      await user.clear(editInput);
      await user.type(editInput, "my_custom_score");
      fireEvent.blur(editInput);

      // Underscores should be preserved
      expect(onChange).toHaveBeenCalledWith([{ identifier: "my_custom_score", type: "str" }]);
    });

    it("does not allow duplicate identifiers", async () => {
      const user = userEvent.setup();
      const changes: Variable[][] = [];
      const onChange = (updatedVariables: Variable[]) => {
        changes.push(updatedVariables);
      };
      const variables: Variable[] = [
        { identifier: "question", type: "str" },
        { identifier: "answer", type: "str" },
      ];
      renderComponent({ variables, onChange, showMappings: false });

      // Click on "answer" to edit
      await user.click(screen.getByText("answer"));
      const inputs = screen.getAllByRole("textbox");
      // Find the edit input (value "answer")
      const editInput = inputs.find((input) => (input as HTMLInputElement).value === "answer")!;
      await user.clear(editInput);
      await user.type(editInput, "question"); // Try to rename to existing name
      fireEvent.blur(editInput);

      // No call to onChange should ever have produced a duplicate "question".
      const everCalledWithDuplicate = changes.some(
        (updatedVariables) =>
          updatedVariables.filter((variable) => variable.identifier === "question").length > 1,
      );
      expect(everCalledWithDuplicate).toBe(false);
    });

    it("does not enter edit mode when readOnly", async () => {
      const user = userEvent.setup();
      const variables: Variable[] = [{ identifier: "question", type: "str" }];
      renderComponent({
        variables,
        onChange: vi.fn(),
        readOnly: true,
        showMappings: false,
      });

      // Count textboxes before clicking (value input exists)
      const initialTextboxes = screen.getAllByRole("textbox").length;

      await user.click(screen.getByText("question"));

      // Should NOT show an additional input field for editing
      expect(screen.getAllByRole("textbox").length).toBe(initialTextboxes);
    });
  });

  describe("when removing variables", () => {
    it("shows delete button when canAddRemove is true", () => {
      const variables: Variable[] = [{ identifier: "question", type: "str" }];
      renderComponent({ variables, onChange: vi.fn(), canAddRemove: true });

      expect(screen.getByTestId("remove-variable-question")).toBeInTheDocument();
    });

    it("hides delete button when canAddRemove is false", () => {
      const variables: Variable[] = [{ identifier: "question", type: "str" }];
      renderComponent({ variables, onChange: vi.fn(), canAddRemove: false });

      // No add button and no delete button (the type selector button stays)
      expect(screen.queryByTestId("add-variable-button")).not.toBeInTheDocument();
      expect(screen.queryByTestId("remove-variable-question")).not.toBeInTheDocument();
    });

    it("calls onChange without the removed variable", async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      const variables: Variable[] = [
        { identifier: "question", type: "str" },
        { identifier: "context", type: "str" },
      ];
      renderComponent({ variables, onChange });

      await user.click(screen.getByTestId("remove-variable-question"));

      expect(onChange).toHaveBeenCalledWith([{ identifier: "context", type: "str" }]);
    });

    // specs/prompts/locked-input-variable.feature: the default "input"
    // variable is not special-cased by the component - nothing here locks
    // it, so an LLM-judge prompt that only needs response/context can drop
    // the unused "input" instead of mapping a value it never reads.
    describe("given the default input variable, with no lockedVariables set", () => {
      let user: ReturnType<typeof userEvent.setup>;
      let onChange: NonNullable<Parameters<typeof VariablesSection>[0]["onChange"]>;
      let variables: Variable[];

      beforeEach(() => {
        user = userEvent.setup();
        onChange = vi.fn<NonNullable<Parameters<typeof VariablesSection>[0]["onChange"]>>();
        variables = [{ identifier: "input", type: "str" }];
      });

      /** @scenario Input variable can be deleted like any other */
      it("removes the input variable like any other variable", async () => {
        renderComponent({ variables, onChange });

        await user.click(screen.getByTestId("remove-variable-input"));

        expect(onChange).toHaveBeenCalledWith([]);
      });

      /** @scenario Input variable can be renamed */
      it("renames the input variable", async () => {
        renderComponent({ variables, onChange, showMappings: false });

        await user.click(screen.getByText("input"));
        const inputs = screen.getAllByRole("textbox");
        const editInput = inputs.find((el) => (el as HTMLInputElement).value === "input")!;
        await user.clear(editInput);
        await user.type(editInput, "response");
        fireEvent.blur(editInput);

        expect(onChange).toHaveBeenCalledWith([{ identifier: "response", type: "str" }]);
      });
    });
  });

  describe("given the mapping UI", () => {
    it("shows mapping dropdown when showMappings is true", () => {
      const variables: Variable[] = [{ identifier: "question", type: "str" }];
      renderComponent({
        variables,
        onChange: vi.fn(),
        showMappings: true,
        availableSources: mockSources,
      });

      // Should show the = sign
      expect(screen.getByText("=")).toBeInTheDocument();
    });

    it("shows value input (not mapping) when showMappings is false", () => {
      const variables: Variable[] = [{ identifier: "question", type: "str" }];
      renderComponent({
        variables,
        onChange: vi.fn(),
        showMappings: false,
      });

      // Should STILL show the = sign
      expect(screen.getByText("=")).toBeInTheDocument();
      // Should show a simple value input (textbox exists)
      expect(screen.getByRole("textbox")).toBeInTheDocument();
    });

    describe("when a variable has a multiline value", () => {
      /** @scenario "A variable value opens one line tall and grows with its text" */
      it("renders the value as a one-line text area that grows with its text", () => {
        const variables: Variable[] = [{ identifier: "question", type: "str" }];
        renderComponent({
          variables,
          onChange: vi.fn(),
          values: { question: "line one\nline two\nline three" },
          showMappings: false,
        });

        const valueInput = screen.getByTestId("variable-value-input-question");
        expect(valueInput.tagName).toBe("TEXTAREA");
        expect(valueInput).toHaveAttribute("rows", "1");
        expect(valueInput).toHaveValue("line one\nline two\nline three");
        // Growing is the browser's job once the field asks for it; what the row
        // owns is the ask, the height it stops growing at, and the mono type.
        const style = window.getComputedStyle(valueInput);
        expect(style.resize).toBe("none");
        expect(style.minHeight).toBe("32px");
        expect(style.maxHeight).toBe("240px");
        expect(style.fontFamily).toContain("mono");
      });
    });

    it("displays mapping value when mapped", () => {
      const variables: Variable[] = [{ identifier: "question", type: "str" }];
      const mappings: Record<string, FieldMapping> = {
        question: { type: "source", sourceId: "dataset-1", path: ["input"] },
      };
      renderComponent({
        variables,
        onChange: vi.fn(),
        showMappings: true,
        availableSources: mockSources,
        mappings,
      });

      // Should show a tag with the friendly source name and field name
      expect(screen.getByTestId("source-mapping-tag")).toBeInTheDocument();
      expect(screen.getByText("Test Data.input")).toBeInTheDocument();
    });
  });

  describe("given the type selector on the icon", () => {
    /** @scenario The type selector shows its type label as an outline button */
    it("shows the type label as an outline button", () => {
      const variables: Variable[] = [{ identifier: "question", type: "str" }];
      renderComponent({
        variables,
        onChange: vi.fn(),
        showMappings: false,
      });

      const typeButton = screen.getByTestId("variable-type-select-question");
      // The type name is shown next to the icon, and it is a real button
      expect(typeButton).toHaveTextContent("Text");
      expect(typeButton.tagName).toBe("BUTTON");
    });

    /** @scenario Change variable type via the type selector */
    it("changes the type when picking from the menu", async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      const variables: Variable[] = [{ identifier: "question", type: "str" }];
      renderComponent({
        variables,
        onChange,
        showMappings: false,
      });

      await user.click(screen.getByTestId("variable-type-select-question"));
      await user.click(screen.getByTestId("field-type-option-float"));

      expect(onChange).toHaveBeenCalledWith([{ identifier: "question", type: "float" }]);
    });

    it("shows the type label without a button in read-only mode", () => {
      const variables: Variable[] = [{ identifier: "question", type: "str" }];
      renderComponent({
        variables,
        onChange: vi.fn(),
        showMappings: false,
        readOnly: true,
      });

      const typeDisplay = screen.getByTestId("variable-type-select-question");
      expect(typeDisplay).toHaveTextContent("Text");
      expect(typeDisplay.tagName).not.toBe("BUTTON");
    });
  });

  describe("given runtime values (values and onValueChange props)", () => {
    it("displays value in the input field when values prop is provided", () => {
      const variables: Variable[] = [{ identifier: "question", type: "str" }];
      renderComponent({
        variables,
        onChange: vi.fn(),
        values: { question: "test value" },
        showMappings: false,
      });

      const inputs = screen.getAllByRole("textbox");
      const valueInput = inputs.find((input) => (input as HTMLInputElement).value === "test value");
      expect(valueInput).toBeInTheDocument();
    });

    it("calls onValueChange when user types in value input", async () => {
      const user = userEvent.setup();
      const onValueChange = vi.fn();
      const variables: Variable[] = [{ identifier: "question", type: "str" }];

      renderComponent({
        variables,
        onChange: vi.fn(),
        values: {},
        onValueChange,
        showMappings: false,
      });

      // Find the value input (after the = sign)
      const inputs = screen.getAllByRole("textbox");
      // The value input should be the one without a value (empty)
      const valueInput = inputs.find((input) => (input as HTMLInputElement).value === "");
      expect(valueInput).toBeDefined();
      if (!valueInput) return;

      await user.type(valueInput, "hello");
      expect(onValueChange).toHaveBeenCalled();
      // Should be called with identifier and new value
      expect(onValueChange).toHaveBeenCalledWith("question", expect.any(String));
    });

    it("displays multiple variable values correctly", () => {
      const variables: Variable[] = [
        { identifier: "input", type: "str" },
        { identifier: "count", type: "float" },
      ];
      renderComponent({
        variables,
        onChange: vi.fn(),
        values: { input: "hello", count: "42" },
        showMappings: false,
      });

      const inputs = screen.getAllByRole("textbox");
      const helloInput = inputs.find((input) => (input as HTMLInputElement).value === "hello");
      const countInput = inputs.find((input) => (input as HTMLInputElement).value === "42");

      expect(helloInput).toBeInTheDocument();
      expect(countInput).toBeInTheDocument();
    });

    it("shows empty input when no value provided for variable", () => {
      const variables: Variable[] = [{ identifier: "question", type: "str" }];
      renderComponent({
        variables,
        onChange: vi.fn(),
        values: {}, // No value for question
        showMappings: false,
      });

      const inputs = screen.getAllByRole("textbox");
      // Should have at least one input (the value input)
      expect(inputs.length).toBeGreaterThan(0);
    });
  });

  describe("given locked variables", () => {
    it("hides delete button for locked variables", () => {
      const variables: Variable[] = [
        { identifier: "input", type: "str" },
        { identifier: "context", type: "str" },
      ];
      renderComponent({
        variables,
        lockedVariables: new Set(["input"]),
        canAddRemove: true,
      });

      // Input should not have a delete button
      expect(screen.queryByTestId("remove-variable-input")).not.toBeInTheDocument();

      // Context should still have a delete button
      expect(screen.getByTestId("remove-variable-context")).toBeInTheDocument();
    });

    it("prevents editing locked variable name", () => {
      const variables: Variable[] = [{ identifier: "input", type: "str" }];
      renderComponent({
        variables,
        lockedVariables: new Set(["input"]),
      });

      // The variable name should not be clickable (readOnly)
      const nameElement = screen.getByTestId("variable-name-input");
      // It should have default cursor since it's locked
      expect(nameElement).toHaveStyle({ cursor: "default" });
    });

    it("shows info icon for variables with info tooltip", async () => {
      const variables: Variable[] = [{ identifier: "input", type: "str" }];
      renderComponent({
        variables,
        variableInfo: {
          input: "This is the user message input",
        },
      });

      // Should show info icon
      expect(screen.getByTestId("variable-info-input")).toBeInTheDocument();
    });

    it("does not show info icon when no tooltip provided", () => {
      const variables: Variable[] = [{ identifier: "input", type: "str" }];
      renderComponent({
        variables,
        variableInfo: {},
      });

      // Should not show info icon
      expect(screen.queryByTestId("variable-info-input")).not.toBeInTheDocument();
    });
  });

  describe("given disabled mappings", () => {
    it("hides mapping input when disabled", () => {
      const variables: Variable[] = [{ identifier: "input", type: "str" }];
      renderComponent({
        variables,
        showMappings: true,
        disabledMappings: new Set(["input"]),
        availableSources: mockSources,
      });

      // Variable name should still be shown
      expect(screen.getByTestId("variable-name-input")).toBeInTheDocument();
      // But mapping input should NOT be shown (no = sign or input field)
      expect(screen.queryByText("=")).not.toBeInTheDocument();
    });

    it("shows info icon with tooltip when variableInfo provided for disabled mapping", () => {
      const variables: Variable[] = [{ identifier: "input", type: "str" }];
      renderComponent({
        variables,
        showMappings: true,
        disabledMappings: new Set(["input"]),
        variableInfo: {
          input: "Value comes from conversation tab",
        },
        availableSources: mockSources,
      });

      // Should show the info icon for the disabled variable
      expect(screen.getByTestId("variable-info-input")).toBeInTheDocument();
    });

    it("shows mapping input only for non-disabled variables", () => {
      const variables: Variable[] = [
        { identifier: "input", type: "str" },
        { identifier: "context", type: "str" },
      ];
      renderComponent({
        variables,
        showMappings: true,
        disabledMappings: new Set(["input"]),
        availableSources: mockSources,
      });

      // Both variable names should be shown
      expect(screen.getByTestId("variable-name-input")).toBeInTheDocument();
      expect(screen.getByTestId("variable-name-context")).toBeInTheDocument();

      // Only one = sign should be shown (for context, not input)
      const equalSigns = screen.getAllByText("=");
      expect(equalSigns).toHaveLength(1);
    });
  });
});

describe("VariablesSection keyboard and focus", () => {
  afterEach(() => {
    cleanup();
  });

  const three: Variable[] = [
    { identifier: "a", type: "str" },
    { identifier: "b", type: "str" },
    { identifier: "c", type: "str" },
  ];

  /** @scenario "Name edit keys do not submit or close the containing drawer" */
  it("commits once on Enter and cancels on Escape without submitting the form", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    const onChange = vi.fn();
    renderWithDesignSystem(
      <form onSubmit={onSubmit}>
        <VariablesSection variables={[{ identifier: "a", type: "str" }]} onChange={onChange} />
      </form>,
    );

    await user.click(screen.getByTestId("variable-name-a"));
    const input = screen.getByTestId("variable-name-input-a");
    await user.clear(input);
    await user.type(input, "z{Enter}");
    expect(onChange).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId("variable-name-a"));
    await user.type(screen.getByTestId("variable-name-input-a"), "q{Escape}");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId("variable-name-a")).toHaveFocus());
  });

  /** @scenario "Deleting a variable keeps keyboard focus in the section" */
  it("moves focus to the next name, then to Add when the list empties", async () => {
    const user = userEvent.setup();
    const onMappingChange = vi.fn();
    const view = renderWithDesignSystem(
      <VariablesSection variables={three} onChange={vi.fn()} onMappingChange={onMappingChange} />,
    );

    await user.click(screen.getByTestId("remove-variable-b"));
    await waitFor(() => expect(screen.getByTestId("variable-name-c")).toHaveFocus());
    expect(onMappingChange).toHaveBeenCalledTimes(1);
    expect(onMappingChange).toHaveBeenCalledWith("b", undefined);

    view.rerender(
      <VariablesSection variables={[{ identifier: "a", type: "str" }]} onChange={vi.fn()} />,
    );
    await user.click(screen.getByTestId("remove-variable-a"));
    view.rerender(<VariablesSection variables={[]} onChange={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("add-variable-button")).toHaveFocus());
  });
});
