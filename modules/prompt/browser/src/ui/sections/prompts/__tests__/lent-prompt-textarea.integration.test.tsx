/**
 * @vitest-environment jsdom
 * The prompt editor lent to a form outside prompt, over messages that form owns.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { PromptTextareaMessage } from "@langwatch/prompt-client";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LentPromptTextarea } from "../lent-prompt-fields.tsx";

const SYSTEM: PromptTextareaMessage = { role: "system", content: "You judge answers." };
const ADDED: PromptTextareaMessage = { role: "user", content: "Is this polite?" };

function Owner({ onSent }: { onSent: (messages: readonly PromptTextareaMessage[]) => void }) {
  const [value, setValue] = useState<readonly PromptTextareaMessage[]>([SYSTEM]);
  return (
    <>
      <button type="button" onClick={() => setValue([...value, ADDED])}>
        Add from outside
      </button>
      <LentPromptTextarea
        value=""
        onChange={vi.fn()}
        variables={["output"]}
        hasError
        aria-label="Prompt"
        aria-describedby="prompt-error"
        messages={{
          mode: "messages",
          onModeChange: vi.fn(),
          value,
          onChange: (next) => {
            onSent(next);
            setValue(next);
          },
        }}
      />
    </>
  );
}

afterEach(cleanup);

describe("LentPromptTextarea in messages mode", () => {
  it("keeps a message its owner added, sending back only what the member edits", async () => {
    const onSent = vi.fn();
    renderWithDesignSystem(<Owner onSent={onSent} />);
    fireEvent.click(screen.getByText("Add from outside"));

    const added = await screen.findByDisplayValue(ADDED.content);
    expect(onSent).not.toHaveBeenCalled();
    fireEvent.change(added, { target: { value: "Is this rude?" } });
    await waitFor(() =>
      expect(onSent).toHaveBeenLastCalledWith([SYSTEM, { role: "user", content: "Is this rude?" }]),
    );
  });

  it("names each message after the field, its role and its place, and points at the error", async () => {
    renderWithDesignSystem(<Owner onSent={vi.fn()} />);
    fireEvent.click(screen.getByText("Add from outside"));

    const added = await screen.findByRole("textbox", { name: "Prompt, user message 2" });
    expect(added).toHaveValue(ADDED.content);
    expect(added).toHaveAttribute("aria-describedby", "prompt-error");
    expect(screen.getByRole("textbox", { name: "Prompt, system message 1" })).toHaveValue(
      SYSTEM.content,
    );
  });

  it("marks the messages invalid when their owner found an error", () => {
    renderWithDesignSystem(<Owner onSent={vi.fn()} />);
    expect(screen.getByDisplayValue(SYSTEM.content)).toHaveAttribute("aria-invalid", "true");
  });
});
