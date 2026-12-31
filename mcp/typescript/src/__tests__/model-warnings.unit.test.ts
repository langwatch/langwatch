import { beforeEach, expect, it, vi } from "vitest";

vi.mock("../langwatch-api.ts", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    makeRequest: vi.fn(),
    createPrompt: vi.fn(),
    updatePrompt: vi.fn(),
    getPrompt: vi.fn(),
  };
});

import {
  createPrompt,
  getPrompt,
  LangWatchApiError,
  makeRequest,
  updatePrompt,
} from "../langwatch-api.ts";
import type { ModelWarnings } from "../model-warnings.ts";
import { handleCreateEvaluator } from "../tools/create-evaluator.ts";
import { handleCreateMonitor } from "../tools/create-monitor.ts";
import { handleCreatePrompt } from "../tools/create-prompt.ts";
import { handleCreateScenario } from "../tools/create-scenario.ts";
import { handleApplyMonitorTemplate } from "../tools/monitor-templates.ts";
import { handleUpdateEvaluator } from "../tools/update-evaluator.ts";
import { handleUpdateMonitor } from "../tools/update-monitor.ts";
import { handleUpdatePrompt } from "../tools/update-prompt.ts";
import { handleUpdateScenario } from "../tools/update-scenario.ts";

const model = "openai/gpt-5.4-nano";
const message = "GPT-5.4 Nano shuts down on 1 April 2027. Pick another model before then.";
const checkType = "langevals/llm_boolean";

const tools = [
  {
    tool: "create evaluator",
    answer: () => handleCreateEvaluator({ name: "Tone", config: { settings: { model } } }),
  },
  {
    tool: "update evaluator",
    answer: () => handleUpdateEvaluator({ evaluatorId: "item_1", config: { settings: { model } } }),
  },
  {
    tool: "create prompt",
    answer: () =>
      handleCreatePrompt({ name: "Tone", messages: [{ role: "user", content: "Hi" }], model }),
  },
  {
    tool: "update prompt",
    answer: () => handleUpdatePrompt({ idOrHandle: "tone", model, commitMessage: "New model" }),
  },
  {
    tool: "create scenario",
    answer: () => handleCreateScenario({ name: "Refund", situation: "A late parcel" }),
  },
  {
    tool: "update scenario",
    answer: () => handleUpdateScenario({ scenarioId: "item_1", name: "Refund" }),
  },
  {
    tool: "create monitor",
    answer: async () =>
      (await handleCreateMonitor({ name: "Tone", evaluatorId: "evaluator_1", checkType }))
        .content[0]?.text,
  },
  {
    tool: "update monitor",
    answer: async () =>
      (await handleUpdateMonitor({ id: "item_1", name: "Tone" })).content[0]?.text,
  },
  {
    tool: "apply monitor template",
    answer: async () =>
      (await handleApplyMonitorTemplate({ templateId: "task-resolved" })).content[0]?.text,
  },
];

const saved = {
  id: "item_1",
  name: "Tone",
  config: {},
  level: "trace",
  enabled: true,
  created: [{ templateId: "task-resolved", monitorId: "m_1", evaluatorId: "e_1", name: "Tone" }],
};

function answerWith(answer: typeof saved & ModelWarnings): void {
  const prompt = { ...answer, version: 2, commitMessage: "New model" };
  vi.mocked(makeRequest).mockResolvedValue(answer);
  vi.mocked(createPrompt).mockResolvedValue(answer);
  vi.mocked(updatePrompt).mockResolvedValue(answer);
  vi.mocked(getPrompt).mockResolvedValue(prompt);
}

beforeEach(() => {
  vi.clearAllMocks();
});

/** @scenario The MCP tools pass the warning on */
it.each(tools)("ends the answer of $tool with the warning", async ({ answer }) => {
  answerWith({
    ...saved,
    warnings: [{ code: "model_shutting_down", message }],
  });

  expect((await answer())?.split("\n").at(-1)).toBe(`**Warning**: ${message}`);
});

/** @scenario The MCP tools pass the warning on */
it.each(tools)("says nothing more in $tool when there is none", async ({ answer }) => {
  answerWith(saved);

  expect(await answer()).not.toContain("Warning");
});

/** @scenario The MCP tools pass a refusal on */
it("passes the refusal of a stopped model on when the update also sets tags", async () => {
  const refusal = new LangWatchApiError("GPT-5 shut down on 11 December 2026.", 422, "", {
    code: "model_shut_down",
  });
  vi.mocked(updatePrompt).mockRejectedValue(refusal);

  await expect(
    handleUpdatePrompt({
      idOrHandle: "tone",
      model: "openai/gpt-5",
      commitMessage: "New model",
      tags: ["production"],
    }),
  ).rejects.toBe(refusal);
  expect(getPrompt).not.toHaveBeenCalled();
});
