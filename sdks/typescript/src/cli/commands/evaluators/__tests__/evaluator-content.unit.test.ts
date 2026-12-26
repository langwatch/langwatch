/**
 * The flags that change what an evaluator holds, and saving an old version again.
 * @see modules/evaluator/specs/evaluator-versioning.feature
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EvaluatorsApiService } from "@/client-sdk/services/evaluators";

vi.mock("@/client-sdk/services/evaluators", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, EvaluatorsApiService: vi.fn() };
});

vi.mock("../../../utils/apiKey", () => ({
  resolveCredentials: vi.fn(async () => ({ apiKey: "test-key", source: "env" })),
}));

vi.mock("ora", () => ({
  default: () => ({ start: vi.fn().mockReturnThis(), succeed: vi.fn(), fail: vi.fn() }),
}));

import { createEvaluatorCommand } from "../create";
import { evaluatorRestoreCommand } from "../restore";
import { updateEvaluatorCommand } from "../update";

class ProcessExitError extends Error {}

const ASKS = {
  questions: [{ id: "tone", kind: "boolean", instructions: "Is the reply polite?" }],
  reasons: { options: [{ name: "rude", description: "It was rude" }], askWhen: "fail" },
};
const OLD_CONFIG = { evaluatorType: "langevals/llm_boolean", settings: { prompt: "First" } };
const LATEST = {
  id: "evaluator_1",
  name: "Tone",
  slug: "tone",
  version: 3,
  labels: [{ label: "production", version: 3 }],
};

const service = {
  get: vi.fn(async (_id: string, selector?: { version?: number }) =>
    selector?.version === 1
      ? { ...LATEST, version: 1, config: OLD_CONFIG, failOn: ["false"], decisionAsks: ASKS }
      : LATEST,
  ),
  getAll: vi.fn(async () => []),
  create: vi.fn(async (body: object) => ({ ...LATEST, ...body })),
  update: vi.fn(async (_id: string, _body: object) => ({ ...LATEST, version: 4 })),
};

const printed = () =>
  vi
    .mocked(console.log)
    .mock.calls.map((call) => String(call[0]))
    .join("\n");

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(EvaluatorsApiService).mockImplementation(function () {
    return service as unknown as EvaluatorsApiService;
  });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw new ProcessExitError();
  });
});

afterEach(() => vi.restoreAllMocks());

describe("evaluatorRestoreCommand()", () => {
  /** @scenario "The CLI saves an older evaluator version again" */
  it("saves the whole content of the old version as a new one", async () => {
    const restored = await evaluatorRestoreCommand("tone", "1");

    expect(service.update).toHaveBeenCalledWith("evaluator_1", {
      config: OLD_CONFIG,
      failOn: ["false"],
      decisionAsks: ASKS,
      commitMessage: "Restored version 1",
    });
    expect(restored.data).toMatchObject({ version: 4 });
    restored.table();
    expect(printed()).toContain("v1 is saved as v4");
    expect(printed()).toContain("langwatch evaluator deploy evaluator_1 production");
  });

  /** @scenario "The CLI saves an older evaluator version again" */
  it("refuses a version that is not a number before any request", async () => {
    await expect(evaluatorRestoreCommand("tone", "latest")).rejects.toThrow(ProcessExitError);

    expect(service.get).not.toHaveBeenCalled();
  });
});

describe("--decision-asks", () => {
  /** @scenario "The CLI sets the extra questions of a decision model judge" */
  it("sends them on a create and an update, and clears them with none", async () => {
    const decisionAsks = JSON.stringify(ASKS);

    await createEvaluatorCommand("Tone", { type: "langevals/llm_boolean", decisionAsks });
    await updateEvaluatorCommand("tone", { decisionAsks });
    await updateEvaluatorCommand("tone", { decisionAsks: "none" });

    expect(service.create).toHaveBeenCalledWith(expect.objectContaining({ decisionAsks: ASKS }));
    expect(service.update.mock.calls.map(([, body]) => body)).toEqual([
      { decisionAsks: ASKS },
      { decisionAsks: null },
    ]);
  });
});

describe("a code evaluator's update", () => {
  /** @scenario "The CLI changes the program of a code evaluator" */
  it("sends only the program or the inputs", async () => {
    const code = join(mkdtempSync(join(tmpdir(), "lw-code-update-")), "check.py");
    writeFileSync(code, "class Code: ...");

    await updateEvaluatorCommand("tone", { code });
    await updateEvaluatorCommand("tone", { input: ["output"] });

    expect(service.update.mock.calls.map(([, body]) => body)).toEqual([
      { config: { code: "class Code: ..." } },
      { config: { inputs: [{ identifier: "output", type: "str" }] } },
    ]);
  });
});

describe("--workflow-id", () => {
  /** @scenario "The CLI creates an evaluator that runs a workflow" */
  it("creates it around the workflow and refuses another kind's flags", async () => {
    await createEvaluatorCommand("Flow", { workflowId: "workflow_1" });

    expect(service.create).toHaveBeenCalledWith({
      name: "Flow",
      type: "workflow",
      config: {},
      workflowId: "workflow_1",
    });
    await expect(
      createEvaluatorCommand("Flow", { workflowId: "workflow_1", settings: "{}" }),
    ).rejects.toThrow(ProcessExitError);
    expect(service.create).toHaveBeenCalledTimes(1);
  });
});
