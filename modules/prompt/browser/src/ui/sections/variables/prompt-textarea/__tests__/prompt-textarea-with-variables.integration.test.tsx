import { DesignSystemProvider } from "@langwatch/design-system/provider";
/**
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { AvailableSource } from "@langwatch/design-system/variable-mapping";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { forwardRef, useReducer } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Variable } from "../../variables-section.tsx";
import { renderLiquidText } from "../components/liquid-highlight.tsx";
import { PromptTextAreaWithVariables } from "../prompt-textarea-with-variables.tsx";

// Mock rich-textarea since jsdom doesn't support getBoundingClientRect properly
vi.mock("rich-textarea", () => ({
  RichTextarea: forwardRef<
    HTMLTextAreaElement,
    {
      value?: string;
      onChange?: (e: React.ChangeEvent<HTMLTextAreaElement>) => void;
      onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
      onSelectionChange?: (pos: { focused: boolean }) => void;
      placeholder?: string;
      disabled?: boolean;
      autoHeight?: boolean;
      style?: React.CSSProperties;
      children?: (value: string) => React.ReactNode;
      onFocus?: (e: React.FocusEvent<HTMLTextAreaElement>) => void;
      onBlur?: (e: React.FocusEvent<HTMLTextAreaElement>) => void;
      "data-role"?: string;
    }
  >(
    (
      {
        children: _children,
        autoHeight: _autoHeight,
        onSelectionChange: _onSelectionChange,
        "data-role": dataRole,
        ...props
      },
      ref,
    ) => {
      // Simple textarea that mimics RichTextarea behavior
      return <textarea ref={ref} data-role={dataRole} {...props} />;
    },
  ),
}));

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

const mockVariables: Variable[] = [
  { identifier: "question", type: "str" },
  { identifier: "context", type: "str" },
];

const renderComponent = (
  props: Partial<Parameters<typeof PromptTextAreaWithVariables>[0]> = {},
) => {
  const defaultProps = {
    value: "",
    onChange: vi.fn(),
  };

  return renderWithDesignSystem(<PromptTextAreaWithVariables {...defaultProps} {...props} />);
};

describe("PromptTextAreaWithVariables", () => {
  afterEach(() => {
    cleanup();
  });

  describe("when rendering", () => {
    it("renders textarea with placeholder", () => {
      renderComponent({ placeholder: "Enter your prompt..." });
      expect(screen.getByPlaceholderText("Enter your prompt...")).toBeInTheDocument();
    });

    it("renders with initial value", () => {
      renderComponent({ value: "Hello world" });
      expect(screen.getByDisplayValue("Hello world")).toBeInTheDocument();
    });

    it("renders variables in text", () => {
      renderComponent({
        value: "Hello {{question}}",
        variables: mockVariables,
      });
      expect(screen.getByDisplayValue("Hello {{question}}")).toBeInTheDocument();
    });
  });

  describe("when inputting text", () => {
    it("calls onChange when typing (debounced)", async () => {
      vi.useFakeTimers();
      const onChange = vi.fn();
      renderComponent({ onChange });

      const textarea = screen.getByRole("textbox");
      fireEvent.change(textarea, {
        target: { value: "Hello", selectionStart: 5 },
      });

      // onChange is debounced, so advance timers
      vi.advanceTimersByTime(200);

      expect(onChange).toHaveBeenCalledWith("Hello");
      vi.useRealTimers();
    });
  });

  describe("when the textarea loses focus right after typing", () => {
    /** @scenario "Typing then saving at once keeps the last characters" */
    it("flushes the pending debounced change", () => {
      vi.useFakeTimers();
      const onChange = vi.fn();
      renderComponent({ onChange });

      const textarea = screen.getByRole("textbox");
      fireEvent.change(textarea, {
        target: { value: "t62 prompt v1 for {{input}}", selectionStart: 27 },
      });
      fireEvent.blur(textarea);

      expect(onChange).toHaveBeenCalledWith("t62 prompt v1 for {{input}}");
      vi.useRealTimers();
    });
  });

  describe("given variable warnings", () => {
    it("shows warning for undefined variables", () => {
      renderComponent({
        value: "Hello {{undefined_var}}",
        variables: [], // No variables defined
      });

      // Look for the specific warning text
      const warning = screen.getByText(/Undefined variables:/);
      expect(warning).toBeInTheDocument();
      expect(warning.textContent).toContain("undefined_var");
    });

    it("does not show warning for defined variables", () => {
      renderComponent({
        value: "Hello {{question}}",
        variables: mockVariables,
      });

      expect(screen.queryByText(/Undefined variables:/)).not.toBeInTheDocument();
    });
  });

  describe("given the add variable button", () => {
    it("shows Add variable button on hover when enabled", async () => {
      const user = userEvent.setup();
      const { container } = renderComponent({ showAddContextButton: true });

      // Hover over the container
      const textareaContainer = container.firstChild as HTMLElement;
      await user.hover(textareaContainer);

      await waitFor(() => {
        expect(screen.getByText("Add variable")).toBeInTheDocument();
      });
    });

    it("does not show Add variable button when disabled", async () => {
      const user = userEvent.setup();
      const { container } = renderComponent({
        showAddContextButton: true,
        disabled: true,
      });

      const textareaContainer = container.firstChild as HTMLElement;
      await user.hover(textareaContainer);

      // Should not show the button when textarea is disabled
      expect(screen.queryByText("Add variable")).not.toBeInTheDocument();
    });

    it("hides Add variable button when showAddContextButton is false", async () => {
      const user = userEvent.setup();
      const { container } = renderComponent({ showAddContextButton: false });

      const textareaContainer = container.firstChild as HTMLElement;
      await user.hover(textareaContainer);

      expect(screen.queryByText("Add variable")).not.toBeInTheDocument();
    });

    /** @scenario The add-variable and add-logic buttons sit on a solid background */
    it("renders Add logic and Add variable inside a single solid pill wrapper", async () => {
      const user = userEvent.setup();
      const { container } = renderComponent({ showAddContextButton: true });

      const textareaContainer = container.firstChild as HTMLElement;
      await user.hover(textareaContainer);

      const pill = await screen.findByTestId("add-context-buttons");
      // Both buttons share the same solid background wrapper so the message
      // text behind them cannot bleed through the labels.
      expect(within(pill).getByText("Add logic")).toBeInTheDocument();
      expect(within(pill).getByText("Add variable")).toBeInTheDocument();
    });
  });

  describe("given the {{ trigger and menu behavior", () => {
    // Note: Menu rendering tests are limited in jsdom since Portal renders outside component tree
    // These tests focus on component setup and callback wiring

    it("accepts all props needed for variable insertion menu", () => {
      const onChange = vi.fn();
      const onCreateVariable = vi.fn();

      renderComponent({
        value: "{{test",
        onChange,
        variables: mockVariables,
        onCreateVariable,
        availableSources: mockSources,
      });

      // Component renders without errors
      expect(screen.getByRole("textbox")).toBeInTheDocument();
    });

    it("calls onChange when text changes (debounced)", () => {
      vi.useFakeTimers();
      const onChange = vi.fn();
      renderComponent({ onChange });

      const textarea = screen.getByRole("textbox");
      fireEvent.change(textarea, {
        target: { value: "{{test", selectionStart: 6 },
      });

      // onChange is debounced
      vi.advanceTimersByTime(200);

      expect(onChange).toHaveBeenCalledWith("{{test");
      vi.useRealTimers();
    });

    it("handles value with complete variable (no menu needed)", () => {
      const onChange = vi.fn();
      renderComponent({
        value: "{{question}}",
        onChange,
        variables: mockVariables,
      });

      // Component renders correctly with complete variable
      expect(screen.getByDisplayValue("{{question}}")).toBeInTheDocument();
    });
  });

  describe("given variable creation callbacks", () => {
    it("accepts onCreateVariable callback", () => {
      const onCreateVariable = vi.fn();

      // Should render without errors
      renderComponent({
        availableSources: mockSources,
        variables: [],
        onCreateVariable,
        onChange: vi.fn(),
      });

      expect(screen.getByRole("textbox")).toBeInTheDocument();
    });

    it("accepts onSetVariableMapping callback", () => {
      const onSetVariableMapping = vi.fn();

      renderComponent({
        availableSources: mockSources,
        variables: mockVariables,
        onSetVariableMapping,
        onChange: vi.fn(),
      });

      expect(screen.getByRole("textbox")).toBeInTheDocument();
    });
  });

  describe("given a disabled state", () => {
    it("textarea is disabled when disabled prop is true", () => {
      renderComponent({ disabled: true });
      expect(screen.getByRole("textbox")).toBeDisabled();
    });
  });

  describe("when handling keyboard input", () => {
    let textarea: HTMLElement;

    beforeEach(() => {
      renderComponent({ onChange: vi.fn(), variables: mockVariables });
      textarea = screen.getByRole("textbox");
    });

    it("handles Escape key without error when menu is not open", () => {
      // Press Escape when no menu is open
      fireEvent.keyDown(textarea, { key: "Escape" });

      // Component should handle without errors
      expect(screen.getByRole("textbox")).toBeInTheDocument();
    });

    it("handles arrow keys without error", () => {
      // Arrow keys shouldn't cause errors
      fireEvent.keyDown(textarea, { key: "ArrowDown" });
      fireEvent.keyDown(textarea, { key: "ArrowUp" });

      expect(screen.getByRole("textbox")).toBeInTheDocument();
    });
  });

  describe("given debouncing behavior", () => {
    it("updates local value immediately on typing", () => {
      const onChange = vi.fn();
      renderComponent({ onChange });

      const textarea = screen.getByRole("textbox");
      fireEvent.change(textarea, {
        target: { value: "Hello", selectionStart: 5 },
      });

      // Local value updates immediately (visible in textarea)
      expect(screen.getByDisplayValue("Hello")).toBeInTheDocument();
    });

    it("debounces onChange calls - not called before delay", () => {
      vi.useFakeTimers();
      const onChange = vi.fn();
      renderComponent({ onChange });

      const textarea = screen.getByRole("textbox");

      // Type multiple characters quickly
      fireEvent.change(textarea, { target: { value: "H", selectionStart: 1 } });
      fireEvent.change(textarea, {
        target: { value: "He", selectionStart: 2 },
      });
      fireEvent.change(textarea, {
        target: { value: "Hel", selectionStart: 3 },
      });

      // Before debounce delay, onChange should NOT be called yet
      expect(onChange).not.toHaveBeenCalled();

      // Fast forward past debounce delay
      vi.advanceTimersByTime(200);

      // Now it should be called with the final value
      expect(onChange).toHaveBeenCalledWith("Hel");

      vi.useRealTimers();
    });

    it("does not sync external value while typing", () => {
      vi.useFakeTimers();
      const onChange = vi.fn();
      const { rerender } = renderWithDesignSystem(
        <PromptTextAreaWithVariables value="initial" onChange={onChange} />,
      );

      const textarea = screen.getByRole("textbox");

      // Start typing
      fireEvent.change(textarea, {
        target: { value: "typed", selectionStart: 5 },
      });

      // External value changes while typing
      rerender(<PromptTextAreaWithVariables value="external" onChange={onChange} />);

      // Should keep the typed value, not sync external (within typing window)
      expect(screen.getByDisplayValue("typed")).toBeInTheDocument();

      // After sync delay (300ms + buffer), external value should be respected on next rerender
      vi.advanceTimersByTime(400);

      rerender(<PromptTextAreaWithVariables value="external2" onChange={onChange} />);

      expect(screen.getByDisplayValue("external2")).toBeInTheDocument();

      vi.useRealTimers();
    });
  });

  describe("when syncing the external value", () => {
    it("syncs external value when not typing", async () => {
      const onChange = vi.fn();
      const { rerender } = renderWithDesignSystem(
        <PromptTextAreaWithVariables value="initial" onChange={onChange} />,
      );

      expect(screen.getByDisplayValue("initial")).toBeInTheDocument();

      // Update external value
      rerender(<PromptTextAreaWithVariables value="updated" onChange={onChange} />);

      expect(screen.getByDisplayValue("updated")).toBeInTheDocument();
    });
  });

  describe("given the role prop", () => {
    it("sets data-role attribute on textarea", () => {
      renderComponent({ role: "system" });

      const textarea = screen.getByRole("textbox");
      expect(textarea).toHaveAttribute("data-role", "system");
    });

    it("does not set data-role when role is undefined", () => {
      renderComponent({});

      const textarea = screen.getByRole("textbox");
      expect(textarea).not.toHaveAttribute("data-role");
    });
  });

  describe("given borderless mode", () => {
    it("renders without errors in borderless mode", () => {
      renderComponent({ borderless: true });
      expect(screen.getByRole("textbox")).toBeInTheDocument();
    });

    it("renders without errors when fillHeight is true", () => {
      renderComponent({ borderless: true, fillHeight: true });
      expect(screen.getByRole("textbox")).toBeInTheDocument();
    });
  });

  describe("given the add variable button's behavior", () => {
    it("clicking Add variable button does not crash", async () => {
      const user = userEvent.setup();
      const { container } = renderComponent({
        showAddContextButton: true,
        availableSources: mockSources,
        variables: mockVariables,
      });

      // Hover to show button
      const textareaContainer = container.firstChild as HTMLElement;
      await user.hover(textareaContainer);

      await waitFor(() => {
        expect(screen.getByText("Add variable")).toBeInTheDocument();
      });

      const addButton = screen.getByText("Add variable");

      // Click should not crash
      await user.click(addButton);

      // Component should remain functional
      expect(screen.getByRole("textbox")).toBeInTheDocument();
    });
  });

  describe("when highlighting variables", () => {
    it("does not show warning when all variables are defined", () => {
      renderComponent({
        value: "Hello {{question}} and {{context}}",
        variables: mockVariables,
      });

      expect(screen.queryByText(/Undefined variables:/)).not.toBeInTheDocument();
    });

    it("shows warning for partially undefined variables", () => {
      renderComponent({
        value: "Hello {{question}} and {{unknown}}",
        variables: mockVariables,
      });

      const warning = screen.getByText(/Undefined variables:/);
      expect(warning).toBeInTheDocument();
      expect(warning.textContent).toContain("unknown");
      expect(warning.textContent).not.toContain("question");
    });

    /** @scenario "What a raw or a comment block holds is text" */
    it("neither warns of nor highlights a variable inside a raw or a comment block", () => {
      const value = "{% raw %}{{ shown }}{% endraw %}{% comment %}{{ note }}{% endcomment %}";
      renderComponent({ value, variables: [] });
      const nodes = renderLiquidText({
        text: value,
        isKnownVariable: () => false,
        borderless: false,
      });

      expect(screen.queryByText(/Undefined variables:/)).not.toBeInTheDocument();
      expect(nodes?.filter((node) => typeof node === "string")).toEqual([
        "{{ shown }}",
        "{{ note }}",
      ]);
    });

    it("shows warning for multiple undefined variables", () => {
      renderComponent({
        value: "{{foo}} and {{bar}}",
        variables: [],
      });

      const warning = screen.getByText(/Undefined variables:/);
      expect(warning.textContent).toContain("foo");
      expect(warning.textContent).toContain("bar");
    });
  });

  describe("when detecting the menu trigger", () => {
    it("does not trigger menu for complete variables", () => {
      const onChange = vi.fn();
      renderComponent({
        value: "{{question}}",
        onChange,
        variables: mockVariables,
        availableSources: mockSources,
      });

      // Component should render without opening menu
      expect(screen.getByRole("textbox")).toBeInTheDocument();
    });

    it("does not trigger menu when cursor is not after {{", () => {
      const onChange = vi.fn();
      renderComponent({ onChange, availableSources: mockSources });

      const textarea = screen.getByRole("textbox");
      // Type text without {{ trigger
      fireEvent.change(textarea, {
        target: { value: "Hello world", selectionStart: 11 },
      });

      // Component should render without menu issues
      expect(screen.getByDisplayValue("Hello world")).toBeInTheDocument();
    });
  });

  describe("when typing the closing braces of an unknown variable", () => {
    /** @scenario Create suggestion persists after typing the closing braces */
    it("keeps the insertion menu open offering create", async () => {
      const onCreateVariable = vi.fn();
      renderComponent({
        variables: [],
        onCreateVariable,
        availableSources: [],
      });

      const textarea = screen.getByRole("textbox");
      fireEvent.change(textarea, {
        target: { value: "{{myvar}}", selectionStart: 9 },
      });

      expect(await screen.findByText(/Create variable/)).toBeInTheDocument();
    });

    /** @scenario Creating from the persisted menu fixes the reference */
    it("creates the variable from the persisted menu", async () => {
      const onCreateVariable = vi.fn();
      renderComponent({
        variables: [],
        onCreateVariable,
        availableSources: [],
      });

      const textarea = screen.getByRole("textbox");
      fireEvent.change(textarea, {
        target: { value: "{{myvar}}", selectionStart: 9 },
      });

      const createOption = await screen.findByText(/Create variable/);
      fireEvent.click(createOption);

      expect(onCreateVariable).toHaveBeenCalledWith({
        identifier: "myvar",
        type: "str",
      });
      await waitFor(() => {
        expect(screen.queryByText(/Create variable/)).not.toBeInTheDocument();
      });
    });

    /** @scenario Menu does not persist for known variables after closing braces */
    it("closes the menu after completing a known variable", async () => {
      const onCreateVariable = vi.fn();
      renderComponent({
        variables: mockVariables,
        onCreateVariable,
        availableSources: [],
      });

      const textarea = screen.getByRole("textbox");
      fireEvent.change(textarea, {
        target: { value: "{{question}}", selectionStart: 12 },
      });

      // Defer past the menu's setTimeout(0) open window
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(screen.queryByText(/Create variable/)).not.toBeInTheDocument();
    });
  });

  describe("when the prompt references undefined variables", () => {
    /** @scenario Variable-not-found banner offers a Create action */
    it("shows the banner with a Create button for the first missing variable", () => {
      renderComponent({
        value: "Judge this: {{response}}",
        variables: [],
        onCreateVariable: vi.fn(),
      });

      const banner = screen.getByTestId("undefined-variables-banner");
      expect(banner).toHaveTextContent("Undefined variables: response");
      expect(screen.getByTestId("create-missing-variable-button")).toHaveTextContent(
        'Create "response"',
      );
    });

    /** @scenario Create button defines the missing variable */
    it("creates the missing variable when the Create button is clicked", () => {
      const onCreateVariable = vi.fn();
      renderComponent({
        value: "Judge this: {{response}}",
        variables: [],
        onCreateVariable,
      });

      fireEvent.click(screen.getByTestId("create-missing-variable-button"));

      expect(onCreateVariable).toHaveBeenCalledWith({
        identifier: "response",
        type: "str",
      });
    });

    /** @scenario Create resolves one missing variable at a time */
    it("creates only the first missing variable when several are missing", () => {
      const onCreateVariable = vi.fn();
      renderComponent({
        value: "{{query}} with {{context}}",
        variables: [],
        onCreateVariable,
      });

      fireEvent.click(screen.getByTestId("create-missing-variable-button"));

      expect(onCreateVariable).toHaveBeenCalledTimes(1);
      expect(onCreateVariable).toHaveBeenCalledWith({
        identifier: "query",
        type: "str",
      });
    });

    it("hides the Create button when no creation callback is provided", () => {
      renderComponent({
        value: "Judge this: {{response}}",
        variables: [],
      });

      expect(screen.getByTestId("undefined-variables-banner")).toBeInTheDocument();
      expect(screen.queryByTestId("create-missing-variable-button")).not.toBeInTheDocument();
    });

    /** @scenario Error banner never covers the last line of the prompt */
    it("reserves bottom padding on the textarea while the banner shows, including on focus", () => {
      renderComponent({
        value: "line one\n{{missing}}",
        variables: [],
        onCreateVariable: vi.fn(),
      });

      const textarea = screen.getByRole("textbox");
      // jsdom reports offsetHeight 0, so the 28px floor applies.
      expect(textarea.style.paddingBottom).toBe("28px");

      // Focusing rewrites the padding shorthand for the thicker border -
      // the banner reservation must survive it (this was the bug: the
      // last line was only covered while actually typing).
      fireEvent.focus(textarea);
      expect(textarea.style.paddingBottom).toBe("28px");

      fireEvent.blur(textarea);
      expect(textarea.style.paddingBottom).toBe("28px");
    });

    /** @scenario An undefined variable is flagged without crashing the page */
    it("does not re-measure the banner on every parent re-render when the invalid-variable set is unchanged", () => {
      // Regression: the banner useLayoutEffect depended on the `invalidVariables` array
      // identity. The prompt editor rebuilds the variables array on every render, so the effect
      // re-ran and called setState on every render, which churned the commit phase into React's
      // "Maximum update depth exceeded" crash (it threw the page to the top-level error
      // boundary).
      function Harness() {
        const [, forceRerender] = useReducer((n: number) => n + 1, 0);
        // Mirrors PromptMessagesEditor: a brand-new array (and objects) each render.
        const variables: Variable[] = [{ identifier: "question", type: "str" }];
        return (
          <DesignSystemProvider forcedTheme="light">
            <button type="button" data-testid="rerender" onClick={() => forceRerender()}>
              rerender
            </button>
            <PromptTextAreaWithVariables
              value="Judge this: {{response}}"
              onChange={vi.fn()}
              variables={variables}
            />
          </DesignSystemProvider>
        );
      }

      render(<Harness />);

      // `response` is undefined, so the banner is mounted. Spy on the exact node
      // the layout effect measures, so we count only its reads (not Chakra's).
      const banner = screen.getByTestId("undefined-variables-banner");
      let bannerHeightReads = 0;
      Object.defineProperty(banner, "offsetHeight", {
        configurable: true,
        get() {
          bannerHeightReads += 1;
          return 24;
        },
      });

      // Re-render the parent repeatedly; each pass hands down a fresh variables
      // array, exactly as the real editor does on every render.
      for (let i = 0; i < 5; i += 1) {
        fireEvent.click(screen.getByTestId("rerender"));
      }

      // This proves the proximate cause is gone: with the invalid-variable set
      // unchanged, the layout effect no longer re-measures and re-setStates on
      // every render (pre-fix this was 5, one per render). The literal "Maximum
      // update depth" throw needs the full app re-render storm to manifest, so
      // the eliminated per-render churn is the faithful, deterministic proxy.
      expect(bannerHeightReads).toBe(0);
    });

    /** @scenario The prompt gives back the room of an undefined-variables warning that went */
    it("has the field measure itself again once the warning is gone", () => {
      const fieldWith = (variables: Variable[]) => (
        <PromptTextAreaWithVariables
          value="Judge this: {{response}}"
          variables={variables}
          onChange={vi.fn()}
          onCreateVariable={vi.fn()}
        />
      );
      const { rerender } = renderWithDesignSystem(fieldWith([]));
      const textarea = screen.getByRole("textbox");
      textarea.style.height = "100px";

      rerender(fieldWith([{ identifier: "response", type: "str" }]));
      expect(screen.queryByTestId("undefined-variables-banner")).toBeNull();
      expect(textarea.style.height).toBe("101px");
    });

    /** @scenario The undefined-variables warning stays clear of the prompt after a resize */
    it("re-measures the banner on a resize even when the invalid-variable set is unchanged", () => {
      // Review follow-up: keying the measurement on the name set alone goes
      // stale when the SAME warning text reflows taller - the resizable prompt
      // panel narrows and the names wrap onto another line without changing the
      // set. A ResizeObserver re-measures on that layout change so the reserved
      // padding tracks the real height and never covers the last prompt line.
      const observerCallbacks: ResizeObserverCallback[] = [];
      const RealResizeObserver = globalThis.ResizeObserver;
      globalThis.ResizeObserver = class {
        constructor(cb: ResizeObserverCallback) {
          observerCallbacks.push(cb);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
        takeRecords(): ResizeObserverEntry[] {
          return [];
        }
      };

      try {
        renderComponent({
          value: "Judge this: {{response}}",
          variables: [],
          onCreateVariable: vi.fn(),
        });

        // Initial measure ran against jsdom's offsetHeight 0, so the 28px floor.
        const textarea = screen.getByRole("textbox");
        expect(textarea.style.paddingBottom).toBe("28px");

        // The names have not changed, but the banner now reflows to 100px.
        const banner = screen.getByTestId("undefined-variables-banner");
        Object.defineProperty(banner, "offsetHeight", {
          configurable: true,
          get: () => 100,
        });

        // A resize tick fires the observer; the padding must follow the height.
        expect(observerCallbacks.length).toBeGreaterThan(0);
        act(() => {
          for (const cb of observerCallbacks) {
            cb([], {} as ResizeObserver);
          }
        });

        // 100 (height) + 8 (gap) = 108, above the 28px single-line floor.
        expect(textarea.style.paddingBottom).toBe("108px");
      } finally {
        globalThis.ResizeObserver = RealResizeObserver;
      }
    });
  });
});
