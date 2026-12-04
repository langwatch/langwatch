/**
 * @vitest-environment jsdom
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 * The real popover around model-provider's selector contract (a pick hands back the row's own id):
 * it sends the id on untouched, with the earlier model's parameters reset.
 */
import { Popover } from "@langwatch/design-system/popover";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../../behavior/use-prompt-project.ts", () => ({
  usePromptProject: () => ({ project: { id: "project-1" } }),
}));

vi.mock("../../../../../behavior/prompt-api.ts", () => ({
  promptApi: {
    modelProvider: {
      getAllForProjectForFrontend: { useQuery: () => ({ data: [], isLoading: false }) },
    },
  },
}));

// Model-provider's selector, by its lent contract: a pick hands back the row's own id.
vi.mock("../../../../../behavior/lent-model-provider.tsx", () => ({
  ModelSelector: ({
    builtInModels,
    onChange,
  }: {
    builtInModels?: readonly { value: string; label: string }[];
    onChange: (model: string) => void;
  }) => (
    <ul aria-label="model options">
      {builtInModels?.map((row) => (
        <li key={row.value}>
          <button type="button" onClick={() => onChange(row.value)}>
            {row.label}
          </button>
        </li>
      ))}
    </ul>
  ),
}));

import { LLMConfigPopover } from "../llm-config-popover.tsx";

const HOSTED_ROWS = [
  { value: "langwatch/evals-preview", label: "LangWatch Evals (preview)" },
  { value: "langwatch/instant-preview", label: "LangWatch Instant (preview)" },
];

/**
 * What the popover sends on a pick of a row with no catalogue metadata: the picked id and the
 * registry's defaults under their form keys, every earlier parameter cleared. evaluator's
 * evaluator-llm-config-field suite replays this same payload from its popover stand-in.
 */
const pickPayload = (model: string) => ({
  model,
  reasoning: "medium",
  verbosity: "medium",
  temperature: 1,
  topP: 1,
  frequencyPenalty: 0,
  presencePenalty: 0,
  topK: 40,
  minP: 0,
  repetitionPenalty: 1,
  seed: 0,
});

afterEach(() => cleanup());

function renderPopover({ model, onChange }: { model: string; onChange: () => void }) {
  renderWithDesignSystem(
    <Popover.Root open>
      <LLMConfigPopover
        values={{ model, temperature: 0.3 }}
        onChange={onChange}
        builtInModels={HOSTED_ROWS}
      />
    </Popover.Root>,
  );
}

describe("<LLMConfigPopover/>", () => {
  describe("given a judge's hosted rows", () => {
    /** @scenario "An LLM judge may pick LangWatch Evals (preview) or LangWatch Instant (preview) where routing is on" */
    it.each([
      ["LangWatch Evals (preview)", "langwatch/evals-preview"],
      ["LangWatch Instant (preview)", "langwatch/instant-preview"],
    ])("sends a pick of %s on as %s, untouched", (label, id) => {
      const onChange = vi.fn();
      renderPopover({ model: "openai/gpt-5-mini", onChange });

      fireEvent.click(screen.getByRole("button", { name: label }));

      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange.mock.calls[0]?.[0]).toEqual(pickPayload(id));
    });

    /** @scenario "Re-picking the row a judge already shows keeps its stored id" */
    it("sends a re-pick of the shown row on as that row's id, with the earlier parameters reset", () => {
      const onChange = vi.fn();
      renderPopover({ model: "langwatch/evals-preview", onChange });

      fireEvent.click(screen.getByRole("button", { name: "LangWatch Evals (preview)" }));

      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange.mock.calls[0]?.[0]).toEqual(pickPayload("langwatch/evals-preview"));
    });
  });
});
