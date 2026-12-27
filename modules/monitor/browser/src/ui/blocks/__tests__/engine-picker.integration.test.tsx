import { ENGINE_CHOICES } from "@langwatch/monitor-contract/draft";
/**
 * @vitest-environment jsdom
 *
 * The engine tiles of How to judge: what each says on hover and on keyboard focus.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderWithMonitorHost } from "../../../testing.tsx";
import { EnginePicker } from "../engine-picker.tsx";

const PURPOSES = {
  llm_judge: "A model reads each trace and answers a question you write in plain words.",
  decision: "Fast, low-cost answers to simple questions, on every trace.",
  code: "Your own Python code, for exact rules such as checking a format.",
  exact_checks:
    "Checks with one right answer: the same text, rules on the text, or a query result.",
  pii: "Finds personal data such as names, emails and card numbers.",
  topics: "Groups the traces of each batch by what they are about.",
  specialised: "Ready-made evaluators, such as RAG checks and content safety.",
} as const;

function renderPicker({ isBatch = true, disabled = false } = {}) {
  renderWithMonitorHost(
    <EnginePicker value={null} onChange={vi.fn()} isBatch={isBatch} disabled={disabled} />,
  );
  return userEvent.setup({ pointerEventsCheck: 0 });
}

afterEach(cleanup);

describe("the engine tiles", () => {
  /** @scenario "Every engine's tile says what the engine is good for" */
  it.each(ENGINE_CHOICES.map(({ kind }) => kind))("say on hover what %s is for", async (kind) => {
    const user = renderPicker();
    await user.hover(screen.getByTestId(`engine-hint-${kind}`));
    expect(await screen.findByRole("tooltip")).toHaveTextContent(PURPOSES[kind]);
  });

  /** @scenario "Every engine's tile says what the engine is good for" */
  it.each(ENGINE_CHOICES.map(({ kind }, index) => ({ kind, tabs: index + 1 })))(
    "say it on keyboard focus too: $kind",
    async ({ kind, tabs }) => {
      const user = renderPicker();
      if (tabs > 1) screen.getByTestId(`engine-${ENGINE_CHOICES[tabs - 2]?.kind}`).focus();
      await user.tab();
      expect(screen.getByTestId(`engine-${kind}`)).toHaveFocus();
      expect(await screen.findByText(PURPOSES[kind])).toBeInTheDocument();
    },
  );

  it("say why a tile is off instead, on hover and on focus", async () => {
    const user = renderPicker({ isBatch: false });
    const why = "Topic clustering runs only at batch level.";
    await user.hover(screen.getByTestId("engine-hint-topics"));
    expect(await screen.findByRole("tooltip")).toHaveTextContent(why);
    await user.unhover(screen.getByTestId("engine-hint-topics"));
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
    screen.getByTestId("engine-pii").focus();
    await user.tab();
    expect(screen.getByRole("group", { name: `Topic clustering. ${why}` })).toHaveFocus();
    expect(await screen.findByText(why)).toBeInTheDocument();
  });

  /** @scenario "The form fits its column beside Langy" */
  it("take rows of four in a form with no room for one row", () => {
    renderPicker();
    const { gridTemplateColumns } = getComputedStyle(screen.getByTestId("engine-picker"));
    expect(gridTemplateColumns).toBe("repeat(4, minmax(min-content, 1fr))");
  });

  it("still say what they are for while the whole picker is read only", async () => {
    const user = renderPicker({ disabled: true });
    expect(screen.getByTestId("engine-code")).toBeDisabled();
    await user.hover(screen.getByTestId("engine-hint-code"));
    expect(await screen.findByRole("tooltip")).toHaveTextContent(PURPOSES.code);
  });
});
