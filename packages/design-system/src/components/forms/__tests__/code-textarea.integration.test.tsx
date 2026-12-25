// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { Field } from "@chakra-ui/react";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderWithDesignSystem } from "../../../testing/index.tsx";
import { CodeTextarea, type CodeTextareaProps } from "../code-textarea.tsx";

afterEach(cleanup);

function Controlled({ onChange, ...props }: CodeTextareaProps) {
  const [value, setValue] = useState(props.value);
  return (
    <CodeTextarea
      {...props}
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange(next);
      }}
    />
  );
}

const lineNumbers = (container: HTMLElement) =>
  Array.from(container.querySelectorAll("[data-line-number]")).map((cell) => cell.textContent);
const tokenTexts = (container: HTMLElement, kind: string) =>
  Array.from(container.querySelectorAll(`[data-token="${kind}"]`)).map((el) => el.textContent);

describe("Feature: Code typed into a form reads like code", () => {
  /** @scenario "A field label names and focuses the code box" */
  it("Scenario: A field label names and focuses the code box", async () => {
    renderWithDesignSystem(
      <Field.Root>
        <Field.Label>Prompt</Field.Label>
        <CodeTextarea value="" onChange={() => undefined} language="template" />
      </Field.Root>,
    );

    await userEvent.setup().click(screen.getByText("Prompt"));

    expect(screen.getByRole("textbox", { name: "Prompt" })).toHaveFocus();
  });

  /** @scenario "Template variables show as chips while the text stays plain" */
  it("Scenario: Template variables show as chips while the text stays plain", () => {
    const prompt = "Grade {{output}} against {{expected}}";
    const { container } = renderWithDesignSystem(
      <CodeTextarea
        value={prompt}
        onChange={() => undefined}
        language="template"
        aria-label="Prompt"
      />,
    );

    expect(tokenTexts(container, "variable")).toEqual(["{{output}}", "{{expected}}"]);
    expect(screen.getByLabelText("Prompt")).toHaveValue(prompt);
    expect(screen.getByLabelText("Prompt").tagName).toBe("TEXTAREA");
  });

  /** @scenario "Line numbers follow logical lines" */
  it("Scenario: Line numbers follow logical lines", () => {
    const long = "a very long line ".repeat(40);
    const { container } = renderWithDesignSystem(
      <CodeTextarea value={`one\n${long}\nthree\n`} onChange={() => undefined} minLines={1} />,
    );

    expect(lineNumbers(container)).toEqual(["1", "2", "3", "4"]);
    expect(container.querySelector('[data-code-line="2"]')?.textContent).toBe(long);
  });

  /** @scenario "SQL keywords are highlighted" */
  it("Scenario: SQL keywords are highlighted", () => {
    const { container } = renderWithDesignSystem(
      <CodeTextarea
        value="select input FROM trace Where name = 'x'"
        onChange={() => undefined}
        language="sql"
      />,
    );

    expect(tokenTexts(container, "keyword")).toEqual(["select", "FROM", "Where"]);
    expect(tokenTexts(container, "string")).toEqual(["'x'"]);
  });

  /** @scenario "Typing reports the new text" */
  it("Scenario: Typing reports the new text", async () => {
    const onChange = vi.fn();
    renderWithDesignSystem(
      <Controlled value="" onChange={onChange} language="sql" aria-label="Query" />,
    );

    await userEvent.type(screen.getByLabelText("Query"), "SELECT 1");

    expect(onChange).toHaveBeenLastCalledWith("SELECT 1");
    expect(screen.getByLabelText("Query")).toHaveValue("SELECT 1");
  });

  /** @scenario "An invalid field is marked" */
  it("Scenario: An invalid field is marked", () => {
    renderWithDesignSystem(
      <CodeTextarea value="SELEC 1" onChange={() => undefined} invalid aria-label="Query" />,
    );

    expect(screen.getByLabelText("Query")).toHaveAttribute("aria-invalid", "true");
  });

  /** @scenario "Selected text stays readable" */
  it("Scenario: Selected text stays readable", () => {
    renderWithDesignSystem(
      <CodeTextarea value="SELECT 1" onChange={() => undefined} aria-label="Query" />,
    );
    const selection = Array.from(document.styleSheets)
      .flatMap((sheet) => Array.from(sheet.cssRules))
      .map((rule) => rule.cssText)
      .find((text) => text.includes("::selection"));

    expect(selection).toBeDefined();
    expect(selection).toMatch(/--mix-background:\s*color-mix\([^;]*\d+%,\s*transparent\)/);
  });

  it("passes textarea attributes and the ref through", () => {
    const ref = { current: null as HTMLTextAreaElement | null };
    renderWithDesignSystem(
      <CodeTextarea
        ref={ref}
        value=""
        onChange={() => undefined}
        placeholder="Write a query"
        data-testid="query-field"
        disabled
      />,
    );

    const field = screen.getByTestId("query-field");
    expect(ref.current).toBe(field);
    expect(field).toHaveAttribute("placeholder", "Write a query");
    expect(field).toBeDisabled();
  });

  it("tints the lines the caller names", () => {
    const { container } = renderWithDesignSystem(
      <CodeTextarea
        value={"SELECT a\nFROM t\nWHERE b"}
        onChange={() => undefined}
        language="sql"
        lineTone={(line) => (line.startsWith("WHERE") ? "blue" : undefined)}
      />,
    );

    expect(container.querySelector('[data-code-line="3"]')).toHaveAttribute("data-tone", "blue");
    expect(container.querySelector('[data-code-line="1"]')).not.toHaveAttribute("data-tone");
  });
});
